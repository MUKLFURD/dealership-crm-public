import Anthropic from '@anthropic-ai/sdk';
import OpenAI from 'openai';
import type { ProviderName } from '../ai/providers.js';

export interface ChatImage { mime: string; base64: string }
export interface ChatTurn { role: 'user' | 'assistant'; content: string; images?: ChatImage[] }
export interface ToolDef { name: string; description: string; parameters: Record<string, unknown> }
/** Runs one tool call and returns the text the AI gets back. Never throws: errors come back as text. */
export type ToolRunner = (name: string, args: Record<string, unknown>) => Promise<string>;

export interface ChatRequest {
  system: string; history: ChatTurn[]; tools: ToolDef[]; runTool: ToolRunner;
  /** Aborted when the person presses Stop: the AI request in flight is cancelled and no more tools run. */
  signal?: AbortSignal;
}
export interface ChatResult { text: string; toolsRejected?: boolean; imagesRejected?: boolean }

const NO_IMAGES_NOTE = (n: number) => `\n\n(The person attached ${n} picture${n > 1 ? 's' : ''}, but you can't see pictures. Say so briefly if it matters.)`;

/** A chat model that can call tools (web search) in a loop until it has an answer. */
export interface ChatModel {
  readonly model: string;
  reply(req: ChatRequest): Promise<ChatResult>;
}

/** How many times the AI may search or open pages for one answer. */
export const MAX_TOOL_ROUNDS = 8;

export class ChatRefusedError extends Error {}

/** OpenAI, or any third-party service with OpenAI's chat format (pass its API link as baseUrl). */
export class OpenAiChat implements ChatModel {
  private client: OpenAI;
  constructor(apiKey: string, readonly model: string, baseUrl?: string) {
    if (!model) throw new Error('Set a model name in AI settings');
    this.client = new OpenAI({ apiKey, baseURL: baseUrl || undefined, timeout: 120_000, maxRetries: 1 });
  }

  async reply(req: ChatRequest): Promise<ChatResult> {
    const hasImages = req.history.some((t) => t.images?.length);
    const build = (withImages: boolean): OpenAI.Chat.ChatCompletionMessageParam[] => [
      { role: 'system', content: req.system },
      ...req.history.map((t) => {
        if (t.role === 'assistant' || !t.images?.length) return { role: t.role, content: t.content } as OpenAI.Chat.ChatCompletionMessageParam;
        if (!withImages) return { role: 'user', content: t.content + NO_IMAGES_NOTE(t.images.length) } as OpenAI.Chat.ChatCompletionMessageParam;
        return { role: 'user', content: [
          { type: 'text', text: t.content },
          ...t.images.map((i) => ({ type: 'image_url' as const, image_url: { url: `data:${i.mime};base64,${i.base64}` } })),
        ] } as OpenAI.Chat.ChatCompletionMessageParam;
      }),
    ];
    const tools: OpenAI.Chat.ChatCompletionTool[] = req.tools.map((t) => ({
      type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters },
    }));
    // Some third-party services or models don't take pictures or tools. On a rejection of the first request,
    // try again without pictures, then without tools, then without both, instead of failing.
    const attempts = [[hasImages, tools.length > 0], [false, tools.length > 0], [hasImages, false], [false, false]]
      .filter(([i, t], k, all) => all.findIndex(([i2, t2]) => i2 === i && t2 === t) === k);
    let [useImages, useTools] = attempts[0];
    let messages = build(useImages);
    for (let round = 0; ; round++) {
      const lastRound = round >= MAX_TOOL_ROUNDS;
      let res: OpenAI.Chat.ChatCompletion;
      try {
        res = await this.client.chat.completions.create({
          model: this.model, messages,
          ...(useTools ? { tools, tool_choice: lastRound ? 'none' as const : 'auto' as const } : {}),
        }, { signal: req.signal });
      } catch (e) {
        req.signal?.throwIfAborted();
        const status = (e as { status?: number }).status;
        const next = attempts.findIndex(([i, t]) => i === useImages && t === useTools) + 1;
        if (round > 0 || next >= attempts.length || (status !== 400 && status !== 404 && status !== 422)) throw e;
        [useImages, useTools] = attempts[next];
        messages = build(useImages);
        round = -1;
        continue;
      }
      const toolsRejected = tools.length > 0 && !useTools;
      const imagesRejected = hasImages && !useImages;
      const msg = res.choices?.[0]?.message;
      if (!msg) throw new Error('The AI returned an empty answer');
      if (msg.refusal) throw new ChatRefusedError(msg.refusal);
      const calls = (msg.tool_calls ?? []).filter((c) => c.type === 'function');
      if (!calls.length || lastRound) {
        if (!msg.content?.trim()) throw new Error('The AI returned an empty answer');
        return { text: msg.content.trim(), toolsRejected, imagesRejected };
      }
      messages.push({ role: 'assistant', content: msg.content ?? null, tool_calls: calls });
      for (const c of calls) {
        let args: Record<string, unknown> = {};
        try { args = JSON.parse(c.function.arguments || '{}'); } catch { /* the tool reports the missing input */ }
        req.signal?.throwIfAborted();
        messages.push({ role: 'tool', tool_call_id: c.id, content: await req.runTool(c.function.name, args) });
      }
    }
  }
}

export class ClaudeChat implements ChatModel {
  private client: Anthropic;
  constructor(apiKey: string, readonly model: string) {
    this.client = new Anthropic({ apiKey, timeout: 120_000, maxRetries: 1 });
  }

  async reply(req: ChatRequest): Promise<ChatResult> {
    const messages: Anthropic.MessageParam[] = req.history.map((t) => (t.role === 'user' && t.images?.length
      ? { role: 'user', content: [
        ...t.images.map((i) => ({ type: 'image' as const, source: { type: 'base64' as const, media_type: i.mime as 'image/jpeg', data: i.base64 } })),
        { type: 'text' as const, text: t.content },
      ] }
      : { role: t.role, content: t.content }));
    const tools: Anthropic.Tool[] = req.tools.map((t) => ({
      name: t.name, description: t.description, input_schema: t.parameters as Anthropic.Tool.InputSchema,
    }));
    for (let round = 0; ; round++) {
      const lastRound = round >= MAX_TOOL_ROUNDS;
      const res = await this.client.messages.create({
        model: this.model, max_tokens: 8000,
        system: [{ type: 'text', text: req.system, cache_control: { type: 'ephemeral' } }],
        messages,
        ...(tools.length ? { tools, tool_choice: lastRound ? { type: 'none' as const } : { type: 'auto' as const } } : {}),
      }, { signal: req.signal });
      if (res.stop_reason === 'refusal') throw new ChatRefusedError('The AI declined to answer');
      const text = res.content.filter((b) => b.type === 'text').map((b) => (b as Anthropic.TextBlock).text).join('').trim();
      const uses = res.content.filter((b) => b.type === 'tool_use') as Anthropic.ToolUseBlock[];
      if (res.stop_reason !== 'tool_use' || !uses.length || lastRound) {
        if (!text) throw new Error('The AI returned an empty answer');
        return { text };
      }
      messages.push({ role: 'assistant', content: res.content });
      const results: Anthropic.ToolResultBlockParam[] = [];
      for (const u of uses) {
        req.signal?.throwIfAborted();
        results.push({ type: 'tool_result', tool_use_id: u.id, content: await req.runTool(u.name, (u.input ?? {}) as Record<string, unknown>) });
      }
      messages.push({ role: 'user', content: results });
    }
  }
}

export function makeChatModel(s: { provider: ProviderName; model: string; apiKey: string; baseUrl?: string }): ChatModel {
  if (s.provider === 'claude') return new ClaudeChat(s.apiKey, s.model);
  if (s.provider === 'custom' && !s.baseUrl) throw new Error('Set the AI link in AI settings');
  return new OpenAiChat(s.apiKey, s.model, s.provider === 'custom' ? s.baseUrl : undefined);
}
