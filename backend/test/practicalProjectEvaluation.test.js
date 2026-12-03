import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { evaluatePracticalProject } from '../utils/practicalProjectEvaluation.js';

async function createProject(files) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'skilllens-evaluation-test-'));
  for (const [relativePath, contents] of Object.entries(files)) {
    const fullPath = path.join(root, relativePath);
    await fs.mkdir(path.dirname(fullPath), { recursive: true });
    await fs.writeFile(fullPath, contents);
  }
  return root;
}

const assessment = {
  title: 'Todo App - Testing Practical',
  passingMarks: 10,
  tasks: [{
    title: 'Build a Todo application',
    detailedRequirements: ['Add a task from the form.', 'Prevent empty tasks.'],
    expectedFunctionality: ['Delete tasks.', 'Filter active and completed tasks.', 'Use a responsive layout.'],
    requiredFiles: ['index.html', 'style.css', 'script.js'],
    criteria: [
      { name: 'Task functionality', category: 'Functional correctness', marks: 10 },
      { name: 'Visual design and responsiveness', category: 'Technology-specific implementation', marks: 5 },
      { name: 'Project structure', category: 'Project structure', marks: 5 }
    ]
  }]
};

test('evaluates a Todo project locally and returns rubric feedback', async () => {
  const root = await createProject({
    'index.html': '<main><form><input required><button>Add task</button></form><ul></ul></main>',
    'style.css': '@media (max-width: 600px) { main { display: grid; } }',
    'script.js': "const tasks = []; form.addEventListener('submit', event => { if (!input.value.trim()) return; tasks.push(input.value); list.innerHTML = tasks.filter(task => task); });"
  });
  try {
    const result = await evaluatePracticalProject({ workspacePath: root, assessment });
    assert.equal(result.status, 'Evaluated');
    assert.equal(result.needsReview, false);
    assert.equal(result.totalPossible, 20);
    assert.ok(result.score >= 0 && result.score <= result.totalPossible);
    assert.equal(result.practicalReview.length, 1);
    assert.equal(result.practicalReview[0].criteria.length, 3);
    assert.equal(result.summary, undefined);
    assert.equal(result.mentorFeedback, undefined);
    assert.ok(result.strengths.length > 0);
    assert.ok(result.nextSteps.length > 0);
    assert.ok(result.confidentIn.includes('Build a Todo application: Project structure'));
    assert.ok(Array.isArray(result.improvementAreas));
    for (const criterion of result.practicalReview[0].criteria) {
      assert.ok(['strong', 'partial', 'missing'].includes(criterion.status));
      assert.ok(Array.isArray(criterion.correct));
      assert.ok(Array.isArray(criterion.incorrectOrMissing));
      assert.ok(Array.isArray(criterion.suggestions) && criterion.suggestions.length > 0);
    }
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('reports missing project files and weak implementation evidence', async () => {
  const root = await createProject({ 'README.md': 'Todo application project.' });
  try {
    const result = await evaluatePracticalProject({ workspacePath: root, assessment });
    assert.equal(result.score, 0);
    assert.equal(result.passed, false);
    assert.ok(result.gaps.some(gap => gap.includes('HTML')));
    assert.ok(result.gaps.some(gap => gap.includes('JavaScript')));
    assert.ok(Array.isArray(result.confidentIn));
    assert.ok(result.improvementAreas.length > 0);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
