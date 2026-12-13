import { validateAssessmentEvaluation } from '../schemas/assessmentEvaluation.js';

const isPresentAnswer = answer => {
  if (typeof answer === 'string') return Boolean(answer.trim());
  if (Array.isArray(answer)) return answer.length > 0;
  if (answer && typeof answer === 'object') return Object.keys(answer).length > 0;
  return answer !== undefined && answer !== null && answer !== '';
};

export function validateSubmissionInput(answers, questionCount) {
  if (!Array.isArray(answers) || answers.length === 0) throw new Error('At least one answer is required');
  if (!Number.isInteger(questionCount) || questionCount < 1) throw new Error('Assessment has no valid questions');

  const seen = new Set();
  let hasResponse = false;
  const normalized = answers.map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('Each answer must include a question index and answer');
    const questionIndex = Number(item.questionIndex);
    if (!Number.isInteger(questionIndex) || questionIndex < 0 || questionIndex >= questionCount) throw new Error('Answer references an unknown question');
    if (seen.has(questionIndex)) throw new Error('Only one answer per question is allowed');
    if (!Object.hasOwn(item, 'answer')) throw new Error('Each answer must include an answer value');
    if (typeof item.answer === 'string' && item.answer.length > 20000) throw new Error('Answer text exceeds the allowed length');
    seen.add(questionIndex);
    hasResponse ||= isPresentAnswer(item.answer);
    return { questionIndex, answer: item.answer };
  });

  if (!hasResponse) throw new Error('Submit at least one non-empty answer');
  return normalized;
}

export function verifyGroundedEvaluation(value, { assessment, submission }) {
  const questions = assessment.questions || [];
  const evaluation = validateAssessmentEvaluation(value, {
    questionCount: questions.length,
    maxScore: Number(assessment.totalMarks)
  });
  const issues = [];
  const feedbackByIndex = new Map(evaluation.questionWiseFeedback.map(item => [item.questionIndex, item]));
  const answerByIndex = new Map((submission.answers || []).map(item => [Number(item.questionIndex), item.answer]));
  const evidenceByIndex = new Map();

  if (feedbackByIndex.size !== questions.length) issues.push('Provide question-wise feedback for every assessment question');
  for (let questionIndex = 0; questionIndex < questions.length; questionIndex += 1) {
    const feedback = feedbackByIndex.get(questionIndex);
    if (!feedback) continue;
    const expectedMax = Number(questions[questionIndex].marks) || 0;
    if (feedback.maxScore !== expectedMax) issues.push(`Question ${questionIndex + 1} has an incorrect maxScore`);
    const answer = answerByIndex.get(questionIndex);
    if (feedback.status === 'insufficient_evidence' && !/insufficient evidence/i.test(feedback.feedback)) {
      issues.push(`Question ${questionIndex + 1} must state Insufficient evidence`);
    }
    if (['incorrect', 'partial'].includes(feedback.status) && isPresentAnswer(answer) && !evaluation.evidence.some(item => item.questionIndex === questionIndex)) {
      issues.push(`Question ${questionIndex + 1} needs evidence for its weakness`);
    }
  }

  for (const evidence of evaluation.evidence) {
    const answer = answerByIndex.get(evidence.questionIndex);
    if (typeof answer !== 'string' || !answer.includes(evidence.submissionQuote)) {
      issues.push(`Evidence for question ${evidence.questionIndex + 1} is not a verbatim submitted answer excerpt`);
      continue;
    }
    const claims = evidenceByIndex.get(evidence.questionIndex) || new Set();
    claims.add(evidence.claim);
    evidenceByIndex.set(evidence.questionIndex, claims);
  }

  for (const claim of [...evaluation.weaknesses, ...evaluation.conceptualGaps]) {
    if (![...evidenceByIndex.values()].some(claims => claims.has(claim))) issues.push(`Claim lacks matching answer evidence: ${claim}`);
  }

  const questionScore = evaluation.questionWiseFeedback.reduce((sum, item) => sum + item.score, 0);
  if (Math.abs(questionScore - evaluation.score) > 0.001) issues.push('Overall score does not equal the sum of question scores');
  if (issues.length) return { valid: false, issues, evaluation };
  return { valid: true, issues: [], evaluation };
}