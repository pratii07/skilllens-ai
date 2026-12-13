import { createAssessmentEvaluationAgent } from './assessmentEvaluationAgent.js';

const isWrittenQuestion = question => String(question.answerType || '').toLowerCase() === 'paragraph'
  || ['paragraph', 'short answer', 'long answer', 'coding / problem solving'].includes(String(question.type || '').toLowerCase());
const hasResponse = answer => typeof answer === 'string' ? Boolean(answer.trim())
  : Array.isArray(answer) ? answer.length > 0
    : answer && typeof answer === 'object' ? Object.keys(answer).length > 0
      : answer !== undefined && answer !== null && answer !== '';

export async function evaluateWrittenSubmission({
  assessment,
  answers,
  attemptId,
  evaluationService,
  usageContext = {},
  parentRequestId = '',
  saveEvaluationResult = async () => {},
  onTaskState
}) {
  const answeredIndexes = new Set((answers || []).filter(item => hasResponse(item.answer)).map(item => Number(item.questionIndex)));
  const selectedQuestions = (assessment.questions || []).flatMap((question, originalIndex) => isWrittenQuestion(question) && answeredIndexes.has(originalIndex)
    ? [{ ...question, originalIndex }]
    : []);
  if (!selectedQuestions.length) return { evaluation: null, usage: null, taskState: { status: 'completed', completedTools: [] } };

  const id = String(assessment._id || assessment.id);
  const selectedMarks = selectedQuestions.reduce((sum, question) => sum + (Number(question.marks) || 0), 0);
  const scopedAssessment = {
    id,
    title: assessment.title,
    subject: assessment.subject,
    topic: assessment.topic,
    totalMarks: selectedMarks,
    questions: selectedQuestions.map(({ originalIndex, ...question }) => question)
  };
  const localToOriginal = new Map(selectedQuestions.map((question, index) => [index, question.originalIndex]));
  const originalToLocal = new Map([...localToOriginal].map(([local, original]) => [original, local]));
  const scopedSubmission = {
    assessmentId: id,
    answers: (answers || []).flatMap(item => {
      const localIndex = originalToLocal.get(Number(item.questionIndex));
      return localIndex === undefined ? [] : [{ questionIndex: localIndex, answer: item.answer }];
    })
  };
  const remapEvaluation = evaluation => ({
    ...evaluation,
    questionWiseFeedback: evaluation.questionWiseFeedback.map(item => ({ ...item, questionIndex: localToOriginal.get(item.questionIndex) })),
    evidence: evaluation.evidence.map(item => ({ ...item, questionIndex: localToOriginal.get(item.questionIndex) }))
  });

  const agent = createAssessmentEvaluationAgent({
    fetchAssessment: async () => scopedAssessment,
    fetchStudentSubmission: async () => scopedSubmission,
    fetchEvaluationCriteria: async () => scopedAssessment.questions.map((question, questionIndex) => ({
      questionIndex,
      maxScore: Number(question.marks) || 0,
      expectedAnswer: question.expectedAnswer || '',
      evaluationGuidelines: question.evaluationGuidelines || ''
    })),
    evaluateAnswer: async ({ assessment: context, criteria, submission, correctionIssues }) => evaluationService.evaluate({
      assessment: context,
      criteria,
      submission,
      correctionIssues,
      usageContext,
      parentRequestId
    }),
    saveEvaluationResult: async result => {
      await saveEvaluationResult({ evaluation: remapEvaluation(result), attemptId, assessment });
      return { saved: true };
    },
    onTaskState
  });

  const response = await agent.run({ requestId: parentRequestId });
  return { ...response, evaluation: remapEvaluation(response.result) };
}