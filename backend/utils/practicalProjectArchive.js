import yauzl from 'yauzl';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { randomUUID } from 'node:crypto';

export const PRACTICAL_UPLOAD_MAX_BYTES = 100 * 1024 * 1024;
const MAX_ENTRIES = 2500;
const MAX_TOTAL_UNCOMPRESSED = 120 * 1024 * 1024;
const MAX_SINGLE_FILE = 30 * 1024 * 1024;
const MAX_COMPRESSION_RATIO = 150;
const WORKSPACE_TTL_MS = 24 * 60 * 60 * 1000;
const STAGING_TTL_MS = 60 * 60 * 1000;
export const PRACTICAL_TEMP_ROOT = path.join(os.tmpdir(), 'skilllens-practical');
export const PRACTICAL_STAGING_ROOT = path.join(PRACTICAL_TEMP_ROOT, 'incoming');
export const PRACTICAL_WORK_ROOT = path.join(PRACTICAL_TEMP_ROOT, 'workspaces');

const ensurePrivateDirectory = directory => {
  fsSync.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const info = fsSync.lstatSync(directory);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Practical upload storage is not a private directory.');
  try { fsSync.chmodSync(directory, 0o700); } catch { /* Windows may not support POSIX mode bits. */ }
};

ensurePrivateDirectory(PRACTICAL_TEMP_ROOT);
ensurePrivateDirectory(PRACTICAL_STAGING_ROOT);
ensurePrivateDirectory(PRACTICAL_WORK_ROOT);

const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  crcTable[n] = c >>> 0;
}

const normalizeArchivePath = (name, isDirectory) => {
  if (typeof name !== 'string' || !name || name.includes('\0') || name.includes('\\') || name.startsWith('/') || /^[a-z]:/i.test(name)) {
    throw new Error('The ZIP contains an unsafe file path.');
  }
  const normalized = name.normalize('NFC').replace(/\/$/, '');
  const segments = normalized.split('/');
  if (!normalized || segments.some(segment => !segment || segment === '.' || segment === '..' || segment.length > 180) || normalized.length > 240) {
    throw new Error('The ZIP contains an unsafe file path.');
  }
  if (isDirectory !== name.endsWith('/')) throw new Error('The ZIP contains an invalid directory entry.');
  return segments.join('/');
};

const openZip = filePath => new Promise((resolve, reject) => {
  yauzl.open(filePath, { lazyEntries: true, autoClose: false, validateEntrySizes: true, strictFileNames: true }, (error, zipFile) => {
    if (error) reject(new Error('The upload is not a valid ZIP archive.'));
    else resolve(zipFile);
  });
});

const openEntryStream = (zipFile, entry) => new Promise((resolve, reject) => {
  zipFile.openReadStream(entry, (error, stream) => error ? reject(error) : resolve(stream));
});

const crcVerifier = (expectedCrc, expectedSize, maxBytes) => {
  let crc = 0xffffffff;
  let bytesSeen = 0;
  return new Transform({
    transform(chunk, _encoding, callback) {
      bytesSeen += chunk.length;
      if (bytesSeen > expectedSize || bytesSeen > MAX_SINGLE_FILE || bytesSeen > maxBytes) {
        callback(new Error('The ZIP expands beyond its declared or allowed size.'));
        return;
      }
      for (const byte of chunk) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
      callback(null, chunk);
    },
    flush(callback) {
      if (bytesSeen !== expectedSize) callback(new Error('The ZIP contains an invalid expanded file size.'));
      else if (((crc ^ 0xffffffff) >>> 0) !== (expectedCrc >>> 0)) callback(new Error('The ZIP contains a corrupted file.'));
      else callback();
    }
  });
};

const checkProjectRoot = async (workspace, archiveEntries) => {
  const names = archiveEntries.filter(entry => !entry.isDirectory).map(entry => entry.path);
  const markerNames = new Set(['package.json', 'index.html', 'index.js', 'server.js', 'src/App.jsx', 'src/App.js', 'src/main.jsx', 'src/main.js', 'src/index.js']);
  const hasMarkerAt = prefix => names.some(name => markerNames.has(prefix ? name.slice(prefix.length) : name));
  if (hasMarkerAt('')) return '';
  const topLevels = new Set(archiveEntries.map(entry => entry.path.split('/')[0]));
  if (topLevels.size === 1) {
    const candidate = `${[...topLevels][0]}/`;
    if (hasMarkerAt(candidate)) return candidate.slice(0, -1);
  }
  throw new Error('Could not detect a project root. Include package.json, index.html, or a common JavaScript entry file.');
};

export async function extractPracticalProject(zipPath) {
  const workspaceId = randomUUID();
  const workspacePath = path.join(PRACTICAL_WORK_ROOT, workspaceId);
  await fs.mkdir(workspacePath, { mode: 0o700 });
  let zipFile;
  try {
    zipFile = await openZip(zipPath);
    const names = new Set();
    const archiveEntries = [];
    let entryCount = 0;
    let totalExpanded = 0;
    await new Promise((resolve, reject) => {
      let settled = false;
      const fail = error => {
        if (settled) return;
        settled = true;
        try { zipFile.close(); } catch { /* already closed */ }
        reject(error);
      };
      const next = () => { if (!settled) zipFile.readEntry(); };
      zipFile.once('error', fail);
      zipFile.once('end', () => { if (!settled) { settled = true; resolve(); } });
      zipFile.on('entry', entry => {
        (async () => {
          entryCount += 1;
          if (entryCount > MAX_ENTRIES) throw new Error('The ZIP has too many files.');
          if ((entry.generalPurposeBitFlag & 0x2041) !== 0) throw new Error('Encrypted or patched ZIP archives are not accepted.');
          if (![0, 8].includes(entry.compressionMethod)) throw new Error('The ZIP uses an unsupported compression method.');
          const isDirectory = entry.fileName.endsWith('/');
          const relativePath = normalizeArchivePath(entry.fileName, isDirectory);
          if (relativePath === '__MACOSX' || relativePath.startsWith('__MACOSX/') || path.posix.basename(relativePath) === '.DS_Store') { next(); return; }
          const comparisonName = relativePath.toLocaleLowerCase('en-US');
          if (names.has(comparisonName)) throw new Error('The ZIP contains duplicate file paths.');
          names.add(comparisonName);
          const unixMode = (entry.externalFileAttributes >>> 16) & 0xffff;
          const fileType = unixMode & 0o170000;
          if (fileType === 0o120000 || (fileType && fileType !== (isDirectory ? 0o040000 : 0o100000))) throw new Error('Symbolic links and special files are not accepted.');
          if (isDirectory && entry.uncompressedSize !== 0) throw new Error('The ZIP contains an invalid directory entry.');
          if (!isDirectory) {
            if (entry.uncompressedSize > MAX_SINGLE_FILE) throw new Error('A ZIP file is larger than the allowed per-file limit.');
            totalExpanded += entry.uncompressedSize;
            if (totalExpanded > MAX_TOTAL_UNCOMPRESSED) throw new Error('The expanded project exceeds the size limit.');
            if (entry.uncompressedSize > 0 && (entry.compressedSize === 0 || entry.uncompressedSize / entry.compressedSize > MAX_COMPRESSION_RATIO)) throw new Error('The ZIP compression ratio is too high.');
          }
          const outputPath = path.resolve(workspacePath, ...relativePath.split('/'));
          const pathCheck = path.relative(workspacePath, outputPath);
          if (!pathCheck || pathCheck.startsWith(`..${path.sep}`) || pathCheck === '..' || path.isAbsolute(pathCheck)) throw new Error('The ZIP contains an unsafe file path.');
          archiveEntries.push({ path: relativePath, isDirectory });
          if (isDirectory) {
            await fs.mkdir(outputPath, { recursive: true, mode: 0o700 });
          } else {
            await fs.mkdir(path.dirname(outputPath), { recursive: true, mode: 0o700 });
            const input = await openEntryStream(zipFile, entry);
            const allowedExpandedBytes=MAX_TOTAL_UNCOMPRESSED-(totalExpanded-entry.uncompressedSize);
            await pipeline(input, crcVerifier(entry.crc32,entry.uncompressedSize,allowedExpandedBytes), fsSync.createWriteStream(outputPath, { flags: 'wx', mode: 0o600 }));
          }
          next();
        })().catch(fail);
      });
      zipFile.readEntry();
    });
    const projectRoot = await checkProjectRoot(workspacePath, archiveEntries);
    return { workspaceId, workspacePath, projectRootRelative: projectRoot || '.', fileCount: archiveEntries.filter(entry => !entry.isDirectory).length, expandedBytes: totalExpanded };
  } catch (error) {
    try { zipFile?.close(); } catch { /* already closed */ }
    await fs.rm(workspacePath, { recursive: true, force: true });
    throw error;
  }
}

export async function removePracticalWorkspace(workspacePath) {
  const resolved = path.resolve(workspacePath);
  if (path.dirname(resolved) !== path.resolve(PRACTICAL_WORK_ROOT)) throw new Error('Refusing to remove a path outside practical workspaces.');
  await fs.rm(resolved, { recursive: true, force: true });
}

export async function cleanupExpiredPracticalFiles(now = Date.now()) {
  const roots = [[PRACTICAL_STAGING_ROOT, STAGING_TTL_MS], [PRACTICAL_WORK_ROOT, WORKSPACE_TTL_MS]];
  for (const [root, ttl] of roots) {
    let entries = [];
    try { entries = await fs.readdir(root, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const itemPath = path.join(root, entry.name);
      try {
        const info = await fs.lstat(itemPath);
        if (now - info.mtimeMs > ttl) await fs.rm(itemPath, { recursive: true, force: true });
      } catch { /* best-effort cleanup; retry on the next sweep */ }
    }
  }
}

export const practicalCleanupTimer = setInterval(() => cleanupExpiredPracticalFiles().catch(error => console.error('Practical upload cleanup failed:', error.message)), 60 * 60 * 1000);
practicalCleanupTimer.unref?.();
cleanupExpiredPracticalFiles().catch(error => console.error('Practical upload startup cleanup failed:', error.message));
