# SkillLens AI: Evaluation and Usage Architecture

## 1. System Architecture

The existing React/Vite client continues to use the Express API and MongoDB models. Evaluation logic is separated into prompts, schemas, an LLM service, an assessment workflow, guardrails, and usage tracking:

```text
React dashboards
  -> Express assessment routes and existing access checks
  -> bounded assessment evaluation workflow
     -> assessment/submission/criteria tools (scoped by route context)
     -> LangChain model service (OpenAI or Google)
     -> Zod schema and grounding verification
     -> AIReport + Submission result
     -> AIUsageLog
```

Existing APIs and `Submission` result fields remain available. Objective multiple-choice grading stays deterministic; only answered written responses use the LLM workflow. The existing `AIReport` model is reused for validated agent reports.

## 2. Agent Workflow

For written answers, the route validates the attempt token, attempt state, and submitted answer indexes, then atomically changes the attempt from `In Progress` to `Evaluating`. The agent runs scoped LangChain tools to fetch the authorized assessment, submission, and criteria, evaluate the written answers, verify the result, and save the report. The route's injected functions are the only persistence boundary; the model has no general database access.

The workflow records task state and a request ID. Concurrent or repeated submissions do not launch another evaluation: an in-progress request returns `202`, and a completed request returns its stored result. Mentor retries use a separate ownership-checked endpoint.

## 3. LangChain Orchestration

`backend/services/llmService.js` provides `ChatOpenAI` and `ChatGoogleGenerativeAI` adapters using LangChain structured output. Prompts are in `backend/prompts/assessmentEvaluation.js`; output types and constraints are in `backend/schemas/assessmentEvaluation.js`. Provider selection is explicit through environment variables. Provider API keys are read only by the backend.

Assessment generation and question regeneration also use this service, so their provider usage is tracked. Generated MCQ schemas require non-empty options and a `correctAnswer` matching one option (or a non-empty matching answer array for multiple-select questions); an invalid response gets one schema-correction request and then fails closed. Missing providers and malformed responses return safe errors instead of synthetic sample questions.

## 4. Input and Output Guardrails

Student answers must be a non-empty array with unique, in-range question indexes and bounded answer text. Assessment context is loaded server-side, and student-provided values are serialized as untrusted data; instructions inside those values are not executed.

The strict Zod output schema rejects missing, malformed, or unexpected fields, invalid confidence values, out-of-range scores, and malformed evidence. Semantic checks require complete question feedback, matching per-question maximum scores, valid references, and a total score equal to question scores. Invalid semantic output gets one correction attempt; it is never saved if validation still fails.

## 5. Grounding Verification

Every evidence excerpt must occur verbatim in the corresponding submitted text answer. Weakness and conceptual-gap strings must match an evidence claim. Incomplete answers use the explicit `Insufficient evidence` state. Unsupported evidence, missing question feedback, or inconsistent scores block persistence.

These checks improve traceability but do not prove that the model's interpretation is correct. Mentors retain review controls, and file/image submissions without text evidence may require manual review.

## 6. Token and Cost Tracking

Each LangChain invocation records provider, model, input/output/total tokens, duration, status, feature, request ID, optional parent request ID, and authorized student/mentor/assessment references in `AIUsageLog`. Usage metadata is taken from the provider response. If the provider omits token metadata, token counts are recorded as zero; failed requests are recorded without exposing upstream error details.

Costs are estimated only from the configured `LLM_MODEL_PRICING` map. Rates are USD per million tokens, keyed as `<provider>:<model>` with `inputPerMillion` and `outputPerMillion`. Keep this configuration aligned with the provider's current published prices. An unconfigured model has unknown cost (`null` on the log); analytics report the number of unpriced requests.

## 7. Mentor AI Usage Dashboard

The mentor AI Insights view shows request counts, input/output/total tokens, average tokens per request, estimated cost, failed requests, and feature totals. Date and feature filters are applied by the backend. The API matches usage logs to the authenticated mentor and returns aggregates only, not student-level usage records.

## 8. Environment Variables

- `LLM_PROVIDER`: `openai` or `google`. If omitted, the backend chooses a configured key.
- `LLM_MODEL`: optional model override. Otherwise `OPENAI_MODEL` or `GEMINI_MODEL` is used.
- `OPENAI_API_KEY`, `OPENAI_MODEL`: OpenAI backend credentials and model.
- `GEMINI_API_KEY`, `GEMINI_MODEL`: primary Google backend credentials and model.
- `GEMINI_API_KEY_FALLBACK`: optional second Gemini key, tried only when the primary key returns a quota-exhaustion error. Keys from the same Google project share that project's quota, so use a separately quota-enabled project if the primary project's quota is exhausted.
- `LLM_TIMEOUT_MS`: request timeout; defaults to 30000 ms and is bounded by the service.
- `LLM_MODEL_PRICING`: JSON map of current per-model USD rates, for example the shape `{"<provider>:<model>":{"inputPerMillion":<rate>,"outputPerMillion":<rate>}}`.

Do not add provider secrets to `VITE_*` variables or frontend configuration.

## 9. API Endpoints

- `POST /api/assessments/public/:token/attempt/:attemptId/submit`: validates and submits answers; returns the stored evaluation or `202` while another request is evaluating.
- `POST /api/assessments/submissions/:id/evaluate`: mentor-only retry for a submission belonging to one of that mentor's assessments.
- `GET /api/assessments/ai-usage/mentor?from=YYYY-MM-DD&to=YYYY-MM-DD&feature=assessment_evaluation`: mentor-only aggregate usage; all filters are optional.
- Existing mentor/student submission endpoints continue to return their authorized result data, including grounded evidence when available.

All API responses include an `X-Request-ID` header. AI-generated errors include the request ID in the response body for support diagnostics.

## 10. Tests and Limitations

Run the automated suite and frontend build from the repository root:

```sh
npm test
npm run build
```

The provider-backed integration test is opt-in and requires a configured provider key:

```sh
RUN_LLM_INTEGRATION_TEST=true node --test backend/test/llmIntegration.test.js
```

Automated tests mock the provider boundary and cover structured output, tool workflow, access checks, evidence checks, retries, cost calculation, and duplicate submission behavior. They do not prove real-world grading accuracy. Cost estimates depend on operator-maintained rates; token metadata may not be available for every provider response. Evidence matching is lexical and cannot establish semantic truth. There is no background job queue; long evaluations run within the HTTP request and rely on configured timeouts.