import fs from 'node:fs/promises';
import path from 'node:path';

const SOURCE_EXTENSIONS = new Set(['.css', '.html', '.htm', '.js', '.jsx', '.json', '.md', '.mjs', '.scss', '.ts', '.tsx', '.vue']);
const IGNORED_DIRECTORIES = new Set(['.git', '.next', 'build', 'coverage', 'dist', 'node_modules', 'vendor']);
const MAX_SOURCE_BYTES = 4 * 1024 * 1024;
const MAX_SOURCE_FILE_BYTES = 256 * 1024;
const STOP_WORDS = new Set(['about', 'after', 'allow', 'also', 'based', 'being', 'build', 'create', 'from', 'have', 'into', 'make', 'must', 'only', 'should', 'that', 'their', 'there', 'these', 'they', 'this', 'using', 'with', 'your']);

const normalized = value => String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const matches = (text, patterns) => patterns.some(pattern => pattern.test(text));
const matchesAll = (text, patterns) => patterns.every(pattern => pattern.test(text));

async function collectProjectFiles(projectRoot) {
  const files = [];
  const visit = async directory => {
    const entries = await fs.readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const fullPath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        if (!IGNORED_DIRECTORIES.has(entry.name.toLowerCase())) await visit(fullPath);
      } else if (entry.isFile()) {
        files.push({ fullPath, relativePath: path.relative(projectRoot, fullPath).split(path.sep).join('/') });
      }
    }
  };
  await visit(projectRoot);
  return files;
}

function identifyTodoFeatures(text, cssText) {
  return {
    addingTasks: matchesAll(text, [/addEventListener|onsubmit|onclick/i, /createElement|appendChild|insertAdjacentHTML|innerHTML|\.push\(/i]),
    completingTasks: matchesAll(text, [/checkbox|completed|complete|toggle/i, /checked|classList|done/i]),
    deletingTasks: matchesAll(text, [/delete|remove/i, /removeChild|\.remove\(|filter\(/i]),
    filteringTasks: matchesAll(text, [/filter\(/i, /active|completed|all tasks/i]),
    emptyInputValidation: matchesAll(text, [/\.trim\(\)|required|empty|valid/i, /if\s*\(/i]),
    responsiveLayout: /@media|viewport|clamp\(|flex|grid/i.test(cssText)
  };
}

function evidenceForRequirement(requirement, text, features) {
  const clean = normalized(requirement);
  if (!clean) return null;
  const featureGroups = [
    { pattern: /\b(add|adding|new|create|insert)\b/, key: 'addingTasks' },
    { pattern: /\b(complete|completed|check|mark)\b/, key: 'completingTasks' },
    { pattern: /\b(delete|remove)\b/, key: 'deletingTasks' },
    { pattern: /\b(filter|filtering|status)\b/, key: 'filteringTasks' },
    { pattern: /\b(empty|prevent|validation|validate)\b/, key: 'emptyInputValidation' },
    { pattern: /\b(responsive|mobile|screen)\b/, key: 'responsiveLayout' }
  ];
  const known = featureGroups.filter(group => group.pattern.test(clean));
  if (known.length) return known.some(group => features[group.key]);
  const terms = clean.split(' ').filter(term => term.length > 4 && !STOP_WORDS.has(term));
  if (!terms.length) return null;
  return terms.some(term => text.includes(term));
}

function criterionCategory(criterion) {
  const label = normalized(`${criterion.name} ${criterion.category}`);
  if (/structure|organization|file/.test(label)) return 'structure';
  if (/technology|html|css|javascript|responsive|interface|design/.test(label)) return 'technology';
  if (/quality|maintain|readab|clean|code/.test(label)) return 'quality';
  return 'functionality';
}

function words(value) {
  return normalized(value).split(' ').filter(word => word.length > 3 && !STOP_WORDS.has(word));
}

function criterionEvidence({ criterion, category, task, requirements, source, files, htmlFiles, styleFiles, scriptFiles, hasEntryFile, scores, features }) {
  const correct = [];
  const incorrectOrMissing = [];
  const suggestions = [];
  const criterionName = normalized(criterion.name);
  const relevantRequirements = requirements.filter(item => {
    const criterionWords = words(criterion.name);
    const requirementWords = new Set(words(item.requirement));
    return criterionWords.some(word => requirementWords.has(word));
  });
  const requirementChecks = relevantRequirements.length
    ? relevantRequirements
    : category === 'functionality' ? requirements : [];

  if (category === 'structure') {
    const requiredFiles = task.requiredFiles || [];
    if (requiredFiles.length) {
      for (const requiredFile of requiredFiles) {
        const found = files.some(file => file.relativePath.toLowerCase() === String(requiredFile).replace(/^\.\//, '').toLowerCase());
        (found ? correct : incorrectOrMissing).push(found ? `Required file found: ${requiredFile}` : `Required file missing: ${requiredFile}`);
      }
    } else {
      (hasEntryFile ? correct : incorrectOrMissing).push(hasEntryFile ? 'A recognized project entry file was found.' : 'No recognized project entry file was found.');
    }
    if (incorrectOrMissing.length) suggestions.push('Add the missing required files and keep the project entry point easy to locate.');
  } else if (category === 'technology') {
    const targets = [
      { pattern: /html|markup/, label: 'HTML', found: htmlFiles.length > 0, suggestion: 'Add an HTML document with a clear semantic page structure.' },
      { pattern: /css|style|responsive|visual|design/, label: 'CSS', found: styleFiles.length > 0, suggestion: 'Add CSS styles and include responsive layout rules where required.' },
      { pattern: /javascript|script|interaction|behavior/, label: 'JavaScript', found: scriptFiles.length > 0, suggestion: 'Add JavaScript that implements the required interaction.' }
    ];
    const targeted = targets.filter(target => target.pattern.test(criterionName));
    const evidence = targeted.length ? targeted : targets;
    for (const target of evidence) {
      (target.found ? correct : incorrectOrMissing).push(target.found ? `${target.label} source file found.` : `${target.label} source file not found.`);
      if (!target.found) suggestions.push(target.suggestion);
    }
    for (const requirement of requirementChecks) {
      if (requirement.met) correct.push(`Requirement evidence found: ${requirement.requirement}`);
      else incorrectOrMissing.push(`Requirement evidence not found: ${requirement.requirement}`);
    }
  } else if (category === 'quality') {
    const hasFunctions = /\bfunction\s+\w+|\b(?:const|let)\s+\w+\s*=\s*(?:\([^)]*\)|[a-z]\w*)\s*=>/i.test(source);
    const hasMultipleScripts = scriptFiles.length > 1;
    (hasFunctions ? correct : incorrectOrMissing).push(hasFunctions ? 'Named or arrow-function structure was found.' : 'No named or arrow-function structure was detected.');
    if (hasMultipleScripts) correct.push('JavaScript responsibilities are split across multiple source files.');
    if (!hasFunctions) suggestions.push('Break behavior into small, clearly named functions.');
    if (!hasMultipleScripts) suggestions.push('Separate concerns into focused files when the project grows.');
    if (source.length < 500) suggestions.push('Add the complete implementation and remove placeholder-only code.');
  } else {
    for (const requirement of requirementChecks) {
      if (requirement.met) correct.push(`Requirement evidence found: ${requirement.requirement}`);
      else incorrectOrMissing.push(`Requirement evidence not found: ${requirement.requirement}`);
    }
    const signals = [
      { pattern: /event handling|interaction|functionality|behavior/, key: 'addingTasks', label: 'Event-driven interaction' },
      { pattern: /render|display|interface|output/, key: 'filteringTasks', label: 'Visible output or state updates' },
      { pattern: /valid|empty|input/, key: 'emptyInputValidation', label: 'Input validation' }
    ].filter(signal => signal.pattern.test(criterionName));
    for (const signal of signals) {
      (features[signal.key] ? correct : incorrectOrMissing).push(features[signal.key] ? `${signal.label} code evidence found.` : `${signal.label} code evidence not found.`);
    }
    if (!correct.length && !incorrectOrMissing.length) {
      (scores.functionality >= 0.5 ? correct : incorrectOrMissing).push(scores.functionality >= 0.5 ? 'Basic interaction, rendering, or state evidence was found.' : 'Limited interaction, rendering, or state evidence was found.');
    }
    if (incorrectOrMissing.length) suggestions.push('Implement each missing requirement and verify its behavior with representative inputs.');
  }

  const totalSignals = correct.length + incorrectOrMissing.length;
  const evidenceRatio = totalSignals ? correct.length / totalSignals : scores[category];
  const baseScore = category === 'functionality'
    ? Math.min(1, scores.functionality * 0.7 + (requirementChecks.length ? requirementChecks.filter(item => item.met).length / requirementChecks.length : evidenceRatio) * 0.3)
    : scores[category];
  const categoryScore = Math.min(1, baseScore * 0.6 + evidenceRatio * 0.4);
  if (!suggestions.length && categoryScore >= 0.75) suggestions.push('Keep this implementation and verify it against the full project requirements.');
  if (!suggestions.length) suggestions.push('Add clearer code evidence for this criterion and test it before resubmitting.');
  const status = categoryScore >= 0.75 ? 'strong' : categoryScore > 0 ? 'partial' : 'missing';
  return {
    score: categoryScore,
    status,
    correct,
    incorrectOrMissing,
    suggestions,
    feedback: status === 'strong'
      ? `Good evidence found for ${criterion.name.toLowerCase()}.`
      : status === 'partial'
        ? `Some evidence found; address the missing items for ${criterion.name.toLowerCase()}.`
        : `No clear evidence found for ${criterion.name.toLowerCase()}.`
  };
}

export async function evaluatePracticalProject({ workspacePath, projectRootRelative = '.', assessment }) {
  const projectRoot = path.resolve(workspacePath, projectRootRelative);
  const rootRelative = path.relative(path.resolve(workspacePath), projectRoot);
  if (rootRelative.startsWith(`..${path.sep}`) || rootRelative === '..' || path.isAbsolute(rootRelative)) {
    throw new Error('The project root is outside the extracted workspace.');
  }

  const files = await collectProjectFiles(projectRoot);
  const comparablePaths = new Set(files.map(file => file.relativePath.toLowerCase()));
  const sourceFiles = [];
  let sourceBytes = 0;
  for (const file of files) {
    if (!SOURCE_EXTENSIONS.has(path.extname(file.relativePath).toLowerCase()) || sourceBytes >= MAX_SOURCE_BYTES) continue;
    const info = await fs.stat(file.fullPath);
    if (info.size > MAX_SOURCE_FILE_BYTES) continue;
    const buffer = await fs.readFile(file.fullPath);
    sourceFiles.push({ extension: path.extname(file.relativePath).toLowerCase(), text: buffer.toString('utf8') });
    sourceBytes += buffer.length;
  }

  const source = sourceFiles.map(file => file.text).join('\n').toLowerCase();
  const cssSource = sourceFiles.filter(file => ['.css', '.scss'].includes(file.extension)).map(file => file.text).join('\n').toLowerCase();
  const htmlFiles = files.filter(file => ['.html', '.htm'].includes(path.extname(file.relativePath).toLowerCase()));
  const styleFiles = files.filter(file => ['.css', '.scss'].includes(path.extname(file.relativePath).toLowerCase()));
  const scriptFiles = files.filter(file => ['.js', '.jsx', '.mjs', '.ts', '.tsx', '.vue'].includes(path.extname(file.relativePath).toLowerCase()));
  const features = identifyTodoFeatures(source, cssSource);
  const todoKeywords = ['todo', 'to-do', 'task'];
  const assessmentText = normalized([
    assessment?.title,
    ...(assessment?.tasks || []).flatMap(task => [task.title, task.problemStatement, ...(task.detailedRequirements || []), ...(task.expectedFunctionality || [])])
  ].join(' '));
  const isTodoProject = todoKeywords.some(keyword => assessmentText.includes(normalized(keyword)));
  const featureValues = Object.values(features);
  const featureCoverage = featureValues.length ? featureValues.filter(Boolean).length / featureValues.length : 0;
  const hasEntryFile = files.some(file => ['index.html', 'package.json', 'index.js', 'src/app.js', 'src/app.jsx', 'src/main.js', 'src/main.jsx'].includes(file.relativePath.toLowerCase()));
  const requiredFiles = (assessment?.tasks || []).flatMap(task => task.requiredFiles || []).filter(file => !/\.(css|js|jsx|html|json)$/i.test(file) || !/\b(css|js|jsx|html|json)\s+files?\b/i.test(file));
  const matchedRequiredFiles = requiredFiles.filter(required => comparablePaths.has(String(required).replace(/^\.\//, '').toLowerCase()));
  const requiredFileCoverage = requiredFiles.length ? matchedRequiredFiles.length / requiredFiles.length : (hasEntryFile ? 1 : 0);
  const interactionEvidence = matches(source, [/addEventListener|onclick|onsubmit|onchange/i]) ? 1 : 0;
  const renderingEvidence = matches(source, [/querySelector|getElementById|createElement|appendChild|innerHTML/i]) ? 1 : 0;
  const stateEvidence = matches(source, [/\.push\(|\.filter\(|\.map\(|localstorage/i]) ? 1 : 0;
  const hasSemanticHtml = matches(source, [/<main\b|<form\b|<button\b/i]) ? 1 : 0;
  const functionCount = (source.match(/\bfunction\s+\w+|\b(?:const|let)\s+\w+\s*=\s*(?:\([^)]*\)|[a-z]\w*)\s*=>/g) || []).length;
  const structuredSource = scriptFiles.length > 0 && functionCount > 0;
  const scores = {
    functionality: Math.min(1, interactionEvidence * 0.35 + renderingEvidence * 0.3 + stateEvidence * 0.2 + (isTodoProject ? featureCoverage * 0.15 : (scriptFiles.length ? 0.15 : 0))),
    quality: Math.min(1, (structuredSource ? 0.45 : 0.15) + (scriptFiles.length > 1 ? 0.2 : 0) + (styleFiles.length > 0 ? 0.15 : 0) + (source.length > 500 ? 0.2 : 0)),
    structure: Math.min(1, requiredFileCoverage * 0.75 + (hasEntryFile ? 0.25 : 0)),
    technology: Math.min(1, (htmlFiles.length ? 0.35 : 0) + (styleFiles.length ? 0.3 : 0) + (scriptFiles.length ? 0.35 : 0))
  };

  const tasks = (assessment?.tasks || []).map(task => {
    const requirements = [...(task.detailedRequirements || []), ...(task.expectedFunctionality || [])];
    const requirementEvidence = requirements.map(requirement => ({ requirement, met: evidenceForRequirement(requirement, source, features) })).filter(item => item.met !== null);
    const criteria = (task.criteria || []).map(criterion => {
      const category = criterionCategory(criterion);
      const evidence = criterionEvidence({
        criterion, category, task, requirements: requirementEvidence, source, files, htmlFiles, styleFiles,
        scriptFiles, hasEntryFile, scores, features
      });
      const maxMarks = Number(criterion.marks) || 0;
      const earned = Math.min(maxMarks, Math.round(maxMarks * evidence.score));
      return { name: criterion.name, category: criterion.category, earned, maxMarks, ...evidence };
    });
    return {
      title: task.title,
      earnedMarks: criteria.reduce((sum, criterion) => sum + criterion.earned, 0),
      maxMarks: criteria.reduce((sum, criterion) => sum + criterion.maxMarks, 0),
      criteria
    };
  });

  const score = tasks.reduce((sum, task) => sum + task.earnedMarks, 0);
  const totalPossible = tasks.reduce((sum, task) => sum + task.maxMarks, 0);
  const confidentIn = [];
  const improvementAreas = [];
  for (const task of tasks) {
    for (const criterion of task.criteria) {
      const evidenceRatio = criterion.maxMarks > 0 ? criterion.earned / criterion.maxMarks : 0;
      const area = `${task.title}: ${criterion.name}`;
      if (evidenceRatio >= 0.7) confidentIn.push(area);
      else improvementAreas.push(area);
    }
  }
  const strengths = [];
  const gaps = [];
  if (htmlFiles.length) strengths.push('HTML project files were found.');
  else gaps.push('Add an HTML page that serves as the project entry point.');
  if (styleFiles.length) strengths.push('CSS stylesheets were found.');
  else gaps.push('Add a stylesheet to style the interface.');
  if (scriptFiles.length) strengths.push('JavaScript source files were found.');
  else gaps.push('Add JavaScript source files for project behavior.');
  if (hasSemanticHtml) strengths.push('The markup includes common interactive or semantic HTML elements.');
  else gaps.push('Use semantic page elements and accessible form controls.');
  if (isTodoProject) {
    for (const [key, label] of [['addingTasks', 'Task creation'], ['completingTasks', 'Task completion'], ['deletingTasks', 'Task deletion'], ['filteringTasks', 'Task filtering'], ['emptyInputValidation', 'Empty-input validation'], ['responsiveLayout', 'Responsive layout']]) {
      if (features[key]) strengths.push(`${label} has matching code evidence.`);
      else gaps.push(`Add or strengthen ${label.toLowerCase()}.`);
    }
  }
  if (!files.length) gaps.push('The ZIP contains no project files that could be reviewed.');
  const nextSteps = gaps.slice(0, 4).map(gap => gap.replace(/^Add /, 'Add ').replace(/\.$/, ' and resubmit.'));
  if (!nextSteps.length) nextSteps.push('Run the project locally, test the required interactions, and check the browser console.');
  return {
    score,
    totalPossible,
    passed: score >= (Number(assessment?.passingMarks) || 0),
    needsReview: false,
    status: 'Evaluated',
    strengths,
    gaps,
    confidentIn,
    improvementAreas,
    nextSteps,
    improvements: gaps,
    practicalReview: tasks
  };
}
