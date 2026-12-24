import Anthropic from '@anthropic-ai/sdk';
import OpenAI from 'openai';

export interface DraftOutput { subject: string; body: string }
export interface DraftRequest { system: string; user: string }

/** One interface for every AI vendor. Add a vendor by adding an adapter here. */
export interface LlmProvider {
  readonly name: string;
  readonly model: string;
  draft(req: DraftRequest): Promise<DraftOutput>;
}

export const DRAFT_SCHEMA = {
  type: 'object',
  properties: {
    subject: { type: 'string', description: 'Email subject line' },
    body: { type: 'string', description: 'Email body without the signature. Text with only these marks: **bold**, "## " headings and "- " bullets' },
  },
  required: ['subject', 'body'],
  additionalProperties: false,
} as const;

export class AiRefusedError extends Error {}

function parseDraft(text: string): DraftOutput {
  const j = JSON.parse(text) as Partial<DraftOutput>;
  if (typeof j.subject !== 'string' || typeof j.body !== 'string') throw new Error('AI returned an unexpected format');
  return { subject: j.subject.trim(), body: j.body.trim() };
}

/** OpenAI has no default here: the admin types the model name in AI settings. */
export const DEFAULT_MODELS = { claude: 'claude-opus-5-5', openai: '', custom: '' } as const;

export class ClaudeProvider implements LlmProvider {
  readonly name = 'claude';
  private client: Anthropic;
  constructor(apiKey: string, readonly model: string = DEFAULT_MODELS.claude) {
    this.client = new Anthropic({ apiKey });
  }
  async draft(req: DraftRequest): Promise<DraftOutput> {
    const res = await this.client.beta.messages.create({
      model: this.model,
      max_tokens: 16000,
      // If the model declines, the API re-runs the request on a fallback model in the same call.
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: 'medium', format: { type: 'json_schema', schema: DRAFT_SCHEMA } },
      system: [{ type: 'text', text: req.system, cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: req.user }],
    });
    if (res.stop_reason === 'refusal') throw new AiRefusedError('The AI declined to write this email');
    if (res.stop_reason === 'max_tokens') throw new Error('The AI response was cut off');
    const text = res.content.filter((b) => b.type === 'text').map((b) => (b as { text: string }).text).join('');
    return parseDraft(text);
  }
}

/** Pulls the JSON object out of a reply that may have extra text or a ```json fence around it. */
export function extractJson(text: string): string {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('The AI did not return a draft in the expected format');
  return text.slice(start, end + 1);
}

/**
 * OpenAI, or any third-party service that uses OpenAI's chat format (pass its API link as baseUrl).
 * Many third-party services don't support structured output, so on a rejection we ask again in plain JSON.
 */
export class OpenAiProvider implements LlmProvider {
  readonly name: string;
  private client: OpenAI;
  constructor(apiKey: string, readonly model: string, baseUrl?: string) {
    if (!model) throw new Error('Set a model name in AI settings');
    this.name = baseUrl ? 'custom' : 'openai';
    this.client = new OpenAI({ apiKey, baseURL: baseUrl || undefined, timeout: 120_000, maxRetries: 1 });
  }
  async draft(req: DraftRequest): Promise<DraftOutput> {
    const messages = [{ role: 'system' as const, content: req.system }, { role: 'user' as const, content: req.user }];
    let res;
    try {
      res = await this.client.chat.completions.create({
        model: this.model, messages,
        response_format: { type: 'json_schema', json_schema: { name: 'email_draft', strict: true, schema: DRAFT_SCHEMA as any } },
      });
    } catch (e) {
      const status = (e as { status?: number }).status;
      if (status !== 400 && status !== 422) throw e;
      res = await this.client.chat.completions.create({
        model: this.model,
        messages: [...messages, { role: 'user' as const, content: 'Reply with only a JSON object: {"subject": "...", "body": "..."}' }],
      });
    }
    const choice = res.choices?.[0];
    if (choice?.message.refusal) throw new AiRefusedError('The AI declined to write this email');
    if (!choice?.message.content) throw new Error('The AI returned an empty answer');
    return parseDraft(extractJson(choice.message.content));
  }
}

export type ProviderName = 'claude' | 'openai' | 'custom';

export function makeProvider(name: ProviderName, apiKey: string, model?: string, baseUrl?: string): LlmProvider {
  if (name === 'custom') {
    if (!baseUrl) throw new Error('Set the AI link in AI settings');
    return new OpenAiProvider(apiKey, model ?? '', baseUrl);
  }
  return name === 'openai' ? new OpenAiProvider(apiKey, model ?? '')
    : new ClaudeProvider(apiKey, model || DEFAULT_MODELS.claude);
}
