import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  extractPracticalProject,
  PRACTICAL_STAGING_ROOT,
  removePracticalWorkspace
} from '../utils/practicalProjectArchive.js';

const crcTable=new Uint32Array(256);
for(let n=0;n<256;n++){let value=n;for(let bit=0;bit<8;bit++)value=(value&1)?0xedb88320^(value>>>1):value>>>1;crcTable[n]=value>>>0}
const crc32=buffer=>{let crc=0xffffffff;for(const byte of buffer)crc=crcTable[(crc^byte)&0xff]^(crc>>>8);return(crc^0xffffffff)>>>0};

function buildZip(entries){
  const localParts=[];const centralParts=[];let offset=0;
  for(const item of entries){
    const name=Buffer.from(item.name);const data=Buffer.from(item.data||'');const actualCrc=crc32(data);const declaredCrc=item.badCrc?(actualCrc^0xffffffff)>>>0:actualCrc;
    const local=Buffer.alloc(30);local.writeUInt32LE(0x04034b50,0);local.writeUInt16LE(20,4);local.writeUInt16LE(0,6);local.writeUInt16LE(0,8);local.writeUInt32LE(declaredCrc,14);local.writeUInt32LE(data.length,18);local.writeUInt32LE(data.length,22);local.writeUInt16LE(name.length,26);local.writeUInt16LE(0,28);
    localParts.push(local,name,data);
    const central=Buffer.alloc(46);central.writeUInt32LE(0x02014b50,0);central.writeUInt16LE((3<<8)|20,4);central.writeUInt16LE(20,6);central.writeUInt16LE(0,8);central.writeUInt16LE(0,10);central.writeUInt32LE(declaredCrc,16);central.writeUInt32LE(data.length,20);central.writeUInt32LE(data.length,24);central.writeUInt16LE(name.length,28);central.writeUInt16LE(0,30);central.writeUInt16LE(0,32);central.writeUInt16LE(0,34);central.writeUInt16LE(0,36);central.writeUInt32LE(((item.mode||0o100644)<<16)>>>0,38);central.writeUInt32LE(offset,42);
    centralParts.push(central,name);offset+=local.length+name.length+data.length;
  }
  const centralDirectory=Buffer.concat(centralParts);const end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50,0);end.writeUInt16LE(entries.length,8);end.writeUInt16LE(entries.length,10);end.writeUInt32LE(centralDirectory.length,12);end.writeUInt32LE(offset,16);end.writeUInt16LE(0,20);
  return Buffer.concat([...localParts,centralDirectory,end]);
}

async function writeFixture(entries){const file=path.join(PRACTICAL_STAGING_ROOT,`${crypto.randomUUID()}.zip`);await fs.writeFile(file,buildZip(entries),{mode:0o600});return file}

test('extracts a valid React project and detects its root',async()=>{
  const zip=await writeFixture([{name:'package.json',data:'{"scripts":{"start":"vite"}}'},{name:'src/App.jsx',data:'export default function App(){return null}'}]);let workspace;
  try{workspace=await extractPracticalProject(zip);assert.equal(workspace.projectRootRelative,'.');assert.equal(workspace.fileCount,2);assert.equal(await fs.readFile(path.join(workspace.workspacePath,'src/App.jsx'),'utf8'),'export default function App(){return null}')}finally{if(workspace)await removePracticalWorkspace(workspace.workspacePath);await fs.rm(zip,{force:true})}
});

test('rejects ZIP path traversal before writing outside the workspace',async()=>{
  const zip=await writeFixture([{name:'../skilllens-archive-escape.txt',data:'blocked'}]);let workspace;
  try{await assert.rejects(()=>extractPracticalProject(zip),/relative path|unsafe file path/i);assert.equal(await fs.access(path.join(PRACTICAL_STAGING_ROOT,'..','skilllens-archive-escape.txt')).then(()=>true,()=>false),false)}finally{await fs.rm(zip,{force:true});if(workspace)await removePracticalWorkspace(workspace.workspacePath)}
});

test('rejects symlinks, corrupt entries, and non-ZIP content',async()=>{
  const symlink=await writeFixture([{name:'package.json',data:'{}'},{name:'src/link',data:'../../outside',mode:0o120777}]);
  const corrupt=await writeFixture([{name:'package.json',data:'{}',badCrc:true}]);
  const invalid=path.join(PRACTICAL_STAGING_ROOT,`${crypto.randomUUID()}.zip`);await fs.writeFile(invalid,'not a zip archive');
  try{await assert.rejects(()=>extractPracticalProject(symlink),/symbolic links/i);await assert.rejects(()=>extractPracticalProject(corrupt),/corrupted|invalid/i);await assert.rejects(()=>extractPracticalProject(invalid),/valid ZIP/i)}finally{await Promise.all([symlink,corrupt,invalid].map(file=>fs.rm(file,{force:true})))}
});
