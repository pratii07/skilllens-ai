import { z } from 'zod';

const evidenceSchema = z.object({
  questionIndex: z.number().int().nonnegative(),
  submissionQuote: z.string().min(1),
  claim: z.string().min(1)
}).strict();

const questionFeedbackSchema = z.object({
  questionIndex: z.number().int().nonnegative(),
  score: z.number().nonnegative(),
  maxScore: z.number().min(0.000001),
  feedback: z.string().min(1),
  status: z.enum(['correct', 'partial', 'incorrect', 'not_answered', 'insufficient_evidence'])
}).strict().superRefine((feedback, context) => {
  if (feedback.score > feedback.maxScore) {
    context.addIssue({ code: 'custom', message: 'Question score cannot exceed maxScore', path: ['score'] });
  }
});

export const assessmentEvaluationSchema = z.object({
  score: z.number().nonnegative(),
  maxScore: z.number().min(0.000001),
  strengths: z.array(z.string()),
  weaknesses: z.array(z.string()),
  conceptualGaps: z.array(z.string()),
  suggestions: z.array(z.string()),
  questionWiseFeedback: z.array(questionFeedbackSchema),
  confidence: z.enum(['low', 'medium', 'high']),
  evidence: z.array(evidenceSchema)
}).strict().superRefine((evaluation, context) => {
  if (evaluation.score > evaluation.maxScore) {
    context.addIssue({ code: 'custom', message: 'Score cannot exceed maxScore', path: ['score'] });
  }
});

export function validateAssessmentEvaluation(value, { questionCount, maxScore } = {}) {
  const evaluation = assessmentEvaluationSchema.parse(value);
  if (maxScore !== undefined && evaluation.maxScore !== maxScore) {
    throw new Error('Evaluation maxScore does not match the assessment');
  }
  if (questionCount !== undefined) {
    for (const item of evaluation.questionWiseFeedback) {
      if (item.questionIndex >= questionCount) throw new Error('Evaluation references an unknown question');
    }
    for (const item of evaluation.evidence) {
      if (item.questionIndex >= questionCount) throw new Error('Evaluation evidence references an unknown question');
    }
  }
  return evaluation;
}