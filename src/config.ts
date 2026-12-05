export interface GrokServerConfig {
  apiKey: string;
  baseUrl: string;
  defaultModel: string;
  reasoningModel: string;
  imageModel: string;
  timeoutMs: number;
}

export const SERVER_NAME = "grok-mcp-server";
export const SERVER_VERSION = "1.0.0";

const DEFAULT_BASE_URL = "https://api.x.ai/v1";
const DEFAULT_MODEL = "grok-4.7";
const DEFAULT_REASONING_MODEL = "grok-420-reasoning";
const DEFAULT_IMAGE_MODEL = "grok-imagine-image-2.0";
const DEFAULT_TIMEOUT_MS = 90_000;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): GrokServerConfig {
  const rawTimeout = env.XAI_TIMEOUT_MS ? Number(env.XAI_TIMEOUT_MS) : DEFAULT_TIMEOUT_MS;
  const timeoutMs =
    Number.isFinite(rawTimeout) && rawTimeout >= 5_000 && rawTimeout <= 600_000
      ? rawTimeout
      : DEFAULT_TIMEOUT_MS;

  const baseUrl = (env.XAI_BASE_URL?.trim() || DEFAULT_BASE_URL).replace(/\/+$/, "");

  return {
    apiKey: env.XAI_API_KEY?.trim() || "",
    baseUrl,
    defaultModel: env.XAI_DEFAULT_MODEL?.trim() || DEFAULT_MODEL,
    reasoningModel: env.XAI_REASONING_MODEL?.trim() || DEFAULT_REASONING_MODEL,
    imageModel: env.XAI_IMAGE_MODEL?.trim() || DEFAULT_IMAGE_MODEL,
    timeoutMs,
  };
}

export function getPublicConfig(config: GrokServerConfig) {
  return {
    server: SERVER_NAME,
    version: SERVER_VERSION,
    baseUrl: config.baseUrl,
    defaultModel: config.defaultModel,
    reasoningModel: config.reasoningModel,
    imageModel: config.imageModel,
    timeoutMs: config.timeoutMs,
    apiKeyConfigured: config.apiKey.length > 0,
  };
}
