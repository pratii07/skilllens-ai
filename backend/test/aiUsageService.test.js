import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateEstimatedCost, trackAIRequest } from '../services/aiUsageService.js';

test('calculates cost from configured provider and model rates only', () => {
  const env = { LLM_MODEL_PRICING: JSON.stringify({ 'google:test-model': { inputPerMillion: 2, outputPerMillion: 8 } }) };
  assert.equal(calculateEstimatedCost({ provider: 'google', model: 'test-model', inputTokens: 500000, outputTokens: 250000, env }), 3);
  assert.equal(calculateEstimatedCost({ provider: 'google', model: 'unpriced', inputTokens: 10, outputTokens: 10, env }), null);
  assert.equal(calculateEstimatedCost({ provider: 'google', model: 'test-model', inputTokens: 10, outputTokens: 10, env: {} }), null);
});

test('records token metadata, duration, request status, feature, and references', async () => {
  const logs = [];
  const UsageModel = { create: async value => logs.push(value) };
  let time = 10;
  const result = await trackAIRequest({
    operation: async () => ({ value: 'ok', usage: { provider: 'google', model: 'test-model', inputTokens: 12, outputTokens: 8, totalTokens: 20 } }),
    feature: 'assessment_evaluation',
    references: { student: '507f1f77bcf86cd799439011', mentor: '507f1f77bcf86cd799439012', assessment: '507f1f77bcf86cd799439013' },
    requestId: 'req-test',
    env: { LLM_MODEL_PRICING: JSON.stringify({ 'google:test-model': { inputPerMillion: 1, outputPerMillion: 2 } }) },
    UsageModel,
    now: () => time++
  });
  assert.equal(result.requestId, 'req-test');
  assert.equal(logs[0].totalTokens, 20);
  assert.equal(logs[0].status, 'success');
  assert.equal(logs[0].feature, 'assessment_evaluation');
  assert.equal(logs[0].estimatedCost, 0.000028);
  assert.equal(logs[0].durationMs, 1);
});

test('records failed requests without retrying or leaking provider errors to the log', async () => {
  const logs = [];
  const UsageModel = { create: async value => logs.push(value) };
  await assert.rejects(() => trackAIRequest({
    operation: async () => { const error = new Error('private upstream detail'); error.code = 'ETIMEDOUT'; throw error; },
    feature: 'assessment_evaluation',
    requestId: 'req-failed',
    env: { LLM_PROVIDER: 'google', GEMINI_MODEL: 'test-model' },
    UsageModel
  }), /private upstream detail/);
  assert.equal(logs[0].status, 'failed');
  assert.equal(logs[0].errorCode, 'ETIMEDOUT');
  assert.equal('error' in logs[0], false);
});