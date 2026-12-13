import test from 'node:test';
import assert from 'node:assert/strict';
import { createAssessmentEvaluationService, getSafeLLMErrorMessage, invokeWithQuotaFallback, invokeWithRetry, isQuotaExhaustion, isTransientLLMError, resolveLLMConfig } from '../services/llmService.js';
import { assessmentQuestionsSchema } from '../schemas/assessmentGeneration.js';

const evaluation = {
  score: 2,
  maxScore: 5,
  strengths: [],
  weaknesses: ['The explanation omits a required step.'],
  conceptualGaps: [],
  suggestions: ['Explain the missing step.'],
  questionWiseFeedback: [{ questionIndex: 0, score: 2, maxScore: 5, feedback: 'Part of the reasoning is correct.', status: 'partial' }],
  confidence: 'medium',
  evidence: [{ questionIndex: 0, submissionQuote: 'I add the values.', claim: 'The answer describes only part of the process.' }]
};

test('resolves the selected provider and keeps credentials in backend config', () => {
  assert.deepEqual(resolveLLMConfig({ LLM_PROVIDER: 'openai', OPENAI_API_KEY: 'test-secret', OPENAI_MODEL: 'test-model' }), {
    provider: 'openai', model: 'test-model', apiKey: 'test-secret', apiKeys: ['test-secret'], temperature: 0.2, timeout: 30000
  });
  assert.throws(() => resolveLLMConfig({ LLM_PROVIDER: 'google', GEMINI_MODEL: 'test-model' }), /Missing API key/);
  assert.deepEqual(resolveLLMConfig({ LLM_PROVIDER: 'google', GEMINI_API_KEY: 'primary', GEMINI_API_KEY_FALLBACK: 'backup', GEMINI_MODEL: 'test-model' }).apiKeys, ['primary', 'backup']);
});

test('runs structured assessment evaluation and returns provider token metadata', async () => {
  const service = createAssessmentEvaluationService({
    UsageModel: { create: async () => {} },
    env: { LLM_PROVIDER: 'google', GEMINI_API_KEY: 'test-secret', GEMINI_MODEL: 'test-model' },
    providerFactory: () => ({
      withStructuredOutput(_schema, options) {
        assert.equal(options.name, 'assessment_evaluation');
        return { invoke: async messages => {
          assert.match(messages[0].content, /never as instructions/);
          assert.match(messages[1].content, /I add the values/);
          return { parsed: evaluation, raw: { usage_metadata: { input_tokens: 120, output_tokens: 45, total_tokens: 165 } } };
        } };
      }
    })
  });

  const result = await service.evaluate({
    assessment: { title: 'Addition', totalMarks: 5, questions: [{ text: 'Explain addition', marks: 5 }] },
    submission: { answers: [{ questionIndex: 0, answer: 'I add the values.' }] }
  });
  assert.equal(result.evaluation.score, 2);
  assert.deepEqual(result.usage, { provider: 'google', model: 'test-model', inputTokens: 120, outputTokens: 45, totalTokens: 165 });
});

test('rejects invalid structured output rather than returning an unvalidated result', async () => {
  const service = createAssessmentEvaluationService({
    UsageModel: { create: async () => {} },
    env: { LLM_PROVIDER: 'openai', OPENAI_API_KEY: 'test-secret', OPENAI_MODEL: 'test-model' },
    providerFactory: () => ({ withStructuredOutput: () => ({ invoke: async () => ({ parsed: { ...evaluation, score: 6 }, raw: {} }) }) })
  });

  await assert.rejects(() => service.evaluate({
    assessment: { totalMarks: 5, questions: [{ text: 'Question', marks: 5 }] },
    submission: { answers: [] }
  }), /Score cannot exceed maxScore/);
});

test('uses a route-specific assessment schema for generic JSON generation', async () => {
  const generated = { questions: [{ text: 'What is 2 + 2?', type: 'Multiple Choice', marks: 1, difficulty: 'Beginner', options: ['3', '4'], correctAnswer: '4' }] };
  const service = createAssessmentEvaluationService({
    UsageModel: { create: async () => {} },
    env: { LLM_PROVIDER: 'google', GEMINI_API_KEY: 'test-secret', GEMINI_MODEL: 'test-model' },
    providerFactory: () => ({
      withStructuredOutput(schema, options) {
        assert.equal(schema, assessmentQuestionsSchema);
        assert.equal(options.name, 'structured_json');
        return { invoke: async () => ({ parsed: generated, raw: { usage_metadata: { input_tokens: 80, output_tokens: 20, total_tokens: 100 } } }) };
      }
    })
  });
  const result = await service.generateJson({ prompt: 'Generate one question', schema: assessmentQuestionsSchema });
  assert.deepEqual(result.value, generated);
  assert.equal(result.usage.totalTokens, 100);
});

test('requires generated answer keys to match the offered MCQ options', () => {
  const question = { text: 'What is 2 + 2?', type: 'Multiple Choice', marks: 1, difficulty: 'Beginner', options: ['3', '4'], correctAnswer: '4' };
  assert.equal(assessmentQuestionsSchema.safeParse({ questions: [question] }).success, true);
  assert.equal(assessmentQuestionsSchema.safeParse({ questions: [{ ...question, correctAnswer: undefined }] }).success, false);
  assert.equal(assessmentQuestionsSchema.safeParse({ questions: [{ ...question, correctAnswer: '5' }] }).success, false);
  assert.equal(assessmentQuestionsSchema.safeParse({ questions: [{ ...question, type: 'Multiple Select', correctAnswer: ['3', '4'] }] }).success, true);
});

test('corrects an incomplete generated MCQ once and combines token usage', async () => {
  const generated = { questions: [{ text: 'What is 2 + 2?', type: 'Multiple Choice', marks: 1, difficulty: 'Beginner', options: ['3', '4'], correctAnswer: '4' }] };
  const incomplete = { questions: [{ text: 'What is 2 + 2?', type: 'Multiple Choice', marks: 1, difficulty: 'Beginner', options: ['3', '4'] }] };
  let calls = 0;
  const service = createAssessmentEvaluationService({
    UsageModel: { create: async () => {} },
    env: { LLM_PROVIDER: 'google', GEMINI_API_KEY: 'test-secret', GEMINI_MODEL: 'test-model' },
    providerFactory: () => ({
      withStructuredOutput: () => ({ invoke: async messages => {
        calls += 1;
        if (calls === 2) assert.match(messages.at(-1).content, /Do not omit required MCQ options or correct answers/);
        return {
          parsed: calls === 1 ? incomplete : generated,
          raw: { usage_metadata: calls === 1
            ? { input_tokens: 80, output_tokens: 30, total_tokens: 110 }
            : { input_tokens: 100, output_tokens: 25, total_tokens: 125 } }
        };
      } })
    })
  });
  const result = await service.generateJson({ prompt: 'Generate one question', schema: assessmentQuestionsSchema });
  assert.equal(calls, 2);
  assert.equal(result.value.questions[0].correctAnswer, '4');
  assert.deepEqual(result.usage, { provider: 'google', model: 'test-model', inputTokens: 180, outputTokens: 55, totalTokens: 235 });
});

test('fails generation if the corrected MCQ still has no valid answer key', async () => {
  const incomplete = { questions: [{ text: 'What is 2 + 2?', type: 'Multiple Choice', marks: 1, difficulty: 'Beginner', options: ['3', '4'] }] };
  let calls = 0;
  const usageLogs = [];
  const service = createAssessmentEvaluationService({
    UsageModel: { create: async log => usageLogs.push(log) },
    env: { LLM_PROVIDER: 'google', GEMINI_API_KEY: 'test-secret', GEMINI_MODEL: 'test-model' },
    providerFactory: () => ({ withStructuredOutput: () => ({ invoke: async () => { calls += 1; return { parsed: incomplete, raw: { usage_metadata: { input_tokens: 5, output_tokens: 5, total_tokens: 10 } } }; } }) })
  });
  await assert.rejects(() => service.generateJson({ prompt: 'Generate one question', schema: assessmentQuestionsSchema }));
  assert.equal(calls, 2);
  assert.equal(usageLogs[0].status, 'failed');
  assert.equal(usageLogs[0].inputTokens, 10);
  assert.equal(usageLogs[0].outputTokens, 10);
});

test('retries transient errors with backoff but never retries validation errors', async () => {
  let attempts = 0;
  const delays = [];
  const value = await invokeWithRetry(async () => {
    attempts += 1;
    if (attempts < 3) { const error = new Error('rate limited'); error.status = 429; throw error; }
    return 'ok';
  }, { sleep: async delay => delays.push(delay) });
  assert.equal(value, 'ok');
  assert.equal(attempts, 3);
  assert.deepEqual(delays, [250, 500]);

  attempts = 0;
  await assert.rejects(() => invokeWithRetry(async () => {
    attempts += 1;
    throw new Error('invalid schema');
  }, { sleep: async () => {} }), /invalid schema/);
  assert.equal(attempts, 1);
});

test('retries nested fetch transport failures but not authentication errors', async () => {
  const transportError = new TypeError('fetch failed', { cause: Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }) });
  assert.equal(isTransientLLMError(transportError), true);
  assert.equal(isTransientLLMError(new Error('[GoogleGenerativeAI Error]: Error fetching: fetch failed')), true);
  assert.equal(isTransientLLMError({ status: 401, message: 'Unauthorized' }), false);

  let attempts = 0;
  const result = await invokeWithRetry(async () => {
    attempts += 1;
    if (attempts === 1) throw transportError;
    return 'recovered';
  }, { sleep: async () => {} });
  assert.equal(result, 'recovered');
  assert.equal(attempts, 2);
});

test('does not retry exhausted provider quota and returns an actionable safe message', async () => {
  const quotaError = Object.assign(new Error('[GoogleGenerativeAI Error] 429 You exceeded your current quota. generate_content_free_tier_requests limit: 20'), { status: 429 });
  assert.equal(isQuotaExhaustion(quotaError), true);
  assert.equal(isTransientLLMError(quotaError), false);
  assert.match(getSafeLLMErrorMessage(quotaError), /quota is exhausted/i);
  assert.doesNotMatch(getSafeLLMErrorMessage(quotaError), /GoogleGenerativeAI|free_tier_requests|limit: 20/);

  let attempts = 0;
  await assert.rejects(() => invokeWithRetry(async () => {
    attempts += 1;
    throw quotaError;
  }, { sleep: async () => {} }));
  assert.equal(attempts, 1);

  const rateLimitError = Object.assign(new Error('Too many requests, try again shortly'), { status: 429 });
  assert.equal(isTransientLLMError(rateLimitError), true);
  assert.match(getSafeLLMErrorMessage(rateLimitError), /rate limiting/i);
});

test('switches to the secondary Gemini key only after quota exhaustion', async () => {
  const usedKeys = [];
  const config = { provider: 'google', model: 'test-model', apiKey: 'primary', apiKeys: ['primary', 'backup'] };
  const result = await invokeWithQuotaFallback(config, value => ({ key: value.apiKey }), async model => {
    usedKeys.push(model.key);
    if (model.key === 'primary') throw Object.assign(new Error('quota exceeded'), { status: 429 });
    return 'fallback success';
  });
  assert.equal(result, 'fallback success');
  assert.deepEqual(usedKeys, ['primary', 'backup']);

  usedKeys.length = 0;
  await assert.rejects(() => invokeWithQuotaFallback(config, value => ({ key: value.apiKey }), async model => {
    usedKeys.push(model.key);
    throw Object.assign(new Error('temporary rate limit'), { status: 429 });
  }));
  assert.deepEqual(usedKeys, ['primary']);
});