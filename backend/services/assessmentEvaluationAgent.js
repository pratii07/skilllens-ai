import { tool } from '@langchain/core/tools';
import { z } from 'zod';
import { assessmentEvaluationSchema } from '../schemas/assessmentEvaluation.js';
import { verifyGroundedEvaluation } from './assessmentGuardrails.js';

const emptyInput = z.object({}).strict();
const invokeJsonTool = async (controlledTool, input = {}) => JSON.parse(await controlledTool.invoke(input));

export function createAssessmentEvaluationAgent({
  fetchAssessment,
  fetchStudentSubmission,
  fetchEvaluationCriteria,
  evaluateAnswer,
  saveEvaluationResult,
  onTaskState = () => {}
}) {
  const tools = {
    fetchAssessment: tool(async () => JSON.stringify(await fetchAssessment()), {
      name: 'fetch_assessment',
      description: 'Fetch the assessment already authorized for this evaluation task.',
      schema: emptyInput
    }),
    fetchStudentSubmission: tool(async () => JSON.stringify(await fetchStudentSubmission()), {
      name: 'fetch_student_submission',
      description: 'Fetch the student submission already authorized for this evaluation task.',
      schema: emptyInput
    }),
    fetchEvaluationCriteria: tool(async () => JSON.stringify(await fetchEvaluationCriteria()), {
      name: 'fetch_evaluation_criteria',
      description: 'Fetch only the scoring criteria for the authorized assessment.',
      schema: emptyInput
    }),
    evaluateAnswer: tool(async ({ assessment, criteria, submission, correctionIssues }) => JSON.stringify(await evaluateAnswer({ assessment, criteria, submission, correctionIssues })), {
      name: 'evaluate_answer',
      description: 'Evaluate supplied answers only against the supplied assessment and criteria.',
      schema: z.object({
        assessment: z.record(z.string(), z.unknown()),
        criteria: z.unknown(),
        submission: z.record(z.string(), z.unknown()),
        correctionIssues: z.array(z.string()).optional()
      }).strict()
    }),
    generateLearningRecommendations: tool(async ({ evaluation }) => JSON.stringify({ suggestions: evaluation.suggestions }), {
      name: 'generate_learning_recommendations',
      description: 'Return the validated, evidence-grounded learning recommendations from the evaluation.',
      schema: z.object({ evaluation: assessmentEvaluationSchema }).strict()
    }),
    saveEvaluationResult: tool(async ({ result }) => JSON.stringify(await saveEvaluationResult(result)), {
      name: 'save_evaluation_result',
      description: 'Save a schema-valid, evidence-verified result for the authorized submission.',
      schema: z.object({ result: assessmentEvaluationSchema }).strict()
    })
  };

  return {
    async run({ requestId = '' } = {}) {
      const state = { requestId, status: 'running', completedTools: [], error: null };
      onTaskState({ ...state });
      try {
        const assessment = await invokeJsonTool(tools.fetchAssessment);
        state.completedTools.push('fetchAssessment');
        const submission = await invokeJsonTool(tools.fetchStudentSubmission);
        state.completedTools.push('fetchStudentSubmission');
        const criteria = await invokeJsonTool(tools.fetchEvaluationCriteria);
        state.completedTools.push('fetchEvaluationCriteria');
        if (String(submission.assessmentId) !== String(assessment.id)) throw new Error('Submission does not belong to the authorized assessment');

        let response = await invokeJsonTool(tools.evaluateAnswer, { assessment, criteria, submission });
        let verification = verifyGroundedEvaluation(response.evaluation, { assessment, submission });
        if (!verification.valid) {
          response = await invokeJsonTool(tools.evaluateAnswer, {
            assessment,
            criteria,
            submission,
            correctionIssues: verification.issues
          });
          verification = verifyGroundedEvaluation(response.evaluation, { assessment, submission });
        }
        if (!verification.valid) throw new Error(`Grounding verification failed: ${verification.issues.join('; ')}`);
        state.completedTools.push('evaluateAnswer');

        const recommendations = await invokeJsonTool(tools.generateLearningRecommendations, { evaluation: verification.evaluation });
        state.completedTools.push('generateLearningRecommendations');
        const result = { ...verification.evaluation, suggestions: recommendations.suggestions };
        await invokeJsonTool(tools.saveEvaluationResult, { result });
        state.completedTools.push('saveEvaluationResult');
        state.status = 'completed';
        onTaskState({ ...state });
        return { result, usage: response.usage || null, taskState: { ...state } };
      } catch (error) {
        state.status = 'failed';
        state.error = error.message || 'Evaluation failed';
        onTaskState({ ...state });
        error.taskState = { ...state };
        throw error;
      }
    }
  };
}