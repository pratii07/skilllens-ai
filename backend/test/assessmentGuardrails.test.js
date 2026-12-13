import test from 'node:test';
import assert from 'node:assert/strict';
import { validateSubmissionInput, verifyGroundedEvaluation } from '../services/assessmentGuardrails.js';

const assessment = {
  totalMarks: 5,
  questions: [{ marks: 5 }]
};
const submission = { answers: [{ questionIndex: 0, answer: 'I add the values.' }] };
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

test('rejects empty, duplicate, malformed and out-of-range submission answers', () => {
  assert.throws(() => validateSubmissionInput([], 1), /At least one answer/);
  assert.throws(() => validateSubmissionInput([{ questionIndex: 0 }], 1), /include an answer/);
  assert.throws(() => validateSubmissionInput([{ questionIndex: 0, answer: 'a' }, { questionIndex: 0, answer: 'b' }], 1), /one answer per question/);
  assert.throws(() => validateSubmissionInput([{ questionIndex: 1, answer: 'a' }], 1), /unknown question/);
});

test('requires verbatim answer evidence for weakness claims and feedback references', () => {
  assert.equal(verifyGroundedEvaluation(evaluation, { assessment, submission }).valid, true);
  const ungrounded = { ...evaluation, evidence: [{ ...evaluation.evidence[0], submissionQuote: 'invented text' }] };
  const result = verifyGroundedEvaluation(ungrounded, { assessment, submission });
  assert.equal(result.valid, false);
  assert.ok(result.issues.some(issue => issue.includes('verbatim')));
});

test('requires complete feedback and consistent question scores', () => {
  const result = verifyGroundedEvaluation({ ...evaluation, questionWiseFeedback: [] }, { assessment, submission });
  assert.equal(result.valid, false);
  assert.ok(result.issues.some(issue => issue.includes('every assessment question')));
});

test('rejects invalid scores, missing required fields, and unknown question references', () => {
  assert.throws(() => verifyGroundedEvaluation({ ...evaluation, score: 6 }, { assessment, submission }));
  assert.throws(() => verifyGroundedEvaluation({ score: 1 }, { assessment, submission }));
  assert.throws(() => verifyGroundedEvaluation({
    ...evaluation,
    questionWiseFeedback: [{ ...evaluation.questionWiseFeedback[0], questionIndex: 1 }],
    evidence: [{ ...evaluation.evidence[0], questionIndex: 1 }]
  }, { assessment, submission }), /unknown question/);
});

test('rejects unsupported weaknesses and accepts explicit insufficient-evidence output', () => {
  const unsupported = verifyGroundedEvaluation({
    ...evaluation,
    weaknesses: ['The student cannot explain multiplication.']
  }, { assessment, submission });
  assert.equal(unsupported.valid, false);
  assert.ok(unsupported.issues.some(issue => issue.includes('Claim lacks matching answer evidence')));

  const insufficient = verifyGroundedEvaluation({
    score: 0,
    maxScore: 5,
    strengths: [],
    weaknesses: [],
    conceptualGaps: [],
    suggestions: ['Submit a written response for review.'],
    questionWiseFeedback: [{ questionIndex: 0, score: 0, maxScore: 5, feedback: 'Insufficient evidence to assess this answer.', status: 'insufficient_evidence' }],
    confidence: 'low',
    evidence: []
  }, { assessment, submission });
  assert.equal(insufficient.valid, true);
});