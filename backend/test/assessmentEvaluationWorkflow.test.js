import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateWrittenSubmission } from '../services/assessmentEvaluationWorkflow.js';

const evaluation = {
  score: 2,
  maxScore: 5,
  strengths: [],
  weaknesses: ['The explanation omits a required step.'],
  conceptualGaps: [],
  suggestions: ['Explain the missing step.'],
  questionWiseFeedback: [{ questionIndex: 0, score: 2, maxScore: 5, feedback: 'Part of the reasoning is correct.', status: 'partial' }],
  confidence: 'medium',
  evidence: [{ questionIndex: 0, submissionQuote: 'I add the values.', claim: 'The explanation omits a required step.' }]
};

test('evaluates only written answers and maps feedback back to assessment question indexes', async () => {
  let input;
  let saved;
  const assessment = {
    _id: 'assessment-1', title: 'Mixed', totalMarks: 10, questions: [
      { type: 'Multiple Choice', marks: 5 },
      { type: 'Short Answer', marks: 5, expectedAnswer: 'Describe addition.' }
    ]
  };
  const response = await evaluateWrittenSubmission({
    assessment,
    answers: [{ questionIndex: 0, answer: 'correct' }, { questionIndex: 1, answer: 'I add the values.' }],
    attemptId: 'attempt-1',
    evaluationService: { evaluate: async args => { input = args; return { evaluation, usage: { totalTokens: 10 } }; } },
    saveEvaluationResult: async value => { saved = value; }
  });
  assert.equal(input.assessment.questions.length, 1);
  assert.equal(input.submission.answers[0].questionIndex, 0);
  assert.equal(response.evaluation.questionWiseFeedback[0].questionIndex, 1);
  assert.equal(saved.evaluation.evidence[0].questionIndex, 1);
  assert.equal(response.usage.totalTokens, 10);
});

test('skips the model for assessments containing only deterministic objective questions', async () => {
  let called = false;
  const response = await evaluateWrittenSubmission({
    assessment: { id: 'assessment-1', questions: [{ type: 'Multiple Choice', marks: 5 }] },
    answers: [{ questionIndex: 0, answer: 'A' }],
    evaluationService: { evaluate: async () => { called = true; } }
  });
  assert.equal(response.evaluation, null);
  assert.equal(called, false);
});

test('skips unanswered written questions instead of sending empty content to the model', async () => {
  let called = false;
  const response = await evaluateWrittenSubmission({
    assessment: { id: 'assessment-1', totalMarks: 5, questions: [{ type: 'Short Answer', marks: 5 }] },
    answers: [{ questionIndex: 0, answer: '  ' }],
    evaluationService: { evaluate: async () => { called = true; } }
  });
  assert.equal(response.evaluation, null);
  assert.equal(called, false);
});