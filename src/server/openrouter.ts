import type { FreeModelInfo } from '../shared/types.js';

interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

interface OpenRouterChatResponse {
  id: string;
  model: string;
  choices?: Array<{
    message?: {
      role: string;
      content?: string | null;
    };
    finish_reason?: string | null;
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  };
}

interface OpenRouterModelResponse {
  data?: Array<{
    id: string;
    name?: string;
    context_length?: number;
    architecture?: {
      input_modalities?: string[];
      output_modalities?: string[];
      modality?: string;
    };
    pricing?: {
      prompt?: string;
      completion?: string;
    };
  }>;
}

export class OpenRouterError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

export class OpenRouterClient {
  constructor(
    private readonly apiKey: string,
    private readonly siteUrl: string,
    private readonly appTitle: string,
  ) {}

  get ready(): boolean {
    return Boolean(this.apiKey);
  }

  async chatCompletion(params: {
    model: string;
    fallbackModels: string[];
    messages: ChatMessage[];
    temperature: number;
    maxTokens: number;
    timeoutMs?: number;
  }): Promise<{ text: string; model: string; usage?: OpenRouterChatResponse['usage']; attempts: string[] }> {
    if (!this.apiKey) {
      throw new OpenRouterError('OpenRouter API key is not configured', 500);
    }

    const models = [...new Set([params.model, ...params.fallbackModels].filter(Boolean))];
    const attempts: string[] = [];
    let lastError: unknown;

    for (const model of models) {
      attempts.push(model);
      try {
        const data = await this.requestChat(model, params.messages, params.temperature, params.maxTokens, params.timeoutMs);
        const text = data.choices?.[0]?.message?.content?.trim();
        if (!text) {
          throw new OpenRouterError('OpenRouter returned an empty answer', 502, data);
        }
        return { text, model: data.model || model, usage: data.usage, attempts };
      } catch (error) {
        lastError = error;
        if (error instanceof OpenRouterError && ![400, 402, 404, 408, 429, 500, 502, 503, 504].includes(error.status)) {
          throw error;
        }
      }
    }

    if (lastError instanceof Error) {
      throw lastError;
    }
    throw new OpenRouterError('All OpenRouter models failed', 502);
  }

  async listFreeModels(): Promise<FreeModelInfo[]> {
    if (!this.apiKey) return [];

    const response = await fetch('https://openrouter.ai/api/v1/models', {
      headers: this.headers(),
    });

    if (!response.ok) {
      throw new OpenRouterError(`OpenRouter models request failed: ${response.status}`, response.status, await safeJson(response));
    }

    const body = (await response.json()) as OpenRouterModelResponse;
    return (body.data ?? [])
      .filter((model) => model.id.endsWith(':free') || (model.pricing?.prompt === '0' && model.pricing?.completion === '0'))
      .filter((model) => {
        const input = model.architecture?.input_modalities ?? [];
        const output = model.architecture?.output_modalities ?? [];
        return input.includes('text') && output.length === 1 && output[0] === 'text';
      })
      .map((model) => ({
        id: model.id,
        name: model.name ?? model.id,
        contextLength: model.context_length,
      }))
      .sort((a, b) => a.id.localeCompare(b.id));
  }

  private async requestChat(
    model: string,
    messages: ChatMessage[],
    temperature: number,
    maxTokens: number,
    timeoutMs = 45_000,
  ): Promise<OpenRouterChatResponse> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        headers: this.headers(),
        signal: controller.signal,
        body: JSON.stringify({
          model,
          messages,
          temperature,
          max_tokens: maxTokens,
          provider: {
            allow_fallbacks: true,
          },
        }),
      });

      if (!response.ok) {
        throw new OpenRouterError(`OpenRouter chat request failed: ${response.status}`, response.status, await safeJson(response));
      }

      return (await response.json()) as OpenRouterChatResponse;
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') {
        throw new OpenRouterError('OpenRouter request timed out', 504);
      }
      throw error;
    } finally {
      clearTimeout(timeout);
    }
  }

  private headers(): Record<string, string> {
    return {
      Authorization: `Bearer ${this.apiKey}`,
      'Content-Type': 'application/json',
      'HTTP-Referer': this.siteUrl,
      'X-Title': this.appTitle,
    };
  }
}

async function safeJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return await response.text();
  }
}
