import crypto from 'node:crypto';
import mongoose from 'mongoose';
import AIUsageLog from '../models/AIUsageLog.js';

function readPricing(env) {
  try {
    const pricing = JSON.parse(env.LLM_MODEL_PRICING || '{}');
    return pricing && typeof pricing === 'object' && !Array.isArray(pricing) ? pricing : {};
  } catch {
    return {};
  }
}

export function calculateEstimatedCost({ provider, model, inputTokens = 0, outputTokens = 0, env = process.env }) {
  const rates = readPricing(env)[`${provider}:${model}`];
  const inputRate = Number(rates?.inputPerMillion);
  const outputRate = Number(rates?.outputPerMillion);
  if (!Number.isFinite(inputRate) || inputRate < 0 || !Number.isFinite(outputRate) || outputRate < 0) return null;
  return (Math.max(0, Number(inputTokens) || 0) * inputRate + Math.max(0, Number(outputTokens) || 0) * outputRate) / 1_000_000;
}

const validRef = value => value && mongoose.Types.ObjectId.isValid(String(value)) ? value : null;

async function saveUsageLog(log, UsageModel) {
  if (UsageModel === AIUsageLog && mongoose.connection.readyState !== 1) return;
  try {
    await UsageModel.create(log);
  } catch (error) {
    console.error(JSON.stringify({ event: 'ai_usage_log_failed', requestId: log.requestId, error: error.message }));
  }
}

export async function trackAIRequest({
  operation,
  feature,
  references = {},
  requestId = crypto.randomUUID(),
  parentRequestId = '',
  fallbackProvider,
  fallbackModel,
  env = process.env,
  UsageModel = AIUsageLog,
  now = () => Date.now()
}) {
  const startedAt = now();
  const provider = String(fallbackProvider || env.LLM_PROVIDER || (env.OPENAI_API_KEY ? 'openai' : env.GEMINI_API_KEY ? 'google' : 'unknown'));
  const model = String(fallbackModel || env.LLM_MODEL || env.OPENAI_MODEL || env.GEMINI_MODEL || 'unknown');
  try {
    const result = await operation();
    const usage = result?.usage || {};
    const finalProvider = usage.provider || provider;
    const finalModel = usage.model || model;
    await saveUsageLog({
      requestId,
      parentRequestId,
      provider: finalProvider,
      model: finalModel,
      inputTokens: Number(usage.inputTokens) || 0,
      outputTokens: Number(usage.outputTokens) || 0,
      totalTokens: Number(usage.totalTokens) || 0,
      estimatedCost: calculateEstimatedCost({ provider: finalProvider, model: finalModel, inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, env }),
      durationMs: Math.max(0, now() - startedAt),
      status: 'success',
      feature,
      student: validRef(references.student),
      mentor: validRef(references.mentor),
      assessment: validRef(references.assessment),
      errorCode: ''
    }, UsageModel);
    return { ...result, requestId };
  } catch (error) {
    const usage = error.usage || {};
    const failedProvider = usage.provider || provider;
    const failedModel = usage.model || model;
    await saveUsageLog({
      requestId,
      parentRequestId,
      provider: failedProvider,
      model: failedModel,
      inputTokens: Number(usage.inputTokens) || 0,
      outputTokens: Number(usage.outputTokens) || 0,
      totalTokens: Number(usage.totalTokens) || 0,
      estimatedCost: calculateEstimatedCost({ provider: failedProvider, model: failedModel, inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, env }),
      durationMs: Math.max(0, now() - startedAt),
      status: 'failed',
      feature,
      student: validRef(references.student),
      mentor: validRef(references.mentor),
      assessment: validRef(references.assessment),
      errorCode: String(error.code || error.name || 'LLM_REQUEST_FAILED').slice(0, 80)
    }, UsageModel);
    error.requestId = requestId;
    throw error;
  }
}