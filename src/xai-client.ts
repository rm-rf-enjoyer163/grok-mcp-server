import type { GrokServerConfig } from "./config.js";

export type FetchLike = typeof fetch;

export type ReasoningEffort = "low" | "medium" | "high" | "xhigh";

export interface XSearchToolConfig {
  type: "x_search";
  allowed_x_handles?: string[];
  excluded_x_handles?: string[];
  from_date?: string;
  to_date?: string;
  enable_image_understanding?: boolean;
  enable_video_understanding?: boolean;
}

export interface WebSearchToolConfig {
  type: "web_search";
  allowed_domains?: string[];
  excluded_domains?: string[];
  enable_image_understanding?: boolean;
}

export type ResponsesTool = XSearchToolConfig | WebSearchToolConfig;

export interface CreateResponseRequest {
  model: string;
  input: Array<{ role: "system" | "user" | "assistant"; content: string }>;
  tools?: ResponsesTool[];
  temperature?: number;
  max_output_tokens?: number;
  reasoning?: { effort: ReasoningEffort };
}

export interface CitationItem {
  url: string;
  title?: string;
}

export interface ParsedResponseResult {
  id: string;
  model: string;
  text: string;
  citations: CitationItem[];
  degraded: boolean;
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
    totalTokens?: number;
  };
}

export interface GenerateImageRequest {
  model: string;
  prompt: string;
  aspect_ratio?: string;
  resolution?: "1k" | "2k";
  quality?: "low" | "medium" | "auto";
  response_format?: "url" | "b64_json";
  n?: number;
}

export interface GeneratedImageItem {
  url?: string;
  b64_json?: string;
  revised_prompt?: string;
}

export interface GenerateImageResult {
  model: string;
  images: GeneratedImageItem[];
}

export interface ModelSummary {
  id: string;
  created?: number;
  owned_by?: string;
}

export class XaiApiError extends Error {
  readonly status: number;
  readonly code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = "XaiApiError";
    this.status = status;
    this.code = code;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function extractResponseData(raw: unknown, fallbackModel: string): ParsedResponseResult {
  if (!isRecord(raw)) {
    throw new XaiApiError("Unexpected empty response from xAI API.", 502);
  }

  const textParts: string[] = [];
  const citationMap = new Map<string, CitationItem>();

  const addCitation = (url: unknown, title?: unknown) => {
    if (typeof url !== "string" || !url.trim()) return;
    const cleanUrl = url.trim();
    const existing = citationMap.get(cleanUrl);
    const cleanTitle = typeof title === "string" && title.trim() ? title.trim() : undefined;
    if (!existing || (!existing.title && cleanTitle)) {
      citationMap.set(cleanUrl, { url: cleanUrl, title: cleanTitle });
    }
  };

  if (typeof raw.output_text === "string" && raw.output_text.trim()) {
    textParts.push(raw.output_text.trim());
  }

  if (Array.isArray(raw.output)) {
    for (const item of raw.output) {
      if (!isRecord(item)) continue;
      if (Array.isArray(item.content)) {
        for (const block of item.content) {
          if (!isRecord(block)) continue;
          if (
            textParts.length === 0 &&
            (block.type === "output_text" || block.type === "text") &&
            typeof block.text === "string" &&
            block.text.trim()
          ) {
            textParts.push(block.text.trim());
          }
          if (Array.isArray(block.annotations)) {
            for (const ann of block.annotations) {
              if (!isRecord(ann)) continue;
              addCitation(ann.url, ann.title);
              if (isRecord(ann.url_citation)) {
                addCitation(ann.url_citation.url, ann.url_citation.title);
              }
            }
          }
        }
      }
    }
  }

  // Fallback for OpenAI chat-style payload if proxied through a gateway
  if (textParts.length === 0 && Array.isArray(raw.choices) && raw.choices.length > 0) {
    const firstChoice = raw.choices[0];
    if (isRecord(firstChoice) && isRecord(firstChoice.message)) {
      if (typeof firstChoice.message.content === "string") {
        textParts.push(firstChoice.message.content.trim());
      }
    }
  }

  if (Array.isArray(raw.citations)) {
    for (const item of raw.citations) {
      if (typeof item === "string") {
        addCitation(item);
      } else if (isRecord(item)) {
        addCitation(item.url, item.title);
      }
    }
  }

  if (Array.isArray(raw.sources)) {
    for (const item of raw.sources) {
      if (typeof item === "string") {
        addCitation(item);
      } else if (isRecord(item)) {
        addCitation(item.url, item.title);
      }
    }
  }

  let usage: ParsedResponseResult["usage"];
  if (isRecord(raw.usage)) {
    usage = {
      inputTokens:
        typeof raw.usage.input_tokens === "number"
          ? raw.usage.input_tokens
          : typeof raw.usage.prompt_tokens === "number"
            ? raw.usage.prompt_tokens
            : undefined,
      outputTokens:
        typeof raw.usage.output_tokens === "number"
          ? raw.usage.output_tokens
          : typeof raw.usage.completion_tokens === "number"
            ? raw.usage.completion_tokens
            : undefined,
      totalTokens: typeof raw.usage.total_tokens === "number" ? raw.usage.total_tokens : undefined,
    };
  }

  return {
    id: typeof raw.id === "string" ? raw.id : "",
    model: typeof raw.model === "string" ? raw.model : fallbackModel,
    text: textParts.join("\n\n").trim(),
    citations: Array.from(citationMap.values()),
    degraded: raw.degraded === true,
    usage,
  };
}

export class XaiClient {
  private readonly config: GrokServerConfig;
  private readonly fetchFn: FetchLike;

  constructor(config: GrokServerConfig, fetchFn: FetchLike = fetch) {
    this.config = config;
    this.fetchFn = fetchFn;
  }

  private assertApiKey(): void {
    if (!this.config.apiKey) {
      throw new XaiApiError(
        "XAI_API_KEY is not set. Add XAI_API_KEY to your MCP server env configuration (get one at https://console.x.ai).",
        401,
        "missing_api_key"
      );
    }
  }

  private async requestJson(path: string, init: RequestInit): Promise<unknown> {
    this.assertApiKey();

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.config.timeoutMs);

    try {
      const response = await this.fetchFn(`${this.config.baseUrl}${path}`, {
        ...init,
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${this.config.apiKey}`,
          "Content-Type": "application/json",
          Accept: "application/json",
          ...(init.headers ?? {}),
        },
      });

      const rawText = await response.text();
      let parsed: unknown = undefined;
      if (rawText) {
        try {
          parsed = JSON.parse(rawText);
        } catch {
          parsed = { raw: rawText };
        }
      }

      if (!response.ok) {
        let detail = response.statusText || "Request failed";
        let code: string | undefined;

        if (isRecord(parsed)) {
          if (isRecord(parsed.error)) {
            if (typeof parsed.error.message === "string") detail = parsed.error.message;
            if (typeof parsed.error.code === "string") code = parsed.error.code;
          } else if (typeof parsed.message === "string") {
            detail = parsed.message;
          } else if (typeof parsed.error === "string") {
            detail = parsed.error;
          }
        }

        if (response.status === 401 || response.status === 403) {
          throw new XaiApiError(
            `xAI authentication failed (${response.status}): ${detail}. Check XAI_API_KEY and billing/credits at console.x.ai.`,
            response.status,
            code
          );
        }
        if (response.status === 429) {
          throw new XaiApiError(
            `xAI rate limit reached (429): ${detail}. Retry shortly or lower request frequency.`,
            429,
            code
          );
        }

        throw new XaiApiError(`xAI API error (${response.status}): ${detail}`, response.status, code);
      }

      return parsed;
    } catch (err) {
      if (err instanceof XaiApiError) throw err;
      if (err instanceof Error && err.name === "AbortError") {
        throw new XaiApiError(
          `xAI request timed out after ${this.config.timeoutMs}ms. Increase XAI_TIMEOUT_MS if needed.`,
          408,
          "timeout"
        );
      }
      const message = err instanceof Error ? err.message : String(err);
      throw new XaiApiError(`Network error calling xAI API: ${message}`, 503, "network_error");
    } finally {
      clearTimeout(timer);
    }
  }

  async createResponse(req: CreateResponseRequest): Promise<ParsedResponseResult> {
    const body: Record<string, unknown> = {
      model: req.model,
      input: req.input,
    };

    if (req.tools && req.tools.length > 0) body.tools = req.tools;
    if (req.temperature !== undefined) body.temperature = req.temperature;
    if (req.max_output_tokens !== undefined) body.max_output_tokens = req.max_output_tokens;
    if (req.reasoning) body.reasoning = req.reasoning;

    const raw = await this.requestJson("/responses", {
      method: "POST",
      body: JSON.stringify(body),
    });

    return extractResponseData(raw, req.model);
  }

  async generateImage(req: GenerateImageRequest): Promise<GenerateImageResult> {
    const body: Record<string, unknown> = {
      model: req.model,
      prompt: req.prompt,
      n: req.n ?? 1,
      response_format: req.response_format ?? "url",
    };

    if (req.aspect_ratio) body.aspect_ratio = req.aspect_ratio;
    if (req.resolution) body.resolution = req.resolution;
    if (req.quality) body.quality = req.quality;

    const raw = await this.requestJson("/images/generations", {
      method: "POST",
      body: JSON.stringify(body),
    });

    if (!isRecord(raw) || !Array.isArray(raw.data)) {
      throw new XaiApiError("Unexpected image generation response from xAI API.", 502);
    }

    const images: GeneratedImageItem[] = raw.data.filter(isRecord).map((entry) => ({
      url: typeof entry.url === "string" ? entry.url : undefined,
      b64_json: typeof entry.b64_json === "string" ? entry.b64_json : undefined,
      revised_prompt: typeof entry.revised_prompt === "string" ? entry.revised_prompt : undefined,
    }));

    return { model: req.model, images };
  }

  async listModels(): Promise<ModelSummary[]> {
    const raw = await this.requestJson("/models", { method: "GET" });
    if (!isRecord(raw) || !Array.isArray(raw.data)) {
      throw new XaiApiError("Unexpected models list response from xAI API.", 502);
    }

    return raw.data
      .filter(isRecord)
      .filter((m) => typeof m.id === "string")
      .map((m) => ({
        id: m.id as string,
        created: typeof m.created === "number" ? m.created : undefined,
        owned_by: typeof m.owned_by === "string" ? m.owned_by : undefined,
      }))
      .sort((a, b) => a.id.localeCompare(b.id));
  }
}
