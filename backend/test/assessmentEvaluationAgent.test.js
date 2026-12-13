import test from 'node:test';
import assert from 'node:assert/strict';
import { createAssessmentEvaluationAgent } from '../services/assessmentEvaluationAgent.js';

const assessment = { id: 'assessment-1', totalMarks: 5, questions: [{ marks: 5 }] };
const submission = { assessmentId: 'assessment-1', answers: [{ questionIndex: 0, answer: 'I add the values.' }] };
const output = {
  score: 2, maxScore: 5, strengths: [], weaknesses: ['The explanation omits a required step.'], conceptualGaps: [],
  suggestions: ['Explain the missing step.'], questionWiseFeedback: [{ questionIndex: 0, score: 2, maxScore: 5, feedback: 'Part of the reasoning is correct.', status: 'partial' }],
  confidence: 'medium', evidence: [{ questionIndex: 0, submissionQuote: 'I add the values.', claim: 'The explanation omits a required step.' }]
};

const agentFor = ({ save = async result => result, evaluate = async () => ({ evaluation: output, usage: { totalTokens: 10 } }) } = {}) => createAssessmentEvaluationAgent({
  fetchAssessment: async () => assessment,
  fetchStudentSubmission: async () => submission,
  fetchEvaluationCriteria: async () => [{ questionIndex: 0, maxScore: 5 }],
  evaluateAnswer: evaluate,
  saveEvaluationResult: save
});

test('runs scoped tools, tracks task state, and saves only verified evaluation output', async () => {
  const saved = [];
  const states = [];
  const agent = createAssessmentEvaluationAgent({
    fetchAssessment: async () => assessment,
    fetchStudentSubmission: async () => submission,
    fetchEvaluationCriteria: async () => [{ questionIndex: 0, maxScore: 5 }],
    evaluateAnswer: async () => ({ evaluation: output, usage: { totalTokens: 10 } }),
    saveEvaluationResult: async result => saved.push(result),
    onTaskState: state => states.push(state.status)
  });
  const result = await agent.run({ requestId: 'req-1' });
  assert.equal(result.taskState.status, 'completed');
  assert.equal(result.usage.totalTokens, 10);
  assert.equal(saved.length, 1);
  assert.ok(result.taskState.completedTools.includes('generateLearningRecommendations'));
  assert.ok(states.includes('running'));
  assert.equal(states.at(-1), 'completed');
});

test('does not save when assessment and submission scope do not match', async () => {
  let saved = false;
  const agent = createAssessmentEvaluationAgent({
    fetchAssessment: async () => assessment,
    fetchStudentSubmission: async () => ({ ...submission, assessmentId: 'other-assessment' }),
    fetchEvaluationCriteria: async () => [],
    evaluateAnswer: async () => ({ evaluation: output }),
    saveEvaluationResult: async () => { saved = true; }
  });
  await assert.rejects(() => agent.run(), /does not belong/);
  assert.equal(saved, false);
});

test('retries once with grounding issues and fails closed if output remains unsupported', async () => {
  let calls = 0;
  let saved = false;
  const badOutput = { ...output, evidence: [{ ...output.evidence[0], submissionQuote: 'fabricated' }] };
  const agent = agentFor({
    evaluate: async input => {
      calls += 1;
      assert.equal(calls === 2, Array.isArray(input.correctionIssues));
      return { evaluation: badOutput };
    },
    save: async () => { saved = true; }
  });
  await assert.rejects(() => agent.run(), /Grounding verification failed/);
  assert.equal(calls, 2);
  assert.equal(saved, false);
});