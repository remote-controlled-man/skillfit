import type { Executor, ExecutorDescriptor, ExecutorResult, TokenUsage } from "../contracts.js";
import { ExecutorFailure } from "../contracts.js";
import { observedModelIdentity } from "../observation/model-identity.js";
import { currentSignal as evaluationSignal } from "../../shared/cancellation.js";

export interface ApiExecutorOptions {
  apiKey?: string;
  model?: string;
  baseUrl?: string;
  format?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

type ApiFormat = "chat-completions" | "responses";

interface ApiResponse {
  choices?: Array<{ message?: { content?: unknown } }>;
  output?: Array<{
    type?: unknown;
    role?: unknown;
    phase?: unknown;
    content?: Array<{ type?: unknown; text?: unknown }>;
  }>;
  status?: unknown;
  usage?: {
    prompt_tokens?: unknown;
    completion_tokens?: unknown;
    prompt_tokens_details?: unknown;
    input_tokens?: unknown;
    output_tokens?: unknown;
    input_tokens_details?: unknown;
  };
}

function tokenCount(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function tokenUsage(usage: ApiResponse["usage"], format: ApiFormat): TokenUsage | undefined {
  if (!usage || typeof usage !== "object") return undefined;
  const responses = format === "responses";
  const input = tokenCount(responses ? usage.input_tokens : usage.prompt_tokens);
  const output = tokenCount(responses ? usage.output_tokens : usage.completion_tokens);
  const details = responses ? usage.input_tokens_details : usage.prompt_tokens_details;
  const cached =
    details && typeof details === "object" && !Array.isArray(details)
      ? tokenCount((details as { cached_tokens?: unknown }).cached_tokens)
      : undefined;
  const cachedInput =
    input !== undefined &&
    Number.isSafeInteger(input) &&
    cached !== undefined &&
    Number.isSafeInteger(cached) &&
    cached <= input
      ? cached
      : undefined;
  if (input === undefined && output === undefined) return undefined;
  return {
    ...(input !== undefined ? { input } : {}),
    ...(output !== undefined ? { output } : {}),
    ...(cachedInput !== undefined ? { cachedInput } : {}),
  };
}

function parseApiResponse(body: string): { parsed: boolean; data?: ApiResponse } {
  try {
    const value: unknown = JSON.parse(body);
    return value && typeof value === "object" && !Array.isArray(value)
      ? { parsed: true, data: value as ApiResponse }
      : { parsed: true };
  } catch {
    return { parsed: false };
  }
}

function responseText(data: ApiResponse | undefined, format: ApiFormat): string | undefined {
  if (format === "chat-completions") {
    const content = data?.choices?.[0]?.message?.content;
    return typeof content === "string" ? content : undefined;
  }
  if (!Array.isArray(data?.output)) return undefined;
  const text: string[] = [];
  for (const item of data.output) {
    if (item?.type !== "message" || item.role !== "assistant" || !Array.isArray(item.content))
      continue;
    if (item.phase === "commentary") continue;
    for (const part of item.content) {
      if (part?.type === "output_text" && typeof part.text === "string") text.push(part.text);
    }
  }
  return text.length > 0 ? text.join("") : undefined;
}

export const DEFAULT_API_TIMEOUT_MS = 2 * 60 * 1000;

export class ApiExecutor implements Executor {
  private readonly apiKey: string;
  private readonly model: string;
  private readonly baseUrl: string;
  private readonly format: ApiFormat;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: ApiExecutorOptions = {}) {
    const format = options.format ?? "chat-completions";
    if (format !== "chat-completions" && format !== "responses") {
      throw new Error(
        "Unknown API format. Set SKILLFIT_API_FORMAT to chat-completions or responses.",
      );
    }
    if (!options.apiKey) {
      throw new Error(
        "ApiExecutor requires an API key. Set SKILLFIT_API_KEY (or OPENAI_API_KEY), or pass --agent to drive an agent CLI instead.",
      );
    }
    this.apiKey = options.apiKey;
    this.model = options.model ?? "gpt-4o";
    this.baseUrl = (options.baseUrl ?? "https://api.openai.com/v1").replace(/\/+$/, "");
    this.format = format;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_API_TIMEOUT_MS;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  static fromEnv(
    env: NodeJS.ProcessEnv = process.env,
    options: Pick<ApiExecutorOptions, "timeoutMs" | "fetchImpl"> = {},
  ): ApiExecutor {
    return new ApiExecutor({
      ...options,
      apiKey: env["SKILLFIT_API_KEY"] ?? env["OPENAI_API_KEY"],
      model: env["SKILLFIT_API_MODEL"],
      baseUrl: env["SKILLFIT_API_BASE_URL"],
      format: env["SKILLFIT_API_FORMAT"],
    });
  }

  describe(): ExecutorDescriptor {
    return {
      kind: "api",
      model: this.model,
      detail: this.format === "responses" ? `${this.baseUrl}/responses` : this.baseUrl,
      sampling: null,
      modelIntent: { schemaVersion: 1, configured: this.model, requested: this.model },
    };
  }

  async run(prompt: string, _workdir?: string): Promise<ExecutorResult> {
    const interrupted = evaluationSignal();
    interrupted?.throwIfAborted();
    const responses = this.format === "responses";
    const request = responses
      ? { model: this.model, input: prompt, store: false }
      : { model: this.model, messages: [{ role: "user", content: prompt }] };
    const endpoint = responses ? "responses" : "chat/completions";
    const response = await this.fetchImpl(`${this.baseUrl}/${endpoint}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify(request),
      signal: interrupted
        ? AbortSignal.any([interrupted, AbortSignal.timeout(this.timeoutMs)])
        : AbortSignal.timeout(this.timeoutMs),
    });
    let body = "";
    try {
      if (response.body) {
        const reader = response.body.getReader(),
          decoder = new TextDecoder();
        try {
          for (;;) {
            const chunk = await reader.read();
            if (chunk.done) break;
            body += decoder.decode(chunk.value, { stream: true });
          }
          body += decoder.decode();
        } finally {
          reader.releaseLock();
        }
      } else body = await response.text();
    } catch (error) {
      const { data: partial } = parseApiResponse(body);
      throw new ExecutorFailure(
        `API response body could not be completed: ${(error as Error).message}`,
        {
          output: responseText(partial, this.format) ?? "",
          rawOutput: body,
          modelIdentity: observedModelIdentity(body, this.describe().modelIntent, "api"),
          tokens: tokenUsage(partial?.usage, this.format),
          usageStatus: "partial",
        },
      );
    }
    const { parsed, data } = parseApiResponse(body);
    const content = responseText(data, this.format);
    const tokens = tokenUsage(data?.usage, this.format);
    const failure = (message: string) =>
      new ExecutorFailure(message, {
        modelIdentity: observedModelIdentity(body, this.describe().modelIntent, "api"),
        output: content ?? "",
        rawOutput: body,
        ...(tokens ? { tokens, usageStatus: "final" as const } : {}),
      });
    if (!response.ok)
      throw failure(`API request failed with status ${response.status}: ${body.slice(0, 300)}`);
    if (!parsed) throw failure("API response was not valid JSON");
    if (responses && typeof data?.status === "string" && data.status !== "completed") {
      throw failure(`Responses API did not complete: ${data.status}`);
    }
    if (content === undefined) {
      throw failure(
        responses
          ? "API response did not contain assistant output_text"
          : "API response did not contain choices[0].message.content",
      );
    }
    return {
      output: content,
      rawOutput: body,
      modelIdentity: observedModelIdentity(body, this.describe().modelIntent, "api"),
      ...(tokens ? { tokens } : {}),
    };
  }
}
