import Anthropic from '@anthropic-ai/sdk';
import OpenAI from 'openai';
import type { ProviderName } from '../ai/providers.js';

export interface ChatTurn { role: 'user' | 'assistant'; content: string }
export interface ToolDef { name: string; description: string; parameters: Record<string, unknown> }
/** Runs one tool call and returns the text the AI gets back. Never throws: errors come back as text. */
export type ToolRunner = (name: string, args: Record<string, unknown>) => Promise<string>;

export interface ChatRequest { system: string; history: ChatTurn[]; tools: ToolDef[]; runTool: ToolRunner }
export interface ChatResult { text: string; toolsRejected?: boolean }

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
    const messages: OpenAI.Chat.ChatCompletionMessageParam[] = [
      { role: 'system', content: req.system },
      ...req.history.map((t) => ({ role: t.role, content: t.content }) as OpenAI.Chat.ChatCompletionMessageParam),
    ];
    const tools: OpenAI.Chat.ChatCompletionTool[] = req.tools.map((t) => ({
      type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters },
    }));
    let useTools = tools.length > 0;
    let toolsRejected = false;
    for (let round = 0; ; round++) {
      const lastRound = round >= MAX_TOOL_ROUNDS;
      let res: OpenAI.Chat.ChatCompletion;
      try {
        res = await this.client.chat.completions.create({
          model: this.model, messages,
          ...(useTools ? { tools, tool_choice: lastRound ? 'none' as const : 'auto' as const } : {}),
        });
      } catch (e) {
        // Some third-party services don't support tools. Answer without the web instead of failing.
        const status = (e as { status?: number }).status;
        if (!useTools || round > 0 || (status !== 400 && status !== 404 && status !== 422)) throw e;
        useTools = false;
        toolsRejected = true;
        continue;
      }
      const msg = res.choices?.[0]?.message;
      if (!msg) throw new Error('The AI returned an empty answer');
      if (msg.refusal) throw new ChatRefusedError(msg.refusal);
      const calls = (msg.tool_calls ?? []).filter((c) => c.type === 'function');
      if (!calls.length || lastRound) {
        if (!msg.content?.trim()) throw new Error('The AI returned an empty answer');
        return { text: msg.content.trim(), toolsRejected };
      }
      messages.push({ role: 'assistant', content: msg.content ?? null, tool_calls: calls });
      for (const c of calls) {
        let args: Record<string, unknown> = {};
        try { args = JSON.parse(c.function.arguments || '{}'); } catch { /* the tool reports the missing input */ }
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
    const messages: Anthropic.MessageParam[] = req.history.map((t) => ({ role: t.role, content: t.content }));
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
      });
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
