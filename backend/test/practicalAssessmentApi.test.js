import test from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { PRACTICAL_STAGING_ROOT } from '../utils/practicalProjectArchive.js';
import { assessmentQuestionsSchema } from '../schemas/assessmentGeneration.js';
import { Readable } from 'node:stream';
process.env.MONGODB_URI = '';
const { default: assessmentRoutes, validStudentId } = await import('../routes/assessments.js');
const routeRequest = (path, method, { body = {}, params = {}, query = {}, role = 'mentor', email = 'mentor@example.com', headers = {} } = {}) => new Promise((resolve, reject) => {
  const route = assessmentRoutes.stack.find(layer => layer.route?.path === path && layer.route.methods[method.toLowerCase()]);
  assert.ok(route, `${method} ${path} route should exist`);
  const normalizedHeaders = Object.fromEntries(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]));
  const req = { body, query, params, headers: normalizedHeaders, user: { id: 'practical-phase-one-mentor', role, email } };
  const res = {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(payload) { resolve({ status: this.statusCode, body: payload }); return this; }
  };
  const run = index => {
    const handler = route.route.stack[index]?.handle;
    if (!handler) return;
    try {
      const pending = handler(req, res, error => error ? reject(error) : run(index + 1));
      pending?.catch?.(reject);
    } catch (error) { reject(error); }
  };
  run(0);
});
const routeProjectUpload = async(_requestPath,{token,authToken,zip,name='project.zip'})=>{
  const uploadedPath=path.join(PRACTICAL_STAGING_ROOT,`${crypto.randomUUID()}.zip`);
  await fs.writeFile(uploadedPath,zip,{mode:0o600});
  try{return await new Promise((resolve,reject)=>{
    const route=assessmentRoutes.stack.find(layer=>layer.route?.path==='/public/:token/practical-submission'&&layer.route.methods.post);assert.ok(route,'POST practical project submission route should exist');
    const req={params:{token},headers:{authorization:`Bearer ${authToken}`},file:{path:uploadedPath,originalname:name,mimetype:'application/zip'}};
    const res={statusCode:200,status(code){this.statusCode=code;return this},json(payload){resolve({status:this.statusCode,body:payload});return this}};
    const run=index=>{const handler=route.route.stack[index]?.handle;if(!handler)return;if(index===1)return run(index+1);try{const pending=handler(req,res,error=>error?reject(error):run(index+1));pending?.catch?.(reject)}catch(error){reject(error)}};run(0);
  })}finally{await fs.rm(uploadedPath,{force:true})}
};

test('mentor can draft, publish, activate and unpublish; assigned students see only visible tests', async () => {
  const task = {
    title: 'Create a React card', problemStatement: 'Build one reusable card component.',
    detailedRequirements: ['Use props'], expectedFunctionality: ['Render a title'], marks: 10,
    criteria: [{ name: 'Functional correctness', category: 'Functional correctness', marks: 5 }, { name: 'Code quality', category: 'Code quality', marks: 5 }],
    testCases: [{ description: 'Shows title', expectedBehavior: 'Title is visible', visibility: 'visible' }, { description: 'Private test', expectedBehavior: 'No runtime error', visibility: 'hidden' }]
  };
  const createResponse = await routeRequest('/', 'post', { body: { assessmentType: 'practical', title: 'React project', technology: 'React', difficulty: 'Beginner', duration: 60, passingMarks: 5, tasks: [task], allowedEmails: ['assigned@example.com'], status: 'draft' } });
  assert.equal(createResponse.status, 201);
  const created = createResponse.body;
  assert.equal(created.totalMarks, 10);
  assert.equal(created.tasks.length, 1);

  const forbiddenPublish = await routeRequest('/:id/publish', 'patch', { params: { id: created.id }, role: 'student' });
  assert.equal(forbiddenPublish.status, 403);
  const publishResponse = await routeRequest('/:id/publish', 'patch', { params: { id: created.id } });
  assert.equal(publishResponse.status, 200);
  const published = publishResponse.body;
  assert.equal(published.status, 'published');
  const activateResponse = await routeRequest('/:id/link', 'patch', { params: { id: created.id }, body: { isActive: true } });
  assert.equal(activateResponse.status, 200);

  const listQuery = { status: 'published', active: 'true' };
  const hiddenFromOtherStudent = await routeRequest('/', 'get', { query: listQuery, role: 'student', email: 'other@example.com' });
  assert.deepEqual(hiddenFromOtherStudent.body, []);
  const assignedList = await routeRequest('/', 'get', { query: listQuery, role: 'student', email: 'assigned@example.com' });
  const [summary] = assignedList.body;
  assert.equal(summary.assessmentType, 'practical');
  assert.equal(summary.tasks[0].testCases.length, 1);

  const deniedBrief = await routeRequest('/public/:token', 'get', { params: { token: published.uniqueToken }, role: 'student', email: 'other@example.com' });
  assert.equal(deniedBrief.status, 403);
  const assignedBrief = await routeRequest('/public/:token', 'get', { params: { token: published.uniqueToken }, role: 'student', email: 'assigned@example.com' });
  const brief = assignedBrief.body;
  assert.equal(brief.assessment.tasks[0].testCases.length, 1);

  const unpublishResponse = await routeRequest('/:id/unpublish', 'patch', { params: { id: created.id } });
  assert.equal(unpublishResponse.status, 200);
  const unpublished = unpublishResponse.body;
  assert.equal(unpublished.status, 'draft');
  assert.equal(unpublished.isActive, false);
});

test('practical project endpoints allow anonymous access and validate missing data', async () => {
  const status=await routeRequest('/public/:token/practical-submission','get',{params:{token:'test-practical'}});
  const upload=await routeRequest('/public/:token/practical-submission','post',{params:{token:'test-practical'}});
  assert.equal(status.status,200);
  assert.equal(status.body.submission,null);
  assert.equal(upload.status,400);
});

test('submission APIs report database unavailability instead of returning empty demo data',async()=>{
  const configuredUri=process.env.MONGODB_URI;
  process.env.MONGODB_URI='mongodb://unavailable';
  try{
    const mcq=await routeRequest('/submissions/mentor','get');
    const practical=await routeRequest('/practical-submissions/mentor','get');
    assert.equal(mcq.status,503);
    assert.match(mcq.body.error,/MCQ assessment results cannot be loaded/i);
    assert.equal(practical.status,503);
    assert.match(practical.body.error,/Practical assessment results cannot be loaded/i);
    const authToken=jwt.sign({id:'student',name:'Test Student',email:'student@example.com',role:'student'},'development-only-secret-change-me');
    const response=await routeProjectUpload('/public/unavailable/practical-submission',{token:'unavailable',authToken,zip:oneFileZip('package.json','{"name":"student-project"}')});
    assert.equal(response.status,503);
    assert.match(response.body.error,/could not be saved/i);
  }finally{
    process.env.MONGODB_URI=configuredUri;
  }
});

function oneFileZip(name,contents){
  const nameBytes=Buffer.from(name);const data=Buffer.from(contents);const table=new Uint32Array(256);
  for(let n=0;n<256;n++){let value=n;for(let bit=0;bit<8;bit++)value=(value&1)?0xedb88320^(value>>>1):value>>>1;table[n]=value>>>0}
  let crc=0xffffffff;for(const byte of data)crc=table[(crc^byte)&0xff]^(crc>>>8);crc=(crc^0xffffffff)>>>0;
  const local=Buffer.alloc(30);local.writeUInt32LE(0x04034b50,0);local.writeUInt16LE(20,4);local.writeUInt32LE(crc,14);local.writeUInt32LE(data.length,18);local.writeUInt32LE(data.length,22);local.writeUInt16LE(nameBytes.length,26);
  const central=Buffer.alloc(46);central.writeUInt32LE(0x02014b50,0);central.writeUInt16LE((3<<8)|20,4);central.writeUInt16LE(20,6);central.writeUInt32LE(crc,16);central.writeUInt32LE(data.length,20);central.writeUInt32LE(data.length,24);central.writeUInt16LE(nameBytes.length,28);central.writeUInt32LE((0o100644<<16)>>>0,38);
  const centralDirectory=Buffer.concat([central,nameBytes]);const end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50,0);end.writeUInt16LE(1,8);end.writeUInt16LE(1,10);end.writeUInt32LE(centralDirectory.length,12);end.writeUInt32LE(local.length+nameBytes.length+data.length,16);
  return Buffer.concat([local,nameBytes,data,centralDirectory,end]);
}

test('student can upload a valid project ZIP and refresh its submission status',async()=>{
  const created=await routeRequest('/','post',{body:{assessmentType:'practical',title:'Project upload API test',technology:'React',difficulty:'Beginner',duration:60,passingMarks:5,tasks:[{title:'Build a project',problemStatement:'Create a React project.',marks:10,criteria:[{name:'Project quality',marks:10}]}],allowedEmails:['student-upload@example.com'],status:'draft'}});
  assert.equal(created.status,201);
  const publish=await routeRequest('/:id/publish','patch',{params:{id:created.body.id}});
  const activate=await routeRequest('/:id/link','patch',{params:{id:created.body.id},body:{isActive:true}});
  assert.equal(publish.status,200);assert.equal(activate.status,200);
  assert.deepEqual(publish.body.allowedEmails,['student-upload@example.com']);
  const studentToken=jwt.sign({id:'practical-upload-student',name:'Test Student',email:'student-upload@example.com',role:'student'},'development-only-secret-change-me');
  const token=publish.body.uniqueToken;
  const studentHeaders={Authorization:`Bearer ${studentToken}`};
  const before=await routeRequest('/public/:token/practical-submission','get',{params:{token},role:'student',email:'student-upload@example.com',headers:studentHeaders});assert.equal(before.status,200,JSON.stringify(before.body));assert.equal(before.body.submission,null);
  const upload=await routeProjectUpload(`/public/${token}/practical-submission`,{token,authToken:studentToken,zip:oneFileZip('package.json','{"name":"student-project"}')});
  assert.equal(upload.status,201,JSON.stringify(upload.body));assert.equal(upload.body.submission.status,'evaluated');assert.equal(upload.body.submission.assessmentTitle,'Project upload API test');
  assert.equal(upload.body.submission.result.summary, undefined);
  assert.equal(upload.body.submission.result.mentorFeedback, undefined);
  assert.equal(upload.body.submission.result.practicalReview.length,1);
  assert.ok(Array.isArray(upload.body.submission.result.confidentIn));
  assert.ok(Array.isArray(upload.body.submission.result.improvementAreas));
  assert.ok(upload.body.submission.result.improvementAreas.length>0);
  const rubric=upload.body.submission.result.practicalReview[0].criteria[0];
  assert.ok(['strong','partial','missing'].includes(rubric.status));
  assert.ok(Array.isArray(rubric.correct));
  assert.ok(Array.isArray(rubric.incorrectOrMissing));
  assert.ok(rubric.suggestions.length>0);
  const refreshed=await routeRequest('/public/:token/practical-submission','get',{params:{token},role:'student',email:'student-upload@example.com',headers:studentHeaders});assert.equal(refreshed.body.submission.id,upload.body.submission.id);
  const duplicate=await routeProjectUpload(`/public/${token}/practical-submission`,{token,authToken:studentToken,zip:oneFileZip('package.json','{}'),name:'another-project.zip'});assert.equal(duplicate.status,409);
});

test('AI-generated answer keys survive assessment saving and deterministic grading',async()=>{
  const [generatedQuestion]=assessmentQuestionsSchema.parse({questions:[{text:'Choose the result of 2 + 2.',type:'Multiple Choice',answerType:'Multiple Choice',marks:5,difficulty:'Beginner',options:['3','4'],correctAnswer:'4',expectedAnswer:'4'}]}).questions;
  const created=await routeRequest('/','post',{body:{assessmentType:'ai_generated',title:'Generated answer-key API test',subject:'Math',phase:'Phase 1',topic:'Addition',difficulty:'Beginner',duration:30,totalMarks:5,passingMarks:3,allowedEmails:['submission-student@example.com'],questions:[generatedQuestion]}});
  assert.equal(created.status,201);
  assert.equal(created.body.questions[0].correctAnswer,'4');
  const published=await routeRequest('/:id/publish','patch',{params:{id:created.body.id}});
  const activated=await routeRequest('/:id/link','patch',{params:{id:created.body.id},body:{isActive:true}});
  assert.equal(published.status,200);assert.equal(activated.status,200);
  const token=published.body.uniqueToken;
  const started=await routeRequest('/public/:token/start','post',{params:{token},body:{name:'Submission Student',email:'submission-student@example.com'},role:'student',email:'submission-student@example.com'});
  assert.equal(started.status,201,JSON.stringify(started.body));
  const params={token,attemptId:started.body.attemptId};
  const empty=await routeRequest('/public/:token/attempt/:attemptId/submit','post',{params,body:{answers:[]},role:'student',email:'submission-student@example.com'});
  assert.equal(empty.status,400);
  const submitted=await routeRequest('/public/:token/attempt/:attemptId/submit','post',{params,body:{answers:[{questionIndex:0,answer:'4'}]},role:'student',email:'submission-student@example.com'});
  assert.equal(submitted.status,200,JSON.stringify(submitted.body));
  assert.equal(submitted.body.score,5);
  assert.equal(submitted.body.result.questionResults[0].correctAnswer,'4');
  const duplicate=await routeRequest('/public/:token/attempt/:attemptId/submit','post',{params,body:{answers:[{questionIndex:0,answer:'4'}]},role:'student',email:'submission-student@example.com'});
  assert.equal(duplicate.status,200);
  assert.equal(duplicate.body.score,5);
});

test('AI usage analytics and evaluation retry require mentor access',async()=>{
  const usage=await routeRequest('/ai-usage/mentor','get',{role:'student'});
  const retry=await routeRequest('/submissions/:id/evaluate','post',{params:{id:'not-an-id'},role:'student'});
  assert.equal(usage.status,403);
  assert.equal(retry.status,403);
  const mentorUsage=await routeRequest('/ai-usage/mentor','get');
  assert.equal(mentorUsage.status,200);
  assert.equal(mentorUsage.body.totalRequests,0);
});

test('attempt student IDs accept only registered student ObjectIds',()=>{
  assert.equal(validStudentId({user:{id:'demo-mentor',role:'mentor'}}),undefined);
  assert.equal(validStudentId({user:{id:'demo-student',role:'student'}}),undefined);
  const studentId='507f1f77bcf86cd799439011';
  assert.equal(validStudentId({user:{id:studentId,role:'student'}}),studentId);
});
