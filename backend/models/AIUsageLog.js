import mongoose from 'mongoose';

const aiUsageLogSchema = new mongoose.Schema({
  requestId: { type: String, required: true, unique: true, index: true },
  parentRequestId: { type: String, default: '', index: true },
  provider: { type: String, default: 'unknown' },
  model: { type: String, default: 'unknown' },
  inputTokens: { type: Number, default: 0, min: 0 },
  outputTokens: { type: Number, default: 0, min: 0 },
  totalTokens: { type: Number, default: 0, min: 0 },
  estimatedCost: { type: Number, default: null, min: 0 },
  durationMs: { type: Number, default: 0, min: 0 },
  status: { type: String, enum: ['success', 'failed'], required: true, index: true },
  feature: { type: String, required: true, index: true },
  student: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null, index: true },
  mentor: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null, index: true },
  assessment: { type: mongoose.Schema.Types.ObjectId, ref: 'Assessment', default: null },
  errorCode: { type: String, default: '' }
}, { timestamps: true });

aiUsageLogSchema.index({ mentor: 1, createdAt: -1 });
aiUsageLogSchema.index({ mentor: 1, feature: 1, createdAt: -1 });

export default mongoose.models.AIUsageLog || mongoose.model('AIUsageLog', aiUsageLogSchema);