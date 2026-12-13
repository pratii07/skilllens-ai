import mongoose from 'mongoose';

const reviewItemSchema = new mongoose.Schema({
  index: Number,
  text: String,
  type: { type: String },
  status: { type: String, enum: ['correct', 'wrong', 'not_answered', 'needs_review'] },
  answer: mongoose.Schema.Types.Mixed,
  correctAnswer: mongoose.Schema.Types.Mixed,
  expectedAnswer: String,
  earned: Number,
  maxMarks: Number,
  aiAnalysis: String,
  feedback: String,
  options: [mongoose.Schema.Types.Mixed],
  correct: Boolean,
  explanation: String
}, { _id: false });

const questionResultSchema = new mongoose.Schema({
  index: Number,
  text: String,
  type: String,
  status: { type: String, enum: ['correct', 'wrong', 'not_answered', 'needs_review'] },
  answer: mongoose.Schema.Types.Mixed,
  correctAnswer: mongoose.Schema.Types.Mixed,
  expectedAnswer: String,
  earned: Number,
  maxMarks: Number,
  feedback: String,
  aiAnalysis: String
}, { _id: false });

const evidenceSchema = new mongoose.Schema({
  questionIndex: Number,
  submissionQuote: String,
  claim: String
}, { _id: false });

const practicalSubmissionSchema = new mongoose.Schema({
  status: { type: String, enum: ['awaiting_evaluation', 'evaluating', 'evaluated', 'failed'], default: 'awaiting_evaluation' },
  submittedAt: { type: Date, default: Date.now }
}, { _id: false });

const submissionSchema = new mongoose.Schema({
  assessment: { type: mongoose.Schema.Types.ObjectId, ref: 'Assessment', required: true },
  student: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: false },
  studentName: { type: String, required: true, trim: true },
  studentEmail: { type: String, required: true, lowercase: true, trim: true, index: true },
  attempt: { type: mongoose.Schema.Types.ObjectId, ref: 'AssessmentAttempt', required: false },
  status: { type: String, enum: ['Evaluating', 'Submitted', 'Evaluated', 'Evaluation Failed'], default: 'Submitted' },
  practicalSubmission: { type: practicalSubmissionSchema, default: undefined },
  result: {
    score: Number,
    totalPossible: Number,
    passed: Boolean,
    needsReview: Boolean,
    status: String,
    summary: String,
    strengths: [String],
    gaps: [String],
    confidentIn: [String],
    improvementAreas: [String],
    nextSteps: [String],
    improvements: [String],
      conceptualGaps: [String],
      suggestions: [String],
      confidence: { type: String, enum: ['low', 'medium', 'high'] },
      evidence: [evidenceSchema],
      questionWiseFeedback: [mongoose.Schema.Types.Mixed],
      evaluationStatus: { type: String, enum: ['pending', 'evaluating', 'complete', 'failed'] },
      evaluationRequestId: String,
    mentorFeedback: String,
    practicalReview: [mongoose.Schema.Types.Mixed],
    correctCount: Number,
    wrongCount: Number,
    correctQuestions: [String],
    wrongQuestions: [String],
    questionReview: [reviewItemSchema],
    questionResults: [questionResultSchema]
  }
}, { timestamps: true });

submissionSchema.index({ assessment: 1, studentEmail: 1 });

export default mongoose.models.Submission || mongoose.model('Submission', submissionSchema);
