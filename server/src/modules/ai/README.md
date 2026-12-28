# ai
AI email drafts. Nothing is ever sent without a person clicking Send.
- `providers.ts`: `LlmProvider` interface with Claude and OpenAI adapters. The admin picks one and pastes the key (stored encrypted). Each workspace has its own provider, key and instructions.
  Claude uses server-side refusal fallbacks (`fallbacks: "default"`), so a declined request is retried on a fallback model in the same call.
- `prompt.ts`: fixed system prompt (cached) + per-draft context: project details, AI email guide, the sales library's guides (`sales` module), templates, available cars, inquiries, email history.
- `service.ts`: drafts. Listens for `lead.created` (first-email draft) and `email.received` (reply draft); both can be switched off per project.
  Background drafts run two at a time and are retried up to 3 times, so a burst of new leads does not hit the AI's rate limits.
  `refreshFirstDrafts()` ("Check for missing first emails" on the Mail page) writes a first email for new leads from the last 30 days that never got an email and have no ready draft (failed, cut off by a restart, or came in before AI was set up).
  The project signature is added at send time.
- "Write / Change with AI" goes on when the user opens another email or page: the server writes it in the background (`background: true` returns the draft at once, still `generating`) and the web app asks `GET /api/drafts/:id` until it is done (`web/src/lib/aiJobs.ts`), so waiting for the AI never holds up opening other emails. The version before it stays ready until the new one is, so it is still there when the AI fails.
- `format.ts`: the AI marks up drafts with `**bold**`, `## headings` and `- lists` (stored as is in `ai_drafts.body`). The API adds `body_html` for the editor, and sending turns the marks into HTML plus a clean plain-text part. When the AI changes an email, the editor's formatting is turned back into marks so it is kept.
- Global AI instructions (`/api/ai/global-instructions`) apply to every project in the workspace; any user can read them, admins change them. They win over a project's guide.
- `{{variables}}` (`variables.ts`) in the global instructions, project guides and templates fill in automatically from the lead, the matched car, the salesperson, the project and its mailbox (`GET /api/ai/variables` lists them). Any other placeholder is left for the AI, which fills it from the rules and guide or leaves the detail out. The old `project_variables` table and the `ai_default_variables` setting are no longer read; their data is kept.
- Company-wide rules go last in the prompt, after the task. Each draft keeps the prompt it was written from (`ai_drafts.prompt`), shown as "What the AI saw".
- Provider `custom` = any third-party service with OpenAI's chat format, set by its API link, key and model. If it rejects structured output, the request is retried asking for plain JSON.
