import React, { useMemo, useState } from 'react';
import { CheckCircle2, Plus, Trash2, X } from 'lucide-react';

const technologies = ['HTML', 'CSS', 'JavaScript', 'React', 'Node.js', 'Express', 'MongoDB'];
const categories = ['Functional correctness', 'Code quality', 'Project structure', 'Technology-specific implementation'];
const newCriterion = (name, category, marks) => ({ name, category, description: '', marks });
const newTask = () => ({
  title: '', problemStatement: '', detailedRequirements: '', expectedFunctionality: '', evaluationCriteria: '', marks: 10,
  requiredFiles: '', referenceUrl: '',
  criteria: [newCriterion('Functional correctness', categories[0], 5), newCriterion('Code quality', categories[1], 2), newCriterion('Project structure', categories[2], 1), newCriterion('Technology-specific implementation', categories[3], 2)],
  testCases: []
});
const newAssessment = () => ({ assessmentType: 'practical', title: '', description: '', technology: 'React', difficulty: 'Beginner', duration: 60, deadline: '', instructions: '', passingMarks: 0, tasks: [newTask()], status: 'draft', isActive: false, questions: [] });
const asText = value => Array.isArray(value) ? value.join('\n') : value || '';
const toDateTimeLocal = value => {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const offset = date.getTimezoneOffset() * 60000;
  return new Date(date.getTime() - offset).toISOString().slice(0, 16);
};

export default function PracticalAssessmentModal({ assessment = {}, onClose, onSave, saving = false }) {
  const [form, setForm] = useState(() => ({
    ...newAssessment(), ...assessment, assessmentType: 'practical',
    duration: assessment.duration || 60,
    deadline: toDateTimeLocal(assessment.deadline),
    tasks: assessment.tasks?.length ? assessment.tasks.map(task => ({ ...newTask(), ...task, detailedRequirements: asText(task.detailedRequirements), expectedFunctionality: asText(task.expectedFunctionality), requiredFiles: asText(task.requiredFiles), criteria: task.criteria?.length ? task.criteria : newTask().criteria })) : [newTask()]
  }));
  const [error, setError] = useState('');
  const totalMarks = useMemo(() => form.tasks.reduce((total, task) => total + (Number(task.marks) || 0), 0), [form.tasks]);
  const update = (key, value) => setForm(current => ({ ...current, [key]: value }));
  const updateTask = (index, key, value) => setForm(current => ({ ...current, tasks: current.tasks.map((task, i) => i === index ? { ...task, [key]: value } : task) }));
  const updateCriterion = (taskIndex, criterionIndex, key, value) => setForm(current => ({ ...current, tasks: current.tasks.map((task, i) => i === taskIndex ? { ...task, criteria: task.criteria.map((criterion, j) => j === criterionIndex ? { ...criterion, [key]: value } : criterion) } : task) }));
  const updateTestCase = (taskIndex, caseIndex, key, value) => setForm(current => ({ ...current, tasks: current.tasks.map((task, i) => i === taskIndex ? { ...task, testCases: task.testCases.map((testCase, j) => j === caseIndex ? { ...testCase, [key]: value } : testCase) } : task) }));
  const save = status => {
    const issues = [];
    if (!form.title.trim()) issues.push('Enter an assessment title.');
    if (!form.duration && !form.deadline) issues.push('Set a duration or a deadline.');
    if (!form.tasks.length) issues.push('Add at least one task.');
    form.tasks.forEach((task, index) => {
      const taskMarks = Number(task.marks) || 0;
      const criteriaMarks = task.criteria.reduce((sum, criterion) => sum + (Number(criterion.marks) || 0), 0);
      if (!task.title.trim() || !task.problemStatement.trim()) issues.push(`Complete the title and problem statement for Task ${index + 1}.`);
      if (taskMarks <= 0) issues.push(`Task ${index + 1} must have marks greater than zero.`);
      if (!task.criteria.length || criteriaMarks !== taskMarks) issues.push(`Task ${index + 1}: rubric criterion marks must add up to ${taskMarks}.`);
      if (task.criteria.some(criterion => !criterion.name.trim())) issues.push(`Give every rubric criterion in Task ${index + 1} a name.`);
      if (task.referenceUrl) { try { if (!['http:', 'https:'].includes(new URL(task.referenceUrl).protocol)) issues.push(`Task ${index + 1}: reference links must use HTTP or HTTPS.`); } catch { issues.push(`Task ${index + 1}: enter a valid reference URL.`); } }
    });
    if (issues.length) { setError(issues[0]); return; }
    setError('');
    const tasks = form.tasks.map(task => ({ ...task,
      detailedRequirements: task.detailedRequirements.split(/\r?\n/).map(line => line.trim()).filter(Boolean),
      expectedFunctionality: task.expectedFunctionality.split(/\r?\n/).map(line => line.trim()).filter(Boolean),
      requiredFiles: task.requiredFiles.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
    }));
    onSave({ ...form, assessmentType: 'practical', tasks, totalMarks, passingMarks: Math.min(Number(form.passingMarks) || 0, totalMarks), subject: form.technology, topic: form.title.trim(), phase: 'Practical', questions: [], id: form.id || form._id || Date.now().toString(), status });
  };

  return <div className="modal-backdrop open"><div className="assessment-modal practical-assessment-modal">
    <div className="modal-header"><div><span className="eyebrow">PRACTICAL ASSESSMENT</span><h2>{form.id && assessment.title ? 'Edit practical assessment' : 'Create practical assessment'}</h2></div><button className="close" onClick={onClose} aria-label="Close"><X size={18} /></button></div>
    <div className="modal-body">
      <div className="practical-editor-summary">
        <div><span>Tasks</span><strong>{form.tasks.length}</strong></div>
        <div><span>Total marks</span><strong>{totalMarks}</strong></div>
        <div><span>Submission</span><strong>ZIP project</strong></div>
      </div>
      <div className="practical-section-heading"><div><span className="eyebrow">BASIC DETAILS</span><p>Set the project context and availability for students.</p></div></div>
      <div className="form-grid">
        <label className="full">Assessment title<input value={form.title} onChange={event => update('title', event.target.value)} placeholder="e.g. Build a responsive course dashboard" /></label>
        <label>Technology<select value={form.technology} onChange={event => update('technology', event.target.value)}>{technologies.map(technology => <option key={technology}>{technology}</option>)}</select></label>
        <label>Difficulty<select value={form.difficulty} onChange={event => update('difficulty', event.target.value)}><option>Beginner</option><option>Intermediate</option><option>Advanced</option></select></label>
        <label>Duration (minutes)<input type="number" min="1" value={form.duration} onChange={event => update('duration', event.target.value)} /></label>
        <label>Deadline (optional)<input type="datetime-local" value={form.deadline} onChange={event => update('deadline', event.target.value)} /></label>
        <label>Total marks<input readOnly value={totalMarks} /></label>
        <label>Passing marks<input type="number" min="0" max={totalMarks} value={form.passingMarks} onChange={event => update('passingMarks', event.target.value)} /></label>
        <label className="full">Description<textarea rows="2" value={form.description || ''} onChange={event => update('description', event.target.value)} placeholder="Describe the project assessment" /></label>
        <label className="full">Student instructions<textarea rows="3" value={form.instructions || ''} onChange={event => update('instructions', event.target.value)} placeholder="Add project setup notes, deliverables, and any submission guidance for students." /></label>
      </div>
      <div className="practical-task-heading"><div><span className="eyebrow">TASK CONFIGURATION</span><h3>{form.tasks.length} task{form.tasks.length === 1 ? '' : 's'}</h3></div><button className="secondary" type="button" onClick={() => update('tasks', [...form.tasks, newTask()])}><Plus size={15} />Add task</button></div>
      {form.tasks.map((task, taskIndex) => <section className="practical-task-editor" key={taskIndex}>
        <div className="practical-task-title"><b>Task {taskIndex + 1}</b><button className="remove-q" type="button" aria-label={`Remove task ${taskIndex + 1}`} disabled={form.tasks.length === 1} onClick={() => update('tasks', form.tasks.filter((_, i) => i !== taskIndex))}><Trash2 size={16} /></button></div>
        <div className="form-grid">
          <label className="full">Task title<input value={task.title} onChange={event => updateTask(taskIndex, 'title', event.target.value)} placeholder="e.g. Create a responsive navigation bar" /></label>
          <label className="full">Problem statement<textarea rows="3" value={task.problemStatement} onChange={event => updateTask(taskIndex, 'problemStatement', event.target.value)} placeholder="Explain the project problem the student should solve" /></label>
          <label className="full">Detailed requirements<textarea rows="4" value={asText(task.detailedRequirements)} onChange={event => updateTask(taskIndex, 'detailedRequirements', event.target.value)} placeholder="One requirement per line" /></label>
          <label className="full">Expected functionality<textarea rows="3" value={asText(task.expectedFunctionality)} onChange={event => updateTask(taskIndex, 'expectedFunctionality', event.target.value)} placeholder="Describe what the completed project should do" /></label>
          <label className="full">Evaluation criteria<textarea rows="2" value={task.evaluationCriteria} onChange={event => updateTask(taskIndex, 'evaluationCriteria', event.target.value)} placeholder="Additional rubric notes" /></label>
          <label>Task marks<input type="number" min="1" value={task.marks} onChange={event => updateTask(taskIndex, 'marks', event.target.value)} /></label>
          <label className="full">Required files or components<textarea rows="2" value={asText(task.requiredFiles)} onChange={event => updateTask(taskIndex, 'requiredFiles', event.target.value)} placeholder="One file/component per line, e.g. src/App.jsx" /></label>
          <label className="full">Reference image or design URL (optional)<input type="url" value={task.referenceUrl || ''} onChange={event => updateTask(taskIndex, 'referenceUrl', event.target.value)} placeholder="https://..." /></label>
        </div>
        <div className="practical-subsection-heading"><b>Scored rubric</b><button type="button" className="text-button" onClick={() => updateTask(taskIndex, 'criteria', [...task.criteria, newCriterion('', categories[0], 0)])}><Plus size={14} />Add criterion</button></div>
        {task.criteria.map((criterion, criterionIndex) => <div className="practical-criterion-row" key={criterionIndex}>
          <input aria-label="Criterion name" value={criterion.name} onChange={event => updateCriterion(taskIndex, criterionIndex, 'name', event.target.value)} placeholder="Criterion" />
          <select aria-label="Criterion category" value={criterion.category} onChange={event => updateCriterion(taskIndex, criterionIndex, 'category', event.target.value)}>{categories.map(category => <option key={category}>{category}</option>)}</select>
          <input aria-label="Criterion marks" type="number" min="0" value={criterion.marks} onChange={event => updateCriterion(taskIndex, criterionIndex, 'marks', event.target.value)} />
          <input aria-label="Criterion evidence" value={criterion.description} onChange={event => updateCriterion(taskIndex, criterionIndex, 'description', event.target.value)} placeholder="What evidence earns these marks?" />
          <button className="remove-q" type="button" aria-label="Remove criterion" onClick={() => updateTask(taskIndex, 'criteria', task.criteria.filter((_, i) => i !== criterionIndex))}><Trash2 size={14} /></button>
        </div>)}
        <small className={task.criteria.reduce((sum, criterion) => sum + (Number(criterion.marks) || 0), 0) === Number(task.marks) ? 'practical-mark-match' : 'practical-mark-warning'}>Rubric: {task.criteria.reduce((sum, criterion) => sum + (Number(criterion.marks) || 0), 0)} / {Number(task.marks) || 0} marks</small>
        <div className="practical-subsection-heading"><b>Test cases</b><button type="button" className="text-button" onClick={() => updateTask(taskIndex, 'testCases', [...task.testCases, { description: '', expectedBehavior: '', visibility: 'visible' }])}><Plus size={14} />Add test case</button></div>
        {task.testCases.map((testCase, caseIndex) => <div className="practical-test-case-row" key={caseIndex}><input value={testCase.description} onChange={event => updateTestCase(taskIndex, caseIndex, 'description', event.target.value)} placeholder="Test case" /><input value={testCase.expectedBehavior} onChange={event => updateTestCase(taskIndex, caseIndex, 'expectedBehavior', event.target.value)} placeholder="Expected behavior" /><select value={testCase.visibility} onChange={event => updateTestCase(taskIndex, caseIndex, 'visibility', event.target.value)}><option value="visible">Visible</option><option value="hidden">Hidden</option></select><button className="remove-q" type="button" aria-label="Remove test case" onClick={() => updateTask(taskIndex, 'testCases', task.testCases.filter((_, i) => i !== caseIndex))}><Trash2 size={14} /></button></div>)}
      </section>)}
      {error && <p className="practical-form-error" role="alert">{error}</p>}
    </div>
    <div className="modal-footer"><button className="secondary" disabled={saving} onClick={onClose}>Cancel</button><button className="secondary" disabled={saving} onClick={() => save('draft')}>{saving ? 'Saving…' : 'Save as Draft'}</button><button className="primary" disabled={saving} onClick={() => save('published')}><CheckCircle2 size={16} />{saving ? 'Saving…' : 'Publish Assessment'}</button></div>
  </div></div>;
}
