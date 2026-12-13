import test from 'node:test';
import assert from 'node:assert/strict';
import dotenv from 'dotenv';
import { fileURLToPath } from 'node:url';
import { createAssessmentEvaluationService } from '../services/llmService.js';

dotenv.config({ path: fileURLToPath(new URL('../../.env', import.meta.url)), quiet: true });
const integrationEnabled = process.env.RUN_LLM_INTEGRATION_TEST === 'true';

const verifyProvider = async provider => {
  const keyName = provider === 'openai' ? 'OPENAI_API_KEY' : 'GEMINI_API_KEY';
  const modelName = provider === 'openai' ? 'OPENAI_MODEL' : 'GEMINI_MODEL';
  const env = {
    ...process.env,
    LLM_PROVIDER: provider,
    LLM_MODEL: process.env.LLM_MODEL || process.env[modelName] || (provider === 'openai' ? 'gpt-4o-mini' : 'gemini-3-flash-preview')
  };
  const service = createAssessmentEvaluationService({ env, UsageModel: { create: async () => {} } });
  const response = await service.evaluate({
    assessment: {
      title: 'Addition',
      subject: 'Mathematics',
      topic: 'Addition',
      totalMarks: 1,
      questions: [{ text: 'What is 2 + 2?', type: 'Short Answer', marks: 1, expectedAnswer: '4', evaluationGuidelines: 'Award one mark for 4.' }]
    },
    criteria: [{ questionIndex: 0, maxScore: 1, expectedAnswer: '4' }],
    submission: { answers: [{ questionIndex: 0, answer: '4' }] }
  });
  assert.equal(response.usage.provider, provider);
  assert.equal(response.evaluation.maxScore, 1);
  assert.equal(response.evaluation.questionWiseFeedback.length, 1);
  assert.ok(response.usage.totalTokens > 0);
};

test('OpenAI live provider returns a schema-valid evaluation', { skip: !integrationEnabled || !process.env.OPENAI_API_KEY }, () => verifyProvider('openai'));
test('Gemini live provider returns a schema-valid evaluation', { skip: !integrationEnabled || !process.env.GEMINI_API_KEY }, () => verifyProvider('google'));