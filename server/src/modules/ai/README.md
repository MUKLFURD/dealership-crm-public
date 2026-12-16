# ai
AI email drafts. Nothing is ever sent without a person clicking Send.
- `providers.ts`: `LlmProvider` interface with Claude and OpenAI adapters. The admin picks one and pastes the key (stored encrypted).
  Claude uses server-side refusal fallbacks (`fallbacks: "default"`), so a declined request is retried on a fallback model in the same call.
- `prompt.ts`: fixed system prompt (cached) + per-draft context: project details, AI email guide, templates, available cars, inquiries, email history.
- `service.ts`: drafts. Listens for `lead.created` (first-email draft) and `email.received` (reply draft); both can be switched off per project.
  The project signature is added at send time.
- Global AI instructions (`/api/ai/global-instructions`) apply to every project; any user can read and change them. They win over a project's guide.
- `{{variables}}` (`variables.ts`) in the global instructions, project guides and templates are filled per project from `project_variables` before the AI sees them. Built-ins (first_name, vehicle, salesperson, dealership...) are filled automatically.
- Provider `custom` = any third-party service with OpenAI's chat format, set by its API link, key and model. If it rejects structured output, the request is retried asking for plain JSON.
