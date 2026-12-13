import express from 'express';
import Assessment from '../models/Assessment.js';
import Submission from '../models/Submission.js';
import AssessmentAttempt from '../models/AssessmentAttempt.js';
import User from '../models/User.js';
import AIReport from '../models/AIReport.js';
import AIUsageLog from '../models/AIUsageLog.js';
import { normalizePracticalAssessment, toStudentPracticalTasks } from '../utils/practicalAssessment.js';
import { evaluatePracticalProject } from '../utils/practicalProjectEvaluation.js';
import { createAssessmentEvaluationService, getSafeLLMErrorMessage } from '../services/llmService.js';
import { evaluateWrittenSubmission } from '../services/assessmentEvaluationWorkflow.js';
import { validateSubmissionInput } from '../services/assessmentGuardrails.js';
import { assessmentQuestionsSchema, regeneratedQuestionSchema } from '../schemas/assessmentGeneration.js';
import { auth, demoAuth } from '../middleware/auth.js';
import multer from 'multer';
import fs from 'node:fs/promises';
import path from 'node:path';
import { extractPracticalProject, PRACTICAL_STAGING_ROOT, removePracticalWorkspace, PRACTICAL_UPLOAD_MAX_BYTES } from '../utils/practicalProjectArchive.js';
import crypto from 'crypto';
const router=express.Router();let demo=[];const demoAttempts=[];
const assessmentEvaluationService=createAssessmentEvaluationService();
const demoPracticalSubmissions=[];
const practicalWorkspaces=new Map();
const practicalUpload=multer({
  storage:multer.diskStorage({destination:PRACTICAL_STAGING_ROOT,filename:(_req,_file,callback)=>callback(null,`${crypto.randomUUID()}.zip`)}),
  limits:{fileSize:PRACTICAL_UPLOAD_MAX_BYTES,files:1,fields:10,parts:12},
  fileFilter:(_req,file,callback)=>{
    const extension=path.extname(file.originalname||'').toLowerCase();
    const acceptedMime=['','application/zip','application/x-zip-compressed','application/octet-stream','multipart/x-zip'];
    if(extension!=='.zip'||!acceptedMime.includes(String(file.mimetype||'').toLowerCase()))return callback(new Error('Upload one ZIP file (.zip) only.'));
    callback(null,true);
  }
}).single('projectZip');
const practicalUploadMiddleware=(req,res,next)=>practicalUpload(req,res,error=>{
  if(!error)return next();
  const status=error.code==='LIMIT_FILE_SIZE'?413:400;
  res.status(status).json({error:error.code==='LIMIT_FILE_SIZE'?'ZIP file must be 100 MB or smaller.':error.message||'Unable to receive the ZIP file.'});
});
const practicalSubmissionStatus=item=>({id:item.id||item._id,assessmentId:item.assessment?._id||item.assessmentId,assessmentTitle:item.assessment?.title||item.assessmentTitle,submittedAt:item.practicalSubmission?.submittedAt||item.submittedAt||item.createdAt,status:item.practicalSubmission?.status||'awaiting_evaluation',score:item.result?.score,totalMarks:item.result?.totalPossible||item.assessment?.totalMarks||item.totalMarks,result:item.result||null});
const cleanupPracticalWorkspaceRefs=setInterval(()=>{const now=Date.now();for(const [id,entry] of practicalWorkspaces)if(entry.expiresAt<=now)practicalWorkspaces.delete(id)},60*60*1000);
cleanupPracticalWorkspaceRefs.unref?.();
const connected=()=>process.env.MONGODB_URI&&Assessment.db.readyState===1;
export const validStudentId=req=>req.user?.role==='student'&&User.db.base.Types.ObjectId.isValid(String(req.user.id||''))?req.user.id:undefined;
const mentorOnly=async(req,res,next)=>{
  if(!['mentor','admin'].includes(req.user?.role))return res.status(403).json({error:'Mentor access required'});
  if(!connected()||User.db.base.Types.ObjectId.isValid(String(req.user.id||'')))return next();
  try{
    const account=await User.findOne({email:String(req.user.email||'').trim().toLowerCase()}).select('_id name email role accountStatus');
    if(!account||!['mentor','admin'].includes(account.role)||(account.accountStatus&&account.accountStatus!=='active'))return res.status(401).json({error:'Your mentor session is outdated. Sign out and sign in again using your database account.'});
    req.user={...req.user,id:String(account._id),name:account.name,email:account.email,role:account.role};
    return next();
  }catch(error){return res.status(503).json({error:'Unable to verify your mentor account with MongoDB.'})}
};
const publicAssessmentSummary=a=>({id:a.id||a._id,_id:a._id,assessmentType:a.assessmentType||'manual',title:a.title,subject:a.subject,phase:a.phase,topic:a.topic,technology:a.technology,difficulty:a.difficulty,description:a.description,instructions:a.instructions,duration:a.duration,deadline:a.deadline,totalMarks:a.totalMarks,status:a.status,isActive:a.isActive,uniqueToken:a.uniqueToken,startDate:a.startDate,endDate:a.endDate,maxAttempts:a.maxAttempts,oneAttemptPerEmail:a.oneAttemptPerEmail,tasks:toStudentPracticalTasks(a.tasks||[])});
const studentAssessment=a=>{const data=typeof a?.toObject==='function'?a.toObject():{...a};const {allowedEmails,...safe}=data;safe.questions=(safe.questions||[]).map(question=>{const {correctAnswer,expectedAnswer,evaluationGuidelines,referenceFlowchart,...studentQuestion}=question;return studentQuestion});safe.tasks=toStudentPracticalTasks(safe.tasks||[]);return safe};
const availabilityError=(assessment)=>{const now=new Date();if(assessment.status==='closed')return 'This assessment is closed. Please contact your mentor.';if(!assessment.isActive)return 'This assessment is currently unavailable. Please contact your mentor.';if(assessment.startDate&&now<new Date(assessment.startDate))return 'This assessment has not started yet.';if(assessment.endDate&&now>new Date(assessment.endDate))return 'This assessment has ended. Please contact your mentor.';if(assessment.linkExpiresAt&&now>new Date(assessment.linkExpiresAt))return 'This assessment link has expired. Please contact your mentor.';return null};
const normalizeAllowedEmails=(emails)=>[...new Set((Array.isArray(emails)?emails:typeof emails==='string'?emails.split(/[\n,;]/):[]).map(email=>String(email||'').trim().toLowerCase()).filter(email=>/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)))];
const sumQuestionMarks=(questions,fallback=0)=>Array.isArray(questions)?questions.reduce((sum,question)=>sum+(Number(question?.marks)||0),0):Number(fallback)||0;
const generateWithProvider = async ({prompt,schema,feature='assessment_generation',usageContext={},parentRequestId=''}) => {
  const generated=await assessmentEvaluationService.generateJson({prompt,schema,feature,usageContext,parentRequestId});
  return generated.value;
};
const evaluateWrittenAnswersWithAgent=async({assessment,answers,attempt,requestId})=>evaluateWrittenSubmission({
  assessment,
  answers,
  attemptId:attempt?._id||attempt?.id,
  evaluationService:assessmentEvaluationService,
  usageContext:{student:attempt?.studentId,mentor:assessment?.mentor,assessment:assessment?._id},
  parentRequestId:requestId,
  saveEvaluationResult:async({evaluation,attemptId:reportAttemptId,assessment:reportAssessment})=>{
    if(!connected()||!User.db.base.Types.ObjectId.isValid(String(reportAttemptId||'')))return;
    await AIReport.findOneAndUpdate({attemptId:reportAttemptId},{$set:{
      assessmentId:reportAssessment._id,
      attemptId:reportAttemptId,
      studentId:attempt?.studentId,
      strengths:evaluation.strengths,
      weaknesses:evaluation.weaknesses,
      academicGaps:evaluation.conceptualGaps,
      recommendations:evaluation.suggestions,
      questionWiseFeedback:evaluation.questionWiseFeedback,
      evidence:evaluation.evidence,
      confidence:evaluation.confidence,
      score:evaluation.score,
      maxScore:evaluation.maxScore
    }},{upsert:true,new:true,setDefaultsOnInsert:true});
  }
});
const evaluateAssessmentAnswers=async(assessment,answers,{attempt,requestId}={})=>{
  let aiEvaluation=null;
  let aiFailure=null;
  try{
    aiEvaluation=(await evaluateWrittenAnswersWithAgent({assessment,answers,attempt,requestId})).evaluation;
  }catch(error){
    aiFailure=error;
    console.error(JSON.stringify({event:'assessment_evaluation_failed',requestId,errorCode:error.code||error.name||'LLM_REQUEST_FAILED'}));
  }
  const grades=new Map((aiEvaluation?.questionWiseFeedback||[]).map(item=>[item.questionIndex,{earned:item.score,feedback:item.feedback,analysis:item.feedback,status:item.status}]));
  const answerForResult=answer=>{
    if(Array.isArray(answer)&&answer.every(item=>item&&typeof item==='object'&&'dataUrl'in item))return answer.map(({name,type,size})=>({name,type,size,uploaded:true}));
    if(answer&&typeof answer==='object'){
      if(answer.imageData||answer.dataUrl)return {kind:answer.kind||'upload',imageName:answer.imageName||answer.name||'',uploaded:true};
      return answer;
    }
    return answer;
  };
  let score=0;
  const questionResults=(assessment.questions||[]).map((question,index)=>{
    const answer=answers.find(item=>Number(item.questionIndex)===index)?.answer;
    const marks=Number(question.marks)||0;
    const answered=typeof answer==='string'?Boolean(answer.trim()):Array.isArray(answer)?answer.length>0:answer&&typeof answer==='object'?Boolean(answer.imageData||answer.dataUrl||answer.length||answer.nodes?.length):answer!==undefined&&answer!==null;
    let correct=null,status='needs_review',earned=null,feedback='AI grading did not return a score for this written answer. Mentor review is required.';
    if(!answered){status='not_answered';earned=0;feedback='No answer was submitted.';}
    else if(grades.has(index)){
      const grade=grades.get(index);earned=grade.status==='insufficient_evidence'?null:grade.earned;correct=grade.status==='insufficient_evidence'?null:earned>=marks;status=grade.status==='insufficient_evidence'?'needs_review':correct?'correct':'wrong';feedback=grade.status==='insufficient_evidence'?'Insufficient evidence. Mentor review is required.':grade.feedback;
    }else if(question.type==='Multiple Choice'){
      correct=String(answer).trim()===String(question.correctAnswer||'').trim();status=correct?'correct':'wrong';earned=correct?marks:0;feedback=correct?'Correct answer.':'The selected answer does not match the expected answer.';
    }else if(question.type==='Multiple Select'){
      correct=Array.isArray(answer)&&Array.isArray(question.correctAnswer)&&JSON.stringify([...answer].sort())===JSON.stringify([...question.correctAnswer].sort());status=correct?'correct':'wrong';earned=correct?marks:0;feedback=correct?'Correct selections.':'The selected answers do not match the expected set.';
    }
    if(earned!==null)score+=earned;
    const grade=grades.get(index);
    return {index,text:question.text,type:question.type,status,answer:answered?answerForResult(answer):'',correctAnswer:question.correctAnswer,expectedAnswer:question.expectedAnswer||'',earned,maxMarks:marks,correct,feedback,aiAnalysis:grade?.analysis||''};
  });
  const strengths=questionResults.filter(item=>item.status==='correct').map(item=>`Correct: ${item.text}`);
  const improvements=questionResults.filter(item=>item.status==='wrong'||item.status==='needs_review').map(item=>item.feedback?`${item.text}: ${item.feedback}`:`Review: ${item.text}`);
  const correctQuestions=questionResults.filter(item=>item.status==='correct').map(item=>item.text);
  const wrongQuestions=questionResults.filter(item=>item.status==='wrong').map(item=>item.text);
  const questionReview=questionResults.map(item=>({index:item.index,text:item.text,type:item.type,status:item.status,answer:item.answer,correctAnswer:item.correctAnswer,expectedAnswer:item.expectedAnswer,earned:item.earned,maxMarks:item.maxMarks,aiAnalysis:item.aiAnalysis,options:Array.isArray(assessment.questions[item.index]?.options)?assessment.questions[item.index].options:[],correct:item.correct,explanation:item.feedback||item.aiAnalysis||'Review this question with your mentor.'}));
  return {score,totalPossible:Number(assessment.totalMarks)||0,questionResults,questionReview,correctCount:correctQuestions.length,wrongCount:wrongQuestions.length,correctQuestions,wrongQuestions,strengths,improvements,needsReview:questionResults.some(item=>item.status==='needs_review'),aiEvaluation,aiFailure};
};
const shouldRefreshSubmission=(assessment,answers,result)=>{
  const questions=assessment?.questions||[];
  const results=result?.questionResults||result?.questionReview||[];
  if(results.length!==questions.length)return true;
  return questions.some((question,index)=>{
    const answer=answers?.find(item=>Number(item.questionIndex)===index)?.answer;
    const hasAnswer=typeof answer==='string'?Boolean(answer.trim()):Array.isArray(answer)?answer.length>0:Boolean(answer);
    const written=String(question.answerType||'').toLowerCase()==='paragraph'||['paragraph','short answer','long answer','coding / problem solving'].includes(String(question.type||'').toLowerCase());
    return written&&hasAnswer&&results[index]?.status==='needs_review'&&result?.evaluationStatus!=='failed';
  });
};
const studentFeedbackFromEvaluation=evaluated=>{
  const ai=evaluated.aiEvaluation;
  return {
    summary:ai?'AI evaluation completed. Review the question feedback and evidence below.':evaluated.aiFailure?'AI evaluation is unavailable. Written answers require mentor review.':'Objective questions were graded automatically.',
    strengths:ai?.strengths?.length?ai.strengths:evaluated.strengths,
    gaps:ai?.weaknesses?.length||ai?.conceptualGaps?.length?[...(ai.weaknesses||[]),...(ai.conceptualGaps||[])]:evaluated.improvements,
    nextSteps:ai?.suggestions||[]
  };
};
const refreshSubmissionGrade=async({assessment,attempt,submission})=>{
  if(!assessment||!attempt||!submission||!shouldRefreshSubmission(assessment,attempt.answers,submission.result))return;
  const requestId=crypto.randomUUID();
  const evaluated=await evaluateAssessmentAnswers(assessment,attempt.answers||[],{attempt,requestId});
  const feedback=studentFeedbackFromEvaluation(evaluated);
  const current=submission.result?.toObject?.()||submission.result||{};
  const next={...current,score:evaluated.score,totalPossible:evaluated.totalPossible,passed:!evaluated.needsReview&&evaluated.score>=Number(assessment.passingMarks||0),needsReview:evaluated.needsReview,status:evaluated.needsReview?'Submitted — mentor review pending':evaluated.score>=Number(assessment.passingMarks||0)?'Passed':'Needs practice',summary:feedback.summary,strengths:feedback.strengths,gaps:feedback.gaps,nextSteps:feedback.nextSteps,improvements:feedback.gaps,conceptualGaps:evaluated.aiEvaluation?.conceptualGaps||[],suggestions:evaluated.aiEvaluation?.suggestions||[],confidence:evaluated.aiEvaluation?.confidence,evidence:evaluated.aiEvaluation?.evidence||[],questionWiseFeedback:evaluated.aiEvaluation?.questionWiseFeedback||[],evaluationStatus:evaluated.aiFailure?'failed':'complete',evaluationRequestId:requestId,correctCount:evaluated.correctCount,wrongCount:evaluated.wrongCount,correctQuestions:evaluated.correctQuestions,wrongQuestions:evaluated.wrongQuestions,questionReview:evaluated.questionReview,questionResults:evaluated.questionResults};
  submission.result=next;
  submission.status=evaluated.aiFailure?'Evaluation Failed':'Submitted';
  await submission.save();
  attempt.score=evaluated.score;
  await attempt.save();
};
router.post('/ai/generate',demoAuth,mentorOnly,async(req,res)=>{
  try {
    const {title,description,subject,difficulty,count,type,duration,instructions,prompt:mentorPrompt}=req.body; const outputMcq=type==='Flowchart Output (MCQ)'; const effectiveType=outputMcq?'MCQ':type;
    if(!title?.trim())return res.status(400).json({error:'Assessment title or topic is required'});
    const n=Math.min(50,Math.max(1,Number(count)||5));
    const fallbackFlowchartSvg=(question,answer)=>`<svg xmlns="http://www.w3.org/2000/svg" width="700" height="420" viewBox="0 0 700 420"><rect width="700" height="420" fill="#ffffff"/><rect x="275" y="30" width="150" height="55" rx="28" fill="#eaf2ff" stroke="#2563eb"/><text x="350" y="64" text-anchor="middle" font-size="18" font-family="Arial">Start: Input given</text/><line x1="350" y1="85" x2="350" y2="125" stroke="#68758a" stroke-width="3"/><polygon points="350,125 455,180 350,235 245,180" fill="#fff8e8" stroke="#b7791f"/><text x="350" y="185" text-anchor="middle" font-size="16" font-family="Arial"><![CDATA[Evaluate ${String(question).slice(0,55)}]]></text/><line x1="350" y1="235" x2="350" y2="280" stroke="#68758a" stroke-width="3"/><rect x="250" y="280" width="200" height="60" fill="#f0fdf4" stroke="#16a34a"/><text x="350" y="316" text-anchor="middle" font-size="17" font-family="Arial">Output: ${String(answer).slice(0,45)}</text><rect x="275" y="360" width="150" height="50" rx="25" fill="#eaf2ff" stroke="#2563eb"/><text x="350" y="392" text-anchor="middle" font-size="18" font-family="Arial">End</text></svg>`;
    const prompt=`Generate a real, topic-specific assessment about "${title}" in the subject "${subject||'General'}". Mentor assessment prompt: "${mentorPrompt||description||instructions||'None'}". Mentor description: "${description||'None'}". Do not use placeholders such as Concept A, Option A, or generic example questions. Create exactly ${n} questions at ${difficulty||'Beginner'} difficulty. Preferred type: ${effectiveType||'Mixed'}. Duration: ${duration||30} minutes. Additional instructions: ${instructions||'None'}. Assign place conceptual questions in MCQ and flowcharts, coding, HTML/CSS uploads in Task / Practical; Coding and Flowchart and HTML/CSS Upload questions must be Task / Practical. For Flowchart Output (MCQ), create only Multiple Choice questions. Each one must include a flowchart in flowchartSvg and ask what output/result occurs for the shown input. Do not return plain text alone for these questions. For MCQ questions that use flowchart output prediction, provide valid inline SVG flowchart markup in flowchartSvg. The flowchart must show the input and process clearly, and options must ask for the exact expected output. The questions must directly test the stated topic and each MCQ option and correct answer must be accurate for the topic. Return only valid JSON: {"questions":[{"text":"question","section":"MCQ|Task / Practical","answerType":"Multiple Choice|Multiple Select|Paragraph|Choose File","flowchartSvg":"optional valid inline SVG only for MCQ output-prediction flowcharts","type":"Multiple Choice|Multiple Select|Short Answer|Long Answer|Coding / Problem Solving|Flowchart|HTML/CSS Upload","marks":5,"difficulty":"${difficulty||'Beginner'}","options":["A","B","C","D"],"correctAnswer":"A","expectedAnswer":"answer","evaluationGuidelines":"guidelines"}]}. For MCQ, set options and correctAnswer matching one exact option. For Multiple Select, set correctAnswer as an array of exact option strings. For descriptive or coding questions, use an empty options array and provide expectedAnswer and evaluationGuidelines. Do not include Markdown, comments, or explanatory text outside JSON.`;
    const generated=await generateWithProvider({prompt,schema:assessmentQuestionsSchema,feature:'assessment_generation',usageContext:{mentor:req.user?.id},parentRequestId:req.requestId});
    if(outputMcq&&generated?.questions?.some(question=>!question.flowchartSvg))return res.status(502).json({error:'AI provider did not return the required flowchart for every output question'});
    if(outputMcq&&generated?.questions)generated.questions=generated.questions.map((q,i)=>({...q,section:'MCQ',type:'Multiple Choice',flowchartSvg:q.flowchartSvg||fallbackFlowchartSvg(q.text||title,q.correctAnswer||`Option ${i+1}`)}));
    if(generated?.questions) return res.json(generated);
    return res.status(502).json({error:'AI provider returned no valid assessment questions'});
    const fallbackSvg=(label)=>`<svg xmlns="http://www.w3.org/2000/svg" width="700" height="420" viewBox="0 0 700 420"><rect width="700" height="420" fill="#ffffff"/><rect x="275" y="30" width="150" height="55" rx="28" fill="#eaf2ff" stroke="#2563eb"/><text x="350" y="64" text-anchor="middle" font-size="18" font-family="Arial">Start</text/><line x1="350" y1="85" x2="350" y2="125" stroke="#68758a" stroke-width="3"/><polygon points="350,125 455,180 350,235 245,180" fill="#fff8e8" stroke="#b7791f"/><text x="350" y="185" text-anchor="middle" font-size="16" font-family="Arial"><![CDATA[${label}]]></text/><line x1="350" y1="235" x2="350" y2="280" stroke="#68758a" stroke-width="3"/><rect x="250" y="280" width="200" height="60" fill="#f0fdf4" stroke="#16a34a"/><text x="350" y="316" text-anchor="middle" font-size="17" font-family="Arial">Expected output</text><rect x="275" y="360" width="150" height="50" rx="25" fill="#eaf2ff" stroke="#2563eb"/><text x="350" y="392" text-anchor="middle" font-size="18" font-family="Arial">End</text></svg>`;
    const questions=Array.from({length:n},(_,i)=>({text:`What is the correct output shown by the flowchart for ${title}?`,section:outputMcq?'MCQ':(type==='Flowchart'||type==='Coding / Problem Solving'||type==='HTML/CSS Upload'||type==='Task / Practical'||type==='Practical')?'Task / Practical':(i%3===2?'Practical':'Theory'),type:outputMcq?'Multiple Choice':type==='Flowchart'?'Flowchart':type==='MCQ'?'Multiple Choice':type==='Multiple Select'?'Multiple Select':'Short Answer',marks:5,difficulty:difficulty||'Beginner',flowchartSvg:outputMcq||type==='MCQ'||type==='Multiple Select'?fallbackFlowchartSvg(title.replace(/\n/g,' '),'The value produced after the flowchart processes the input'):undefined,options:outputMcq||type==='MCQ'||type==='Multiple Select'?['Option A','Option B','Option C','Option D']:[],correctAnswer:outputMcq||type==='MCQ'?'Option A':type==='Multiple Select'?['Option A','Option C']:'',expectedAnswer:'A correct explanation mentioning the relevant concept and a valid example.',evaluationGuidelines:'Check accuracy, completeness, and clarity.'}));
    res.json({questions,previewFallback:!process.env.GEMINI_API_KEY&&!process.env.OPENAI_API_KEY});
  }catch(e){res.status(502).json({error:getSafeLLMErrorMessage(e),requestId:req.requestId})}
});
router.post('/ai/regenerate',demoAuth,mentorOnly,async(req,res)=>{
  try {
    const {question,topic,subject,difficulty,type}=req.body;
    if(!question?.trim())return res.status(400).json({error:'Question is required'});
    const prompt=`Rewrite and improve this assessment question for ${difficulty||'Beginner'} level. Subject: ${subject||'General'}. Topic: ${topic||subject||'General'}. Preferred type: ${type||'Multiple Choice'}. Original: "${question}". Return only valid JSON: {"question":{"text":"rewritten question","flowchartSvg":"optional valid inline SVG for an MCQ output-prediction flowchart","type":"${type||'Multiple Choice'}","marks":5,"difficulty":"${difficulty||'Beginner'}","options":["A","B","C","D"],"correctAnswer":"A","expectedAnswer":"answer","evaluationGuidelines":"guidelines"}}`;
    const generated=await generateWithProvider({prompt,schema:regeneratedQuestionSchema,feature:'assessment_regeneration',usageContext:{mentor:req.user?.id},parentRequestId:req.requestId});
    if(generated?.question)return res.json(generated);
    return res.status(502).json({error:'AI provider returned no valid replacement question'});
    const fallbackFlowchartSvg=(qText,ansText)=>`<svg xmlns="http://www.w3.org/2000/svg" width="700" height="420" viewBox="0 0 700 420"><rect width="700" height="420" fill="#ffffff"/><rect x="275" y="30" width="150" height="55" rx="28" fill="#eaf2ff" stroke="#2563eb"/><text x="350" y="64" text-anchor="middle" font-size="18" font-family="Arial">Start: Input given</text><line x1="350" y1="85" x2="350" y2="125" stroke="#68758a" stroke-width="3"/><polygon points="350,125 455,180 350,235 245,180" fill="#fff8e8" stroke="#b7791f"/><text x="350" y="185" text-anchor="middle" font-size="16" font-family="Arial"><![CDATA[Evaluate ${String(qText).slice(0,55)}]]></text/><line x1="350" y1="235" x2="350" y2="280" stroke="#68758a" stroke-width="3"/><rect x="250" y="280" width="200" height="60" fill="#f0fdf4" stroke="#16a34a"/><text x="350" y="316" text-anchor="middle" font-size="17" font-family="Arial">Output: ${String(ansText).slice(0,45)}</text><rect x="275" y="360" width="150" height="50" rx="25" fill="#eaf2ff" stroke="#2563eb"/><text x="350" y="392" text-anchor="middle" font-size="18" font-family="Arial">End</text></svg>`;
    return res.json({question:{text:`${topic||subject||'Assessment'}: Reworked question — ${question}`,type:type||'Multiple Choice',marks:5,difficulty:difficulty||'Beginner',flowchartSvg:type==='Multiple Choice'||type==='Multiple Select'?fallbackFlowchartSvg(String(topic||subject||'Assessment').replace(/\n/g,' '),'Result depends on the flowchart input'):undefined,options:type==='Multiple Choice'||type==='Multiple Select'?['Option A','Option B','Option C','Option D']:[],correctAnswer:type==='Multiple Select'?['Option A']:type==='Multiple Choice'?'Option A':'',expectedAnswer:'A clear, accurate answer with relevant supporting details.',evaluationGuidelines:'Check conceptual accuracy, completeness, and clarity.'}});
  }catch(e){res.status(502).json({error:getSafeLLMErrorMessage(e),requestId:req.requestId})}
});
router.get('/',demoAuth,async(req,res)=>{try{if(req.query.status!=='published'||req.query.active!=='true')return res.status(403).json({error:'Only active published assessment summaries are public'});const studentEmail=String(req.user?.email||'').trim().toLowerCase();const allowedForStudent=a=>{const allowed=normalizeAllowedEmails(a.allowedEmails);return a.assessmentType!=='practical'||!allowed.length||(req.user?.role==='student'&&allowed.includes(studentEmail))};if(!connected())return res.json(demo.filter(x=>x.status==='published'&&x.isActive&&allowedForStudent(x)).map(publicAssessmentSummary));const assessments=await Assessment.find({status:'published',isActive:true}).select('assessmentType title subject phase topic technology difficulty description instructions duration deadline totalMarks status isActive uniqueToken startDate endDate maxAttempts oneAttemptPerEmail allowedEmails tasks').sort({createdAt:-1});return res.json(assessments.filter(allowedForStudent).map(publicAssessmentSummary))}catch(e){res.status(500).json({error:e.message})}});
router.get('/mentor/mine',demoAuth,mentorOnly,async(req,res)=>{try{if(!connected())return res.json(demo.filter(item=>String(item.mentor)===String(req.user.id)));res.json(await Assessment.find({mentor:req.user.id}).sort({createdAt:-1}))}catch(e){res.status(500).json({error:e.message})}});
router.get('/submissions/mentor',demoAuth,mentorOnly,async(req,res)=>{
  try{
    if(!connected()&&process.env.MONGODB_URI)return res.status(503).json({error:'MongoDB is unavailable. MCQ assessment results cannot be loaded right now.'});
    if(!connected())return res.json(demoAttempts.filter(a=>a.status==='Submitted').map((a,i)=>({...a,id:a.id||String(i),studentName:a.studentName,studentEmail:a.studentEmail,status:'Submitted'})));
    const assessments=await Assessment.find({mentor:req.user.id,assessmentType:{$ne:'practical'}}).select('_id');
    const submissions=await Submission.find({
      assessment:{$in:assessments.map(assessment=>assessment._id)},
      practicalSubmission:{$exists:false}
    }).populate('assessment','title totalMarks topic subject questions passingMarks').populate('attempt').sort({createdAt:-1});
    for(const item of submissions)await refreshSubmissionGrade({assessment:item.assessment,attempt:item.attempt,submission:item});
    res.json(submissions.map(item=>({
      id:item._id,
      assessmentId:item.assessment?._id,
      title:item.assessment?.title||item.title||'Assessment',
      studentName:item.studentName||item.attempt?.studentName||'',
      studentEmail:item.studentEmail||item.attempt?.studentEmail||'',
      subject:item.assessment?.subject||'',
      topic:item.assessment?.topic||'',
      submittedAt:item.createdAt,
      status:item.status,
      score:item.result?.score??item.score??0,
      totalPossible:item.result?.totalPossible??item.assessment?.totalMarks??0,
      needsReview:item.result?.needsReview??false,
      result:item.result||{},
      questionReview:item.result?.questionReview||[]
    })));
  }catch(e){res.status(500).json({error:e.message})}
});
router.get('/practical-submissions/mentor',demoAuth,mentorOnly,async(req,res)=>{try{if(!connected()&&process.env.MONGODB_URI)return res.status(503).json({error:'MongoDB is unavailable. Practical assessment results cannot be loaded right now.'});if(!connected()){const allowedIds=new Set(demo.filter(a=>a.assessmentType==='practical'&&String(a.mentor)===String(req.user.id)).map(a=>String(a.id||a._id)));return res.json(demoPracticalSubmissions.filter(s=>allowedIds.has(String(s.assessmentId))).map(s=>({id:s.id,assessmentId:s.assessmentId,title:s.assessmentTitle||'Practical assessment',studentName:s.studentName,studentEmail:s.studentEmail,submittedAt:s.submittedAt,status:s.practicalSubmission?.status||'awaiting_evaluation',score:s.result?.score,totalMarks:s.totalMarks,result:s.result||null})));}const assessments=await Assessment.find({mentor:req.user.id,assessmentType:'practical'}).select('_id title totalMarks');const submissions=await Submission.find({assessment:{$in:assessments.map(a=>a._id)},practicalSubmission:{$exists:true}}).populate('assessment','title totalMarks assessmentType').sort({createdAt:-1});res.json(submissions.map(s=>({id:s._id,assessmentId:s.assessment?._id,title:s.assessment?.title||'Practical assessment',studentName:s.studentName,studentEmail:s.studentEmail,submittedAt:s.practicalSubmission?.submittedAt||s.createdAt,status:s.practicalSubmission?.status||'awaiting_evaluation',score:s.result?.score,totalMarks:s.assessment?.totalMarks||0,result:s.result||null})));}catch(e){res.status(500).json({error:e.message})}});
router.get('/student/submissions',demoAuth,async(req,res)=>{
  try{
    if(!req.user?.email||req.user.role!=='student')return res.status(403).json({error:'Student login required'});
    const studentEmail=String(req.user.email).trim().toLowerCase();
    if(!connected()){
      const items=demoAttempts
        .filter(a=>(a.status==='Submitted'||a.status==='Evaluated')&&String(a.studentEmail||'').trim().toLowerCase()===studentEmail)
        .map((item,i)=>({
          id:item.id||String(i),
          assessmentId:item.assessmentId,
          title:item.title||'Assessment',
          subject:item.subject||'',
          topic:item.topic||'',
          submittedAt:item.endTime||item.startTime||new Date(),
          status:item.status,
          score:item.result?.score??item.score??0,
          totalPossible:item.result?.totalPossible??item.totalPossible??0,
          needsReview:item.result?.needsReview??false,
          result:item.result||{},
          questionReview:item.result?.questionReview||[]
        }));
      return res.json(items);
    }
    const query={
      $or:[
        {studentEmail},
        ...(req.user.id?[{student:req.user.id}]:[])
      ]
    };
    const submissions=await Submission.find({...query,practicalSubmission:{$exists:false}}).populate('assessment','title totalMarks topic subject questions passingMarks').populate('attempt').sort({createdAt:-1});
    for(const item of submissions)await refreshSubmissionGrade({assessment:item.assessment,attempt:item.attempt,submission:item});
    res.json(submissions.map(item=>({
      id:item._id,
      assessmentId:item.assessment?._id,
      title:item.assessment?.title||item.title||'Assessment',
      subject:item.assessment?.subject||'',
      topic:item.assessment?.topic||'',
      submittedAt:item.createdAt,
      status:item.status,
      score:item.result?.score??item.score??0,
      totalPossible:item.result?.totalPossible??item.assessment?.totalMarks??0,
      needsReview:item.result?.needsReview??false,
      result:item.result||{},
      questionReview:item.result?.questionReview||[]
    })));
  }catch(e){res.status(500).json({error:e.message})}
});
router.post('/submissions/:id/evaluate',demoAuth,mentorOnly,async(req,res)=>{
  const requestId=req.requestId||crypto.randomUUID();
  let claimedAttempt=null;
  try{
    if(!connected())return res.status(503).json({error:'MongoDB is unavailable. This submission cannot be retried right now.'});
    const submission=await Submission.findById(req.params.id).populate('assessment','mentor title subject topic totalMarks passingMarks duration questions');
    if(!submission||String(submission.assessment?.mentor||'')!==String(req.user.id))return res.status(404).json({error:'Submission not found or not owned by this mentor'});
    if(submission.status==='Evaluating')return res.status(202).json({status:'Evaluating',requestId});
    if(!submission.attempt)return res.status(409).json({error:'This submission has no assessment attempt to evaluate'});
    const attempt=await AssessmentAttempt.findOneAndUpdate({_id:submission.attempt,status:{$in:['Submitted','Evaluated']}},{$set:{status:'Evaluating'}},{new:true});
    if(!attempt){
      const current=await AssessmentAttempt.findById(submission.attempt);
      if(current?.status==='Evaluating')return res.status(202).json({status:'Evaluating',requestId});
      return res.status(409).json({error:'This submission is not available for evaluation'});
    }
    claimedAttempt=attempt;
    submission.status='Evaluating';
    submission.result={...(submission.result?.toObject?.()||submission.result||{}),evaluationStatus:'evaluating',evaluationRequestId:requestId};
    await submission.save();
    const evaluated=await evaluateAssessmentAnswers(submission.assessment,attempt.answers||[],{attempt,requestId});
    const result=buildAssessmentResult(submission.assessment,evaluated,requestId);
    attempt.score=result.score;
    attempt.status='Submitted';
    await attempt.save();
    submission.status=evaluated.aiFailure?'Evaluation Failed':'Submitted';
    submission.result=result;
    await submission.save();
    return res.json({id:submission._id,status:submission.status,result,requestId});
  }catch(error){
    if(claimedAttempt){
      await AssessmentAttempt.updateOne({_id:claimedAttempt._id,status:'Evaluating'},{$set:{status:'Submitted'}}).catch(()=>{});
      await Submission.updateOne({_id:req.params.id},{$set:{status:'Evaluation Failed','result.evaluationStatus':'failed'}}).catch(()=>{});
    }
    console.error(JSON.stringify({event:'assessment_evaluation_retry_failed',requestId,errorCode:error.code||error.name||'EVALUATION_RETRY_FAILED'}));
    return res.status(500).json({error:'Evaluation retry could not be completed.',requestId});
  }
});
router.patch('/submissions/:id/feedback',demoAuth,mentorOnly,async(req,res)=>{
  try{
    const feedbackText=String(req.body.feedback||'').trim();
    if(!connected()){
      const attempt=demoAttempts.find(x=>String(x.id)===String(req.params.id));
      if(!attempt)return res.status(404).json({error:'Submission not found'});
      attempt.result=attempt.result||{};
      attempt.result.mentorFeedback=feedbackText;
      return res.json({message:'Feedback updated',mentorFeedback:feedbackText});
    }
    const item=await Submission.findById(req.params.id).populate('assessment','mentor');
    if(!item||String(item.assessment?.mentor||'')!==String(req.user.id))return res.status(404).json({error:'Submission not found or not owned by this mentor'});
    item.result=item.result||{};
    item.result.mentorFeedback=feedbackText;
    await item.save();
    res.json({message:'Feedback updated',mentorFeedback:item.result.mentorFeedback});
  }catch(e){res.status(400).json({error:e.message})}
});
router.delete('/submissions/:id',demoAuth,mentorOnly,async(req,res)=>{
  try{
    if(!connected()){
      const idx=demoAttempts.findIndex(x=>String(x.id)===String(req.params.id));
      if(idx<0)return res.status(404).json({error:'Submission storage is unavailable'});
      demoAttempts.splice(idx,1);
      return res.json({message:'Submission and stored feedback removed'});
    }
    const item=await Submission.findById(req.params.id).populate('assessment','mentor');
    if(!item||String(item.assessment?.mentor||'')!==String(req.user.id))return res.status(404).json({error:'Submission not found or not owned by this mentor'});
    await Submission.findByIdAndDelete(req.params.id);
    if(item.attempt)await AssessmentAttempt.findByIdAndDelete(item.attempt);
    res.json({message:'Submission and stored feedback removed'});
  }catch(e){res.status(400).json({error:e.message})}
});
router.get('/public/:token',demoAuth,async(req,res)=>{try{const assessment=connected()?await Assessment.findOne({uniqueToken:req.params.token}):demo.find(x=>x.uniqueToken===req.params.token);if(!assessment)return res.status(404).json({error:'Assessment not found'});const allowed=normalizeAllowedEmails(assessment.allowedEmails);if(assessment.assessmentType==='practical'&&allowed.length&&req.user?.role==='student'&&!allowed.includes(String(req.user.email||'').trim().toLowerCase()))return res.status(403).json({error:'This practical assessment is restricted to assigned students.'});const error=availabilityError(assessment);const metadata=studentAssessment(assessment);metadata.questions=[];res.json({assessment:error?null:metadata,availabilityError:error})}catch(e){res.status(500).json({error:e.message})}});
router.get('/public/:token/practical-submission',demoAuth,async(req,res)=>{
  try{
    const studentEmail=String(req.query.email||(req.user?.role==='student'?req.user.email:'')||'').trim().toLowerCase();
    if(!studentEmail)return res.json({submission:null});
    const assessment=connected()?await Assessment.findOne({uniqueToken:req.params.token}):demo.find(item=>item.uniqueToken===req.params.token);
    if(!assessment)return res.status(404).json({error:'Assessment not found'});
    if(assessment.assessmentType!=='practical')return res.status(400).json({error:'This is not a practical assessment.'});
    const allowed=normalizeAllowedEmails(assessment.allowedEmails);
    if(allowed.length&&!allowed.includes(studentEmail))return res.status(403).json({error:'This practical assessment is restricted to assigned students.'});
    if(!connected()){
      const latest=demoPracticalSubmissions.filter(item=>String(item.assessmentId)===String(assessment.id||assessment._id)&&item.studentEmail===studentEmail).sort((a,b)=>new Date(b.submittedAt)-new Date(a.submittedAt))[0];
      return res.json({submission:latest?practicalSubmissionStatus(latest):null});
    }
    const latest=await Submission.findOne({assessment:assessment._id,studentEmail,practicalSubmission:{$exists:true}}).populate('assessment','title totalMarks').sort({createdAt:-1});
    return res.json({submission:latest?practicalSubmissionStatus(latest):null});
  }catch(error){res.status(500).json({error:error.message})}
});
router.post('/public/:token/practical-submission',demoAuth,practicalUploadMiddleware,async(req,res)=>{
  let extracted=null;
  try{
    if(!req.file)return res.status(400).json({error:'Choose a project ZIP file to upload.'});
    if(process.env.MONGODB_URI&&!connected())return res.status(503).json({error:'Database is unavailable. The project feedback could not be saved; please try again later.'});
    const studentEmail=String(req.body?.email||(req.user?.role==='student'?req.user.email:'')||'').trim().toLowerCase();
    if(!studentEmail||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(studentEmail))return res.status(400).json({error:'Enter a valid email address for the project submission.'});
    const studentName=String(req.body?.name||(req.user?.role==='student'?req.user.name:'')||studentEmail).trim();
    if(!studentName)return res.status(400).json({error:'Enter the student name for the project submission.'});
    const assessment=connected()?await Assessment.findOne({uniqueToken:req.params.token}):demo.find(item=>item.uniqueToken===req.params.token);
    if(!assessment)return res.status(404).json({error:'Assessment not found'});
    if(assessment.assessmentType!=='practical')return res.status(400).json({error:'This is not a practical assessment.'});
    if(assessment.status!=='published'||!assessment.isActive)return res.status(403).json({error:'This practical assessment is not accepting submissions.'});
    const unavailable=availabilityError(assessment);
    if(unavailable)return res.status(403).json({error:unavailable});
    const allowed=normalizeAllowedEmails(assessment.allowedEmails);
    if(allowed.length&&!allowed.includes(studentEmail))return res.status(403).json({error:'This practical assessment is restricted to assigned students.'});
    if(assessment.deadline&&Date.now()>new Date(assessment.deadline).getTime())return res.status(403).json({error:'The project submission deadline has passed.'});
    let previous=[];
    if(connected())previous=await Submission.find({assessment:assessment._id,studentEmail,practicalSubmission:{$exists:true}}).sort({createdAt:-1});
    else previous=demoPracticalSubmissions.filter(item=>String(item.assessmentId)===String(assessment.id||assessment._id)&&item.studentEmail===studentEmail);
    const maxAttempts=assessment.oneAttemptPerEmail?1:(Number(assessment.maxAttempts)||0);
    if(maxAttempts>0&&previous.length>=maxAttempts)return res.status(409).json({error:'You have used all allowed project submissions for this assessment.',submission:practicalSubmissionStatus(previous[0])});
    extracted=await extractPracticalProject(req.file.path);
    const result=await evaluatePracticalProject({workspacePath:extracted.workspacePath,projectRootRelative:extracted.projectRootRelative,assessment});
    const submittedAt=new Date();
    let submission;
    if(connected()){
      submission=await Submission.create({assessment:assessment._id,student:validStudentId(req),studentName,studentEmail,status:'Evaluated',practicalSubmission:{status:'evaluated',submittedAt},result});
      practicalWorkspaces.set(String(submission._id),{workspacePath:extracted.workspacePath,projectRootRelative:extracted.projectRootRelative,expiresAt:Date.now()+24*60*60*1000});
      submission=await submission.populate('assessment','title totalMarks');
    }else{
      submission={id:crypto.randomUUID(),assessmentId:assessment.id||assessment._id,assessmentTitle:assessment.title,totalMarks:assessment.totalMarks,studentName,studentEmail,submittedAt,status:'Evaluated',practicalSubmission:{status:'evaluated',submittedAt},result};
      practicalWorkspaces.set(String(submission.id),{workspacePath:extracted.workspacePath,projectRootRelative:extracted.projectRootRelative,expiresAt:Date.now()+24*60*60*1000});
      demoPracticalSubmissions.push(submission);
    }
    extracted=null;
    return res.status(201).json({message:'Project ZIP uploaded and automatically evaluated.',submission:practicalSubmissionStatus(submission)});
  }catch(error){
    if(extracted)await removePracticalWorkspace(extracted.workspacePath).catch(()=>{});
    return res.status(400).json({error:error.message||'Project ZIP could not be processed.'});
  }finally{
    if(req.file?.path)await fs.unlink(req.file.path).catch(()=>{});
  }
});
router.post('/public/:token/start',demoAuth,async(req,res)=>{try{const {name,email}=req.body;if(!name?.trim()||!email?.trim())return res.status(400).json({error:'Full name and email are required'});const studentEmail=email.trim().toLowerCase();if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(studentEmail))return res.status(400).json({error:'Enter a valid email address'});let assessment;let demoAttempt=null;if(connected())assessment=await Assessment.findOne({uniqueToken:req.params.token});else assessment=demo.find(x=>x.uniqueToken===req.params.token);if(!assessment)return res.status(404).json({error:'Assessment not found'});const allowedEmails=normalizeAllowedEmails(assessment.allowedEmails);if(allowedEmails.length&&!allowedEmails.includes(studentEmail))return res.status(403).json({error:'Your email is not allowed to take this assessment. Please contact your mentor.'});let studentId=validStudentId(req);if(!studentId&&connected()){const studentUser=await User.findOne({email:studentEmail,role:'student'}).select('_id');if(studentUser)studentId=studentUser._id;}const activeAttempt=connected()?await AssessmentAttempt.findOne({assessmentToken:req.params.token,studentEmail,status:'In Progress'}):demoAttempts.find(x=>x.assessmentToken===req.params.token&&x.studentEmail===studentEmail&&x.status==='In Progress');if(activeAttempt){const remaining=Math.max(0,Math.ceil((assessment.duration*60000-(Date.now()-new Date(activeAttempt.startTime).getTime()))/1000));return res.json({attemptId:activeAttempt.id||activeAttempt._id,startTime:activeAttempt.startTime,remainingTime:remaining,status:'In Progress',answers:activeAttempt.answers||[],assessment:studentAssessment(assessment)})}if(assessment.oneAttemptPerEmail){if(connected()){const existing=await AssessmentAttempt.findOne({assessmentToken:req.params.token,studentEmail,status:{$in:['In Progress','Submitted','Evaluated']}});if(existing){const remaining=Math.max(0,Math.ceil((assessment.duration*60000-(Date.now()-new Date(existing.startTime).getTime()))/1000));if(existing.status==='Submitted'||existing.status==='Evaluated'){const saved=await Submission.findOne({attempt:existing._id}).populate('assessment','title totalMarks');return res.json({attemptId:existing._id,startTime:existing.startTime,remainingTime:0,status:existing.status,assessment:studentAssessment(assessment),result:saved?.result||{score:existing.score,totalPossible:assessment.totalMarks,needsReview:false}})}return res.json({attemptId:existing._id,startTime:existing.startTime,remainingTime:remaining,status:existing.status,answers:existing.answers||[],assessment:studentAssessment(assessment)})}}else{const existing=demoAttempts.find(x=>x.assessmentToken===req.params.token&&x.studentEmail===studentEmail&&x.status!=='Closed');if(existing)return res.json({attemptId:existing.id,startTime:existing.startTime,remainingTime:existing.remainingTime,status:existing.status,answers:existing.answers||[],assessment:studentAssessment(assessment)})}}const error=availabilityError(assessment);if(error)return res.status(403).json({error});if(connected()){const attempt=await AssessmentAttempt.create({assessmentToken:req.params.token,assessmentId:assessment._id,studentId:studentId||undefined,studentName:name.trim(),studentEmail,startTime:new Date(),status:'In Progress'});return res.status(201).json({attemptId:attempt._id,startTime:attempt.startTime,remainingTime:assessment.duration*60,status:'In Progress',assessment:studentAssessment(assessment)})}demoAttempt={id:String(Date.now()),assessmentToken:req.params.token,assessmentId:assessment.id||assessment._id,title:assessment.title,subject:assessment.subject,topic:assessment.topic,studentName:name.trim(),studentEmail,startTime:new Date(),remainingTime:(assessment.duration||30)*60,status:'In Progress'};demoAttempts.push(demoAttempt);res.status(201).json({attemptId:demoAttempt.id,startTime:demoAttempt.startTime,remainingTime:demoAttempt.remainingTime,status:'In Progress',assessment:studentAssessment(assessment)})}catch(e){res.status(500).json({error:e.message})}});
router.put('/public/:token/attempt/:attemptId/answers',async(req,res)=>{try{const answers=Array.isArray(req.body.answers)?req.body.answers:[];if(connected()){const attempt=await AssessmentAttempt.findOne({_id:req.params.attemptId,assessmentToken:req.params.token,status:'In Progress'});if(!attempt)return res.status(404).json({error:'Active attempt not found'});const assessment=await Assessment.findOne({uniqueToken:req.params.token});attempt.answers=answers;const elapsed=Date.now()-new Date(attempt.startTime).getTime();attempt.remainingTime=Math.max(0,Math.ceil((assessment.duration*60000-elapsed)/1000));await attempt.save();return res.json({remainingTime:attempt.remainingTime})}const attempt=demoAttempts.find(x=>x.id===req.params.attemptId&&x.assessmentToken===req.params.token&&x.status==='In Progress');if(!attempt)return res.status(404).json({error:'Active attempt not found'});attempt.answers=answers;return res.json({remainingTime:attempt.remainingTime})}catch(e){res.status(400).json({error:e.message})}});
const buildAssessmentResult=(assessment,evaluated,requestId)=>{
  const feedback=studentFeedbackFromEvaluation(evaluated);
  return {
    score:evaluated.score,
    totalPossible:evaluated.totalPossible,
    passed:!evaluated.needsReview&&evaluated.score>=Number(assessment.passingMarks||0),
    needsReview:evaluated.needsReview,
    status:evaluated.needsReview?'Submitted — mentor review pending':evaluated.score>=Number(assessment.passingMarks||0)?'Passed':'Needs practice',
    summary:feedback.summary,
    strengths:feedback.strengths,
    gaps:feedback.gaps,
    nextSteps:feedback.nextSteps,
    improvements:feedback.gaps,
    conceptualGaps:evaluated.aiEvaluation?.conceptualGaps||[],
    suggestions:evaluated.aiEvaluation?.suggestions||[],
    confidence:evaluated.aiEvaluation?.confidence,
    evidence:evaluated.aiEvaluation?.evidence||[],
    questionWiseFeedback:evaluated.aiEvaluation?.questionWiseFeedback||[],
    evaluationStatus:evaluated.aiFailure?'failed':'complete',
    evaluationRequestId:requestId,
    correctCount:evaluated.correctCount,
    wrongCount:evaluated.wrongCount,
    correctQuestions:evaluated.correctQuestions,
    wrongQuestions:evaluated.wrongQuestions,
    questionReview:evaluated.questionReview,
    questionResults:evaluated.questionResults
  };
};
router.post('/public/:token/attempt/:attemptId/submit',demoAuth,async(req,res)=>{
  const requestId=req.requestId||crypto.randomUUID();
  let claimedAttempt=null;
  try{
    const submittedAnswers=Array.isArray(req.body?.answers)?req.body.answers:null;
    if(connected()){
      if(!User.db.base.Types.ObjectId.isValid(String(req.params.attemptId||'')))return res.status(400).json({error:'Invalid assessment attempt ID',requestId});
      let existingAttempt=await AssessmentAttempt.findOne({_id:req.params.attemptId,assessmentToken:req.params.token});
      if(!existingAttempt)return res.status(404).json({error:'Assessment attempt not found'});
      if(existingAttempt.status==='Evaluating')return res.status(202).json({status:'Evaluating',requestId});
      if(existingAttempt.status!=='In Progress'){
        const saved=await Submission.findOne({attempt:existingAttempt._id});
        if(saved)return res.json({confirmation:'Submission received successfully',score:saved.result?.score??existingAttempt.score??0,totalMarks:saved.result?.totalPossible,result:saved.result,status:saved.status,requestId:saved.result?.evaluationRequestId||requestId});
        return res.status(409).json({error:'Assessment attempt is already closed'});
      }
      const assessment=await Assessment.findOne({uniqueToken:req.params.token});
      if(!assessment||existingAttempt.assessmentId&&String(existingAttempt.assessmentId)!==String(assessment._id))return res.status(404).json({error:'Assessment not found'});
      const answers=validateSubmissionInput(submittedAnswers||existingAttempt.answers||[],assessment.questions?.length||0);
      const attempt=await AssessmentAttempt.findOneAndUpdate(
        {_id:existingAttempt._id,assessmentToken:req.params.token,status:'In Progress'},
        {$set:{answers,endTime:new Date(),status:'Evaluating'}},
        {new:true}
      );
      if(!attempt){
        existingAttempt=await AssessmentAttempt.findOne({_id:req.params.attemptId,assessmentToken:req.params.token});
        if(existingAttempt?.status==='Evaluating')return res.status(202).json({status:'Evaluating',requestId});
        const saved=existingAttempt&&await Submission.findOne({attempt:existingAttempt._id});
        if(saved)return res.json({confirmation:'Submission received successfully',score:saved.result?.score??0,totalMarks:saved.result?.totalPossible,result:saved.result,status:saved.status,requestId:saved.result?.evaluationRequestId||requestId});
        return res.status(409).json({error:'Assessment attempt is already closed'});
      }
      claimedAttempt=attempt;
      const studentId=attempt.studentId||validStudentId(req);
      await Submission.findOneAndUpdate({attempt:attempt._id},{$set:{
        assessment:assessment._id,
        student:studentId,
        studentName:attempt.studentName,
        studentEmail:attempt.studentEmail,
        attempt:attempt._id,
        status:'Evaluating',
        result:{score:0,totalPossible:Number(assessment.totalMarks)||0,needsReview:true,summary:'Evaluation in progress.',evaluationStatus:'evaluating',evaluationRequestId:requestId}
      }},{upsert:true,new:true,setDefaultsOnInsert:true});
      const evaluated=await evaluateAssessmentAnswers(assessment,answers,{attempt,requestId});
      const result=buildAssessmentResult(assessment,evaluated,requestId);
      attempt.score=result.score;
      attempt.remainingTime=Math.max(0,Math.ceil((assessment.duration*60000-(attempt.endTime-attempt.startTime))/1000));
      attempt.status='Submitted';
      await attempt.save();
      const submissionStatus=evaluated.aiFailure?'Evaluation Failed':'Submitted';
      await Submission.findOneAndUpdate({attempt:attempt._id},{$set:{assessment:assessment._id,student:studentId,studentName:attempt.studentName,studentEmail:attempt.studentEmail,status:submissionStatus,result}},{new:true});
      return res.json({confirmation:'Submission received successfully',score:result.score,totalMarks:result.totalPossible,passingMarks:assessment.passingMarks,result,status:submissionStatus,requestId});
    }

    const attempt=demoAttempts.find(item=>item.id===req.params.attemptId&&item.assessmentToken===req.params.token);
    if(!attempt)return res.status(404).json({error:'Assessment attempt not found'});
    if(attempt.status==='Evaluating')return res.status(202).json({status:'Evaluating',requestId});
    if(attempt.status!=='In Progress')return res.json({confirmation:'Submission received successfully',score:attempt.result?.score??attempt.score??0,totalMarks:attempt.result?.totalPossible??attempt.totalPossible,result:attempt.result,status:'Submitted',requestId});
    const assessment=demo.find(item=>item.uniqueToken===req.params.token);
    if(!assessment)return res.status(404).json({error:'Assessment not found'});
    attempt.answers=validateSubmissionInput(submittedAnswers||attempt.answers||[],assessment.questions?.length||0);
    attempt.status='Evaluating';
    attempt.endTime=new Date();
    const evaluated=await evaluateAssessmentAnswers(assessment,attempt.answers,{attempt,requestId});
    const result=buildAssessmentResult(assessment,evaluated,requestId);
    attempt.score=result.score;
    attempt.totalPossible=result.totalPossible;
    attempt.passed=result.passed;
    attempt.result=result;
    attempt.title=assessment.title||'Assessment';
    attempt.subject=assessment.subject||'';
    attempt.topic=assessment.topic||'';
    attempt.assessmentId=assessment.id||assessment._id;
    attempt.status='Submitted';
    return res.json({confirmation:'Submission received successfully',score:result.score,totalMarks:result.totalPossible,result,status:'Submitted',requestId});
  }catch(error){
    if(claimedAttempt){
      await AssessmentAttempt.updateOne({_id:claimedAttempt._id,status:'Evaluating'},{$set:{status:'Submitted'}}).catch(()=>{});
      await Submission.updateOne({attempt:claimedAttempt._id},{$set:{status:'Evaluation Failed','result.evaluationStatus':'failed','result.summary':'Evaluation could not be completed. Please retry or request mentor review.'}}).catch(()=>{});
    }
    const invalidInput=error instanceof Error&&/answer|required|question|Assessment has no/i.test(error.message);
    console.error(JSON.stringify({event:'assessment_submit_failed',requestId,errorCode:error.code||error.name||'SUBMISSION_FAILED'}));
    return res.status(invalidInput?400:500).json({error:invalidInput?error.message:'Assessment submission could not be evaluated. Please retry.',requestId});
  }
});
router.get('/ai-usage/mentor',demoAuth,mentorOnly,async(req,res)=>{
  try{
    if(!connected()&&process.env.MONGODB_URI)return res.status(503).json({error:'AI usage analytics are unavailable while MongoDB is disconnected.'});
    if(!connected())return res.json({totalRequests:0,inputTokens:0,outputTokens:0,totalTokens:0,estimatedCost:0,averageTokensPerRequest:0,failedRequests:0,unpricedRequests:0,byFeature:[]});
    const filter=req.user.role==='admin'?{}:{mentor:new User.db.base.Types.ObjectId(req.user.id)};
    if(req.query.feature){const feature=String(req.query.feature).trim();if(feature.length>80)return res.status(400).json({error:'Feature filter is too long'});filter.feature=feature;}
    if(req.query.from){const from=new Date(req.query.from);if(!Number.isFinite(from.getTime()))return res.status(400).json({error:'Invalid start date'});filter.createdAt={...(filter.createdAt||{}),$gte:from};}
    if(req.query.to){const to=new Date(req.query.to);if(!Number.isFinite(to.getTime()))return res.status(400).json({error:'Invalid end date'});to.setUTCDate(to.getUTCDate()+1);filter.createdAt={...(filter.createdAt||{}),$lt:to};}
    if(filter.createdAt?.$gte&&filter.createdAt?.$lt&&filter.createdAt.$gte>=filter.createdAt.$lt)return res.status(400).json({error:'Start date must be before end date'});
    const [summary]=await AIUsageLog.aggregate([{$match:filter},{$group:{_id:null,totalRequests:{$sum:1},inputTokens:{$sum:'$inputTokens'},outputTokens:{$sum:'$outputTokens'},totalTokens:{$sum:'$totalTokens'},estimatedCost:{$sum:{$ifNull:['$estimatedCost',0]}},averageTokensPerRequest:{$avg:'$totalTokens'},failedRequests:{$sum:{$cond:[{$eq:['$status','failed']},1,0]}},pricedRequests:{$sum:{$cond:[{$ne:['$estimatedCost',null]},1,0]}}}}]);
    const byFeature=await AIUsageLog.aggregate([{$match:filter},{$group:{_id:'$feature',requests:{$sum:1},inputTokens:{$sum:'$inputTokens'},outputTokens:{$sum:'$outputTokens'},totalTokens:{$sum:'$totalTokens'},estimatedCost:{$sum:{$ifNull:['$estimatedCost',0]}},failedRequests:{$sum:{$cond:[{$eq:['$status','failed']},1,0]}}}},{$sort:{requests:-1,_id:1}}]);
    const totalRequests=summary?.totalRequests||0;
    res.json({totalRequests,inputTokens:summary?.inputTokens||0,outputTokens:summary?.outputTokens||0,totalTokens:summary?.totalTokens||0,estimatedCost:summary?.estimatedCost||0,averageTokensPerRequest:Math.round(summary?.averageTokensPerRequest||0),failedRequests:summary?.failedRequests||0,unpricedRequests:totalRequests-(summary?.pricedRequests||0),byFeature:byFeature.map(item=>({feature:item._id,requests:item.requests,inputTokens:item.inputTokens,outputTokens:item.outputTokens,totalTokens:item.totalTokens,estimatedCost:item.estimatedCost,failedRequests:item.failedRequests}))});
  }catch(error){console.error(JSON.stringify({event:'ai_usage_analytics_failed',requestId:req.requestId,errorCode:error.code||error.name||'ANALYTICS_ERROR'}));res.status(500).json({error:'Unable to load AI usage analytics.',requestId:req.requestId});}
});
router.get('/:id',demoAuth,mentorOnly,async(req,res)=>{try{if(!connected()){const item=demo.find(x=>(x.id===req.params.id||x._id===req.params.id)&&String(x.mentor)===String(req.user.id));return item?res.json(item):res.status(404).json({error:'Assessment not found'})}const item=await Assessment.findOne({_id:req.params.id,mentor:req.user.id});return item?res.json(item):res.status(404).json({error:'Assessment not found'})}catch(e){res.status(404).json({error:'Assessment not found'})}});
router.post('/',demoAuth,mentorOnly,async(req,res)=>{try{let input={...req.body};if(input.assessmentType==='practical'){const normalized=normalizePracticalAssessment(input);if(normalized.errors.length)return res.status(400).json({error:normalized.errors.join(' ')});input=normalized.assessment}const uniqueToken=input.status==='published'?(input.uniqueToken||crypto.randomBytes(12).toString('hex')):undefined;const totalMarks=input.assessmentType==='practical'?input.totalMarks:sumQuestionMarks(input.questions,input.totalMarks);const payload={...input,totalMarks,passingMarks:Math.min(Number(input.passingMarks)||0,totalMarks),allowedEmails:normalizeAllowedEmails(input.allowedEmails),oneAttemptPerEmail:input.oneAttemptPerEmail!==false,uniqueToken,isActive:false,status:input.status||'draft'};if(!connected()){const item={...payload,id:crypto.randomUUID(),mentor:req.user.id,createdAt:new Date(),updatedAt:new Date()};demo.unshift(item);return res.status(201).json(item)}const item=await Assessment.create({...payload,mentor:req.user.id});res.status(201).json(item)}catch(e){res.status(400).json({error:e.message})}});
router.put('/:id',demoAuth,mentorOnly,async(req,res)=>{try{let input={...req.body};if(input.assessmentType==='practical'){const normalized=normalizePracticalAssessment(input);if(normalized.errors.length)return res.status(400).json({error:normalized.errors.join(' ')});input=normalized.assessment}else if(Array.isArray(input.questions)){input.totalMarks=sumQuestionMarks(input.questions);input.passingMarks=Math.min(Number(input.passingMarks)||0,input.totalMarks)}if(Array.isArray(input.allowedEmails)||typeof input.allowedEmails==='string')input.allowedEmails=normalizeAllowedEmails(input.allowedEmails);if(!connected()){const i=demo.findIndex(x=>(x.id===req.params.id||x._id===req.params.id)&&String(x.mentor)===String(req.user.id));if(i<0)return res.status(404).json({error:'Assessment not found'});demo[i]={...demo[i],...input,updatedAt:new Date()};return res.json(demo[i])}const item=await Assessment.findOneAndUpdate({_id:req.params.id,mentor:req.user.id},input,{new:true,runValidators:true});return item?res.json(item):res.status(404).json({error:'Assessment not found or not owned by this mentor'})}catch(e){res.status(400).json({error:e.message})}});
router.patch('/:id/publish',demoAuth,mentorOnly,async(req,res)=>{try{if(!connected()){const i=demo.findIndex(x=>(x.id===req.params.id||x._id===req.params.id)&&String(x.mentor)===String(req.user.id));if(i<0)return res.status(404).json({error:'Assessment not found'});const practical=demo[i].assessmentType==='practical';if(practical?!demo[i].tasks?.length:!demo[i].questions?.length)return res.status(400).json({error:practical?'Practical assessment must contain at least one task':'Assessment must contain at least one question'});demo[i]={...demo[i],status:'published',isActive:false,uniqueToken:demo[i].uniqueToken||crypto.randomBytes(12).toString('hex')};return res.json(demo[i])}const assessment=await Assessment.findOne({_id:req.params.id,mentor:req.user.id});if(!assessment)return res.status(404).json({error:'Assessment not found'});const practical=assessment.assessmentType==='practical';if(practical?!assessment.tasks?.length:!assessment.questions?.length)return res.status(400).json({error:practical?'Practical assessment must contain at least one task':'Assessment must contain at least one question'});assessment.status='published';assessment.isActive=false;if(!assessment.uniqueToken)assessment.uniqueToken=crypto.randomBytes(12).toString('hex');await assessment.save();return res.json(assessment)}catch(e){res.status(400).json({error:e.message})}});
router.patch('/:id/unpublish',demoAuth,mentorOnly,async(req,res)=>{try{if(!connected()){const i=demo.findIndex(x=>(x.id===req.params.id||x._id===req.params.id)&&String(x.mentor)===String(req.user.id));if(i<0)return res.status(404).json({error:'Assessment not found'});demo[i]={...demo[i],status:'draft',isActive:false};return res.json(demo[i])}const assessment=await Assessment.findOneAndUpdate({_id:req.params.id,mentor:req.user.id},{status:'draft',isActive:false},{new:true});return assessment?res.json(assessment):res.status(404).json({error:'Assessment not found or not owned by this mentor'})}catch(e){res.status(400).json({error:e.message})}});
router.patch('/:id/link',demoAuth,mentorOnly,async(req,res)=>{try{const active=Boolean(req.body.isActive);if(!connected()){const i=demo.findIndex(x=>(x.id===req.params.id||x._id===req.params.id)&&String(x.mentor)===String(req.user.id));if(i<0)return res.status(404).json({error:'Assessment not found'});demo[i]={...demo[i],isActive:active,status:'published'};return res.json(demo[i])}const assessment=await Assessment.findOne({_id:req.params.id,mentor:req.user.id});if(!assessment)return res.status(404).json({error:'Assessment not found'});if(assessment.status==='draft')return res.status(400).json({error:'Publish the assessment before activating its link'});assessment.isActive=active;await assessment.save();res.json(assessment)}catch(e){res.status(400).json({error:e.message})}});
router.patch('/:id/close',demoAuth,mentorOnly,async(req,res)=>{try{if(!connected()){const i=demo.findIndex(x=>(x.id===req.params.id||x._id===req.params.id)&&String(x.mentor)===String(req.user.id));if(i<0)return res.status(404).json({error:'Assessment not found'});demo[i]={...demo[i],status:'closed',isActive:false};return res.json(demo[i])}const assessment=await Assessment.findOneAndUpdate({_id:req.params.id,mentor:req.user.id},{status:'closed',isActive:false},{new:true});return assessment?res.json(assessment):res.status(404).json({error:'Assessment not found'})}catch(e){res.status(400).json({error:e.message})}});
router.delete('/:id',demoAuth,mentorOnly,async(req,res)=>{try{if(!connected()){const before=demo.length;demo=demo.filter(x=>!(x.id===req.params.id&&String(x.mentor)===String(req.user.id)));return before===demo.length?res.status(404).json({error:'Assessment not found'}):res.json({message:'Assessment deleted'})}const item=await Assessment.findOneAndDelete({_id:req.params.id,mentor:req.user.id});return item?res.json({message:'Assessment deleted'}):res.status(404).json({error:'Assessment not found'})}catch(e){res.status(400).json({error:e.message})}});
export default router;
