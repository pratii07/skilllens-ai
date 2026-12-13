import { z } from 'zod';

const multipleChoiceTypes = ['Multiple Choice', 'Multiple Select'];

const generatedQuestionSchema = z.object({
  text: z.string().min(1),
  section: z.enum(['MCQ', 'Task / Practical', 'Theory', 'Practical']).optional(),
  answerType: z.enum(['Multiple Choice', 'Multiple Select', 'Paragraph', 'Choose File']).optional(),
  flowchartSvg: z.string().optional(),
  type: z.enum(['Multiple Choice', 'Multiple Select', 'Short Answer', 'Long Answer', 'Paragraph', 'File Upload', 'Coding / Problem Solving', 'Flowchart', 'HTML/CSS Upload']),
  marks: z.number().min(1),
  difficulty: z.enum(['Beginner', 'Intermediate', 'Advanced']),
  options: z.array(z.string()).optional(),
  correctAnswer: z.union([z.string(), z.array(z.string())]).optional(),
  expectedAnswer: z.string().optional(),
  evaluationGuidelines: z.string().optional()
}).strict().superRefine((question, context) => {
  if (!multipleChoiceTypes.includes(question.type)) return;

  const options = question.options || [];
  if (options.length < 2 || options.some(option => !option.trim())) {
    context.addIssue({ code: 'custom', message: 'MCQs require at least two non-empty options', path: ['options'] });
  }
  if (question.type === 'Multiple Choice') {
    if (typeof question.correctAnswer !== 'string' || !options.includes(question.correctAnswer)) {
      context.addIssue({ code: 'custom', message: 'Multiple Choice correctAnswer must exactly match one option', path: ['correctAnswer'] });
    }
  } else if (!Array.isArray(question.correctAnswer) || !question.correctAnswer.length || question.correctAnswer.some(answer => !options.includes(answer))) {
    context.addIssue({ code: 'custom', message: 'Multiple Select correctAnswer must contain one or more options', path: ['correctAnswer'] });
  }
});

export const assessmentQuestionsSchema = z.object({
  questions: z.array(generatedQuestionSchema).min(1)
}).strict();

export const regeneratedQuestionSchema = z.object({
  question: generatedQuestionSchema
}).strict();