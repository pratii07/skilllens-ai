import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizePracticalAssessment, toStudentPracticalTasks, validatePracticalAssessment } from '../utils/practicalAssessment.js';
import Assessment from '../models/Assessment.js';

const validPractical = overrides => ({
  title: 'React task', technology: 'React', difficulty: 'Beginner', duration: 60,
  tasks: [{
    title: 'Build a card', problemStatement: 'Create a reusable card component.', marks: 10,
    detailedRequirements: 'Use props\nSupport a title', expectedFunctionality: 'Render the title',
    criteria: [{ name: 'Functional correctness', category: 'Functional correctness', marks: 6 }, { name: 'Code quality', category: 'Code quality', marks: 4 }],
    testCases: [{ description: 'renders title', expectedBehavior: 'Title is visible', visibility: 'visible' }, { description: 'hidden check', expectedBehavior: 'No errors', visibility: 'hidden' }]
  }],
  ...overrides
});

test('normalizes a practical assessment and derives total marks from task marks', () => {
  const { errors, assessment } = normalizePracticalAssessment(validPractical());
  assert.deepEqual(errors, []);
  assert.equal(assessment.assessmentType, 'practical');
  assert.equal(assessment.subject, 'React');
  assert.equal(assessment.totalMarks, 10);
  assert.deepEqual(assessment.tasks[0].detailedRequirements, ['Use props', 'Support a title']);
});

test('rejects criterion allocations that exceed or fall short of task marks', () => {
  const assessment = validPractical();
  assessment.tasks[0].criteria[0].marks = 5;
  assert.match(validatePracticalAssessment(assessment).join(' '), /criterion marks must add up/);
});

test('requires at least one valid practical task and a supported technology', () => {
  const errors = validatePracticalAssessment(validPractical({ technology: 'Python', tasks: [] })).join(' ');
  assert.match(errors, /supported technology/);
  assert.match(errors, /at least one practical task/);
});

test('removes hidden test cases from the student-facing task data', () => {
  const { assessment } = normalizePracticalAssessment(validPractical());
  const visible = toStudentPracticalTasks(assessment.tasks);
  assert.equal(visible[0].testCases.length, 1);
  assert.equal(visible[0].testCases[0].visibility, 'visible');
});

test('accepts a published practical assessment without changing the manual question requirement', async () => {
  const { assessment } = normalizePracticalAssessment(validPractical());
  await new Assessment({ ...assessment, status: 'published' }).validate();
  const legacyManual = new Assessment({
    title: 'Legacy quiz', subject: 'DBMS', phase: 'Phase 1', topic: 'Tables', difficulty: 'Beginner',
    duration: 20, totalMarks: 1, passingMarks: 0, status: 'published',
    questions: [{ text: 'What is a row?', type: 'Multiple Choice', marks: 1, difficulty: 'Beginner', options: ['Row'], correctAnswer: 'Row' }]
  });
  await legacyManual.validate();
  assert.equal(legacyManual.assessmentType, 'manual');
});
