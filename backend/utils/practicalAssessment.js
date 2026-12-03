export const PRACTICAL_TECHNOLOGIES = ['HTML', 'CSS', 'JavaScript', 'React', 'Node.js', 'Express', 'MongoDB'];
export const PRACTICAL_DIFFICULTIES = ['Beginner', 'Intermediate', 'Advanced'];

const asLines = value => (Array.isArray(value) ? value : String(value || '').split(/\r?\n/))
  .map(item => String(item || '').trim()).filter(Boolean);

export function validatePracticalAssessment(input = {}) {
  const errors = [];
  if (!String(input.title || '').trim()) errors.push('Assessment title is required.');
  if (!PRACTICAL_TECHNOLOGIES.includes(input.technology)) errors.push('Choose a supported technology.');
  if (!PRACTICAL_DIFFICULTIES.includes(input.difficulty)) errors.push('Choose a valid difficulty level.');
  const duration = Number(input.duration);
  const deadline = input.deadline ? new Date(input.deadline) : null;
  if (!(duration > 0) && !(deadline && Number.isFinite(deadline.getTime()))) errors.push('Set a duration or a valid deadline.');
  if (!Array.isArray(input.tasks) || input.tasks.length === 0) errors.push('Add at least one practical task.');
  (Array.isArray(input.tasks) ? input.tasks : []).forEach((task, index) => {
    const label = `Task ${index + 1}`;
    if (!String(task.title || '').trim()) errors.push(`${label}: title is required.`);
    if (!String(task.problemStatement || '').trim()) errors.push(`${label}: problem statement is required.`);
    const taskMarks = Number(task.marks);
    if (!Number.isFinite(taskMarks) || taskMarks <= 0) errors.push(`${label}: marks must be greater than zero.`);
    if (!Array.isArray(task.criteria) || task.criteria.length === 0) errors.push(`${label}: add at least one scored evaluation criterion.`);
    const criteriaMarks = (Array.isArray(task.criteria) ? task.criteria : []).reduce((sum, criterion) => sum + (Number(criterion.marks) || 0), 0);
    if (Array.isArray(task.criteria) && task.criteria.length && criteriaMarks !== taskMarks) errors.push(`${label}: criterion marks must add up to the task marks.`);
    (Array.isArray(task.criteria) ? task.criteria : []).forEach((criterion, criterionIndex) => {
      if (!String(criterion.name || '').trim()) errors.push(`${label}: criterion ${criterionIndex + 1} needs a name.`);
      if (!Number.isFinite(Number(criterion.marks)) || Number(criterion.marks) < 0) errors.push(`${label}: criterion marks cannot be negative.`);
    });
    if (task.testCases != null && !Array.isArray(task.testCases)) errors.push(`${label}: test cases must be a list.`);
    if (task.referenceUrl) {
      try { if (!['http:', 'https:'].includes(new URL(task.referenceUrl).protocol)) errors.push(`${label}: reference link must use HTTP or HTTPS.`); }
      catch { errors.push(`${label}: reference link must be a valid URL.`); }
    }
  });
  return errors;
}

export function normalizePracticalAssessment(input = {}) {
  const errors = validatePracticalAssessment(input);
  if (errors.length) return { errors };
  const tasks = input.tasks.map(task => ({
    title: String(task.title).trim(),
    problemStatement: String(task.problemStatement).trim(),
    detailedRequirements: asLines(task.detailedRequirements),
    expectedFunctionality: asLines(task.expectedFunctionality),
    evaluationCriteria: String(task.evaluationCriteria || '').trim(),
    marks: Number(task.marks),
    requiredFiles: asLines(task.requiredFiles),
    referenceUrl: String(task.referenceUrl || '').trim(),
    criteria: task.criteria.map(criterion => ({
      name: String(criterion.name || '').trim(),
      description: String(criterion.description || '').trim(),
      category: String(criterion.category || 'Functional correctness').trim(),
      marks: Number(criterion.marks) || 0
    })),
    testCases: (task.testCases || []).map(testCase => ({
      description: String(testCase.description || '').trim(),
      expectedBehavior: String(testCase.expectedBehavior || '').trim(),
      visibility: testCase.visibility === 'hidden' ? 'hidden' : 'visible'
    })).filter(testCase => testCase.description || testCase.expectedBehavior)
  }));
  const totalMarks = tasks.reduce((sum, task) => sum + task.marks, 0);
  return {
    errors: [],
    assessment: {
      ...input,
      assessmentType: 'practical',
      subject: input.technology,
      phase: 'Practical',
      topic: String(input.title).trim(),
      description: String(input.description || '').trim(),
      instructions: String(input.instructions || '').trim(),
      duration: Number(input.duration) > 0 ? Number(input.duration) : 1,
      deadline: input.deadline ? new Date(input.deadline) : undefined,
      totalMarks,
      passingMarks: Math.min(Math.max(0, Number(input.passingMarks) || 0), totalMarks),
      questions: [],
      tasks
    }
  };
}

export function toStudentPracticalTasks(tasks = []) {
  return tasks.map(task => {
    const source = typeof task?.toObject === 'function' ? task.toObject() : task;
    return {
      ...source,
      testCases: (source.testCases || []).filter(testCase => testCase.visibility !== 'hidden')
    };
  });
}
