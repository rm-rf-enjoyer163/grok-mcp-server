import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { getPublicConfig, type GrokServerConfig } from "./config.js";
import {
  XaiApiError,
  type ParsedResponseResult,
  type ResponsesTool,
  type XaiClient,
} from "./xai-client.js";

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function normalizeHandles(handles?: string[]): string[] | undefined {
  if (!handles || handles.length === 0) return undefined;
  const cleaned = Array.from(
    new Set(
      handles
        .map((h) => h.trim().replace(/^@+/, ""))
        .filter((h) => h.length > 0)
    )
  );
  return cleaned.length > 0 ? cleaned : undefined;
}

export function formatParsedResponse(result: ParsedResponseResult): string {
  const sections: string[] = [];

  sections.push(result.text || "(Model returned an empty text response.)");

  if (result.degraded) {
    sections.push(
      "\n> Note: xAI returned a degraded response (live search filters matched no citations; verify claims before relying on them)."
    );
  }

  if (result.citations.length > 0) {
    const citationLines = result.citations.map((c, idx) =>
      c.title ? `${idx + 1}. [${c.title}](${c.url})` : `${idx + 1}. ${c.url}`
    );
    sections.push(`\n### Sources\n${citationLines.join("\n")}`);
  }

  const metaParts: string[] = [`model: ${result.model}`];
  if (result.usage?.totalTokens !== undefined) {
    metaParts.push(`tokens: ${result.usage.totalTokens}`);
  } else if (
    result.usage?.inputTokens !== undefined &&
    result.usage?.outputTokens !== undefined
  ) {
    metaParts.push(`tokens: ${result.usage.inputTokens} in / ${result.usage.outputTokens} out`);
  }
  sections.push(`\n---\n_${metaParts.join(" · ")}_`);

  return sections.join("\n");
}

function formatToolError(err: unknown) {
  const message =
    err instanceof XaiApiError
      ? err.message
      : err instanceof Error
        ? err.message
        : String(err);

  return {
    isError: true,
    content: [{ type: "text" as const, text: `Error: ${message}` }],
  };
}

function buildSavePath(basePath: string, index: number, total: number): string {
  const resolved = path.resolve(basePath);
  if (total <= 1) return resolved;
  const parsed = path.parse(resolved);
  const ext = parsed.ext || ".png";
  return path.join(parsed.dir, `${parsed.name}-${index + 1}${ext}`);
}

export function registerGrokCapabilities(
  server: McpServer,
  config: GrokServerConfig,
  client: XaiClient
): void {
  // -------------------------------------------------------------------------
  // 1. grok_ask — General Responses API query with optional live search tools
  // -------------------------------------------------------------------------
  server.registerTool(
    "grok_ask",
    {
      title: "Ask Grok",
      description:
        "Send a prompt to xAI Grok via the Responses API (/v1/responses). Supports reasoning effort levels and optional built-in web_search / x_search tools.",
      inputSchema: {
        prompt: z.string().min(1).describe("The question or task for Grok."),
        system_prompt: z
          .string()
          .optional()
          .describe("Optional system instructions to guide tone or output format."),
        model: z
          .string()
          .optional()
          .describe(`xAI model ID override (default: ${config.defaultModel}).`),
        reasoning_effort: z
          .enum(["low", "medium", "high", "xhigh"])
          .optional()
          .describe("Optional reasoning effort for reasoning-capable Grok models."),
        web_search: z
          .boolean()
          .optional()
          .describe("Enable xAI's server-side live web search tool."),
        x_search: z
          .boolean()
          .optional()
          .describe("Enable xAI's server-side live X (Twitter) search tool."),
        temperature: z.number().min(0).max(2).optional().describe("Sampling temperature (0–2)."),
        max_output_tokens: z
          .number()
          .int()
          .min(64)
          .max(64000)
          .optional()
          .describe("Maximum output tokens."),
      },
    },
    async (args) => {
      try {
        const input: Array<{ role: "system" | "user"; content: string }> = [];
        if (args.system_prompt?.trim()) {
          input.push({ role: "system", content: args.system_prompt.trim() });
        }
        input.push({ role: "user", content: args.prompt });

        const tools: ResponsesTool[] = [];
        if (args.web_search) tools.push({ type: "web_search" });
        if (args.x_search) tools.push({ type: "x_search" });

        const result = await client.createResponse({
          model: args.model?.trim() || config.defaultModel,
          input,
          tools: tools.length > 0 ? tools : undefined,
          temperature: args.temperature,
          max_output_tokens: args.max_output_tokens,
          reasoning: args.reasoning_effort ? { effort: args.reasoning_effort } : undefined,
        });

        return {
          content: [{ type: "text", text: formatParsedResponse(result) }],
        };
      } catch (err) {
        return formatToolError(err);
      }
    }
  );

  // -------------------------------------------------------------------------
  // 2. grok_x_search — Dedicated real-time X (Twitter) search with filters
  // -------------------------------------------------------------------------
  server.registerTool(
    "grok_x_search",
    {
      title: "Grok X Search",
      description:
        "Search live posts and threads on X (Twitter) using xAI's native x_search server-side tool. Supports handle allow/deny filters, date ranges, and media understanding.",
      inputSchema: {
        query: z.string().min(1).describe("What to look up or summarize from X."),
        allowed_x_handles: z
          .array(z.string().min(1))
          .max(20)
          .optional()
          .describe("Whitelist of X handles (max 20, with or without '@'). Cannot be combined with excluded_x_handles."),
        excluded_x_handles: z
          .array(z.string().min(1))
          .max(20)
          .optional()
          .describe("Blacklist of X handles (max 20, with or without '@'). Cannot be combined with allowed_x_handles."),
        from_date: z
          .string()
          .regex(ISO_DATE_RE, "Expected YYYY-MM-DD")
          .optional()
          .describe("Inclusive start date filter (YYYY-MM-DD)."),
        to_date: z
          .string()
          .regex(ISO_DATE_RE, "Expected YYYY-MM-DD")
          .optional()
          .describe("Inclusive end date filter (YYYY-MM-DD)."),
        enable_image_understanding: z
          .boolean()
          .optional()
          .describe("Analyze images attached to matching X posts."),
        enable_video_understanding: z
          .boolean()
          .optional()
          .describe("Analyze videos attached to matching X posts."),
        model: z.string().optional().describe(`xAI model ID override (default: ${config.defaultModel}).`),
      },
    },
    async (args) => {
      try {
        const allowed = normalizeHandles(args.allowed_x_handles);
        const excluded = normalizeHandles(args.excluded_x_handles);

        if (allowed && excluded) {
          throw new XaiApiError(
            "allowed_x_handles and excluded_x_handles are mutually exclusive. Provide only one.",
            400,
            "invalid_handles_filter"
          );
        }

        if (args.from_date && args.to_date && args.from_date > args.to_date) {
          throw new XaiApiError(
            `from_date (${args.from_date}) cannot be later than to_date (${args.to_date}).`,
            400,
            "invalid_date_range"
          );
        }

        const result = await client.createResponse({
          model: args.model?.trim() || config.defaultModel,
          input: [
            {
              role: "system",
              content:
                "You are a concise research analyst. Use x_search to answer from real X posts, attribute key claims to handles/dates, and avoid speculation.",
            },
            { role: "user", content: args.query },
          ],
          tools: [
            {
              type: "x_search",
              allowed_x_handles: allowed,
              excluded_x_handles: excluded,
              from_date: args.from_date,
              to_date: args.to_date,
              enable_image_understanding: args.enable_image_understanding,
              enable_video_understanding: args.enable_video_understanding,
            },
          ],
        });

        return {
          content: [{ type: "text", text: formatParsedResponse(result) }],
        };
      } catch (err) {
        return formatToolError(err);
      }
    }
  );

  // -------------------------------------------------------------------------
  // 3. grok_web_search — Grounded real-time web research with citations
  // -------------------------------------------------------------------------
  server.registerTool(
    "grok_web_search",
    {
      title: "Grok Web Search",
      description:
        "Search the live web using xAI's native web_search server-side tool and return a concise, cited answer.",
      inputSchema: {
        query: z.string().min(1).describe("Web search query or technical question."),
        allowed_domains: z
          .array(z.string().min(1))
          .max(10)
          .optional()
          .describe("Optional domain allowlist (e.g. ['docs.x.ai', 'github.com'])."),
        excluded_domains: z
          .array(z.string().min(1))
          .max(10)
          .optional()
          .describe("Optional domain blocklist. Cannot be combined with allowed_domains."),
        enable_image_understanding: z
          .boolean()
          .optional()
          .describe("Inspect images encountered on web pages."),
        model: z.string().optional().describe(`xAI model ID override (default: ${config.defaultModel}).`),
      },
    },
    async (args) => {
      try {
        if (args.allowed_domains?.length && args.excluded_domains?.length) {
          throw new XaiApiError(
            "allowed_domains and excluded_domains are mutually exclusive.",
            400,
            "invalid_domains_filter"
          );
        }

        const result = await client.createResponse({
          model: args.model?.trim() || config.defaultModel,
          input: [
            {
              role: "system",
              content:
                "Answer concisely using live web_search results. Cite concrete versions, dates, and URLs whenever relevant.",
            },
            { role: "user", content: args.query },
          ],
          tools: [
            {
              type: "web_search",
              allowed_domains: args.allowed_domains,
              excluded_domains: args.excluded_domains,
              enable_image_understanding: args.enable_image_understanding,
            },
          ],
        });

        return {
          content: [{ type: "text", text: formatParsedResponse(result) }],
        };
      } catch (err) {
        return formatToolError(err);
      }
    }
  );

  // -------------------------------------------------------------------------
  // 4. grok_code_review — Second-opinion engineering review
  // -------------------------------------------------------------------------
  server.registerTool(
    "grok_code_review",
    {
      title: "Grok Code Review",
      description:
        "Get a focused second-opinion code or diff review from Grok, grouped by severity (Critical / Warning / Suggestion) with concrete fixes.",
      inputSchema: {
        code: z.string().min(1).describe("Source code or git diff to review."),
        language: z.string().optional().describe("Programming language (e.g. typescript, python, rust)."),
        focus: z
          .enum(["all", "bugs", "security", "performance", "architecture"])
          .optional()
          .describe("Review lens (default: all)."),
        context: z
          .string()
          .optional()
          .describe("Optional context: what this code does, runtime constraints, or known trade-offs."),
        use_reasoning_model: z
          .boolean()
          .optional()
          .describe(`Use the reasoning model (${config.reasoningModel}) instead of ${config.defaultModel}.`),
        reasoning_effort: z
          .enum(["low", "medium", "high", "xhigh"])
          .optional()
          .describe("Reasoning effort when using a reasoning model (default: medium)."),
      },
    },
    async (args) => {
      try {
        const focus = args.focus ?? "all";
        const useReasoning = args.use_reasoning_model ?? false;
        const model = useReasoning ? config.reasoningModel : config.defaultModel;

        const userPromptParts = [
          `Review focus: ${focus}`,
          args.language ? `Language: ${args.language}` : undefined,
          args.context ? `Context: ${args.context}` : undefined,
          `\`\`\`${args.language ?? ""}\n${args.code}\n\`\`\``,
        ].filter(Boolean);

        const result = await client.createResponse({
          model,
          input: [
            {
              role: "system",
              content:
                "You are a senior staff engineer doing a sharp, low-noise code review. Report only concrete issues grouped under Critical, Warning, and Suggestion. Include exact line references or minimal patch snippets. Skip style nitpicks unless they cause real bugs.",
            },
            { role: "user", content: userPromptParts.join("\n\n") },
          ],
          reasoning: useReasoning ? { effort: args.reasoning_effort ?? "medium" } : undefined,
        });

        return {
          content: [{ type: "text", text: formatParsedResponse(result) }],
        };
      } catch (err) {
        return formatToolError(err);
      }
    }
  );

  // -------------------------------------------------------------------------
  // 5. grok_imagine — Image generation via Grok Imagine 2.0 (+ local save)
  // -------------------------------------------------------------------------
  server.registerTool(
    "grok_imagine",
    {
      title: "Grok Imagine",
      description:
        "Generate images with xAI Grok Imagine (grok-imagine-image-2.0). Can return temporary URLs or save generated PNGs directly to disk via save_to for IDE asset workflows.",
      inputSchema: {
        prompt: z.string().min(1).describe("Visual description of the image to generate."),
        aspect_ratio: z
          .enum(["1:1", "16:9", "9:16", "3:2", "2:3", "4:3", "3:4"])
          .optional()
          .describe("Aspect ratio (default: 1:1)."),
        resolution: z
          .enum(["1k", "2k"])
          .optional()
          .describe("Target output resolution (1k or 2k)."),
        quality: z
          .enum(["low", "medium", "auto"])
          .optional()
          .describe("Rendering quality level."),
        n: z
          .number()
          .int()
          .min(1)
          .max(4)
          .optional()
          .describe("Number of images to generate (1–4, default: 1)."),
        save_to: z
          .string()
          .optional()
          .describe(
            "Optional file path to save the generated image locally (e.g. './assets/hero.png'). Switches response_format to b64_json automatically."
          ),
        model: z.string().optional().describe(`Image model override (default: ${config.imageModel}).`),
      },
    },
    async (args) => {
      try {
        const shouldSave = Boolean(args.save_to?.trim());
        const result = await client.generateImage({
          model: args.model?.trim() || config.imageModel,
          prompt: args.prompt,
          aspect_ratio: args.aspect_ratio,
          resolution: args.resolution,
          quality: args.quality,
          n: args.n ?? 1,
          response_format: shouldSave ? "b64_json" : "url",
        });

        const lines: string[] = [
          `Generated ${result.images.length} image(s) with \`${result.model}\`.`,
        ];
        const savedPaths: string[] = [];

        if (shouldSave && args.save_to) {
          for (let i = 0; i < result.images.length; i++) {
            const img = result.images[i];
            if (!img.b64_json) continue;
            const targetPath = buildSavePath(args.save_to.trim(), i, result.images.length);
            await mkdir(path.dirname(targetPath), { recursive: true });
            const buffer = Buffer.from(img.b64_json, "base64");
            await writeFile(targetPath, buffer);
            savedPaths.push(targetPath);
            lines.push(`- Saved: \`${targetPath}\` (${Math.round(buffer.byteLength / 1024)} KB)`);
          }
        } else {
          for (let i = 0; i < result.images.length; i++) {
            const img = result.images[i];
            if (img.url) {
              lines.push(`- Image ${i + 1}: ${img.url}`);
            }
          }
          lines.push("\n_Note: xAI image URLs are temporary (~24h). Pass `save_to` to persist locally._");
        }

        const firstRevised = result.images.find((i) => i.revised_prompt)?.revised_prompt;
        if (firstRevised) {
          lines.push(`\nRevised prompt: ${firstRevised}`);
        }

        return {
          content: [{ type: "text", text: lines.join("\n") }],
        };
      } catch (err) {
        return formatToolError(err);
      }
    }
  );

  // -------------------------------------------------------------------------
  // 6. grok_list_models — Inspect live xAI models
  // -------------------------------------------------------------------------
  server.registerTool(
    "grok_list_models",
    {
      title: "List xAI Models",
      description: "Fetch the live list of models available to your xAI API key from GET /v1/models.",
      inputSchema: {
        filter: z
          .string()
          .optional()
          .describe("Optional case-insensitive substring filter (e.g. 'grok-4', 'imagine')."),
      },
    },
    async (args) => {
      try {
        const models = await client.listModels();
        const needle = args.filter?.trim().toLowerCase();
        const filtered = needle
          ? models.filter((m) => m.id.toLowerCase().includes(needle))
          : models;

        if (filtered.length === 0) {
          return {
            content: [
              {
                type: "text",
                text: needle
                  ? `No xAI models matched filter "${args.filter}".`
                  : "No models returned by xAI API.",
              },
            ],
          };
        }

        const lines = filtered.map((m) => {
          const owner = m.owned_by ? ` (${m.owned_by})` : "";
          return `- \`${m.id}\`${owner}`;
        });

        return {
          content: [
            {
              type: "text",
              text: `Available xAI models (${filtered.length}):\n${lines.join("\n")}`,
            },
          ],
        };
      } catch (err) {
        return formatToolError(err);
      }
    }
  );

  // -------------------------------------------------------------------------
  // MCP Resource: grok://config
  // -------------------------------------------------------------------------
  server.registerResource(
    "config",
    "grok://config",
    {
      title: "Grok MCP Configuration",
      description: "Active non-secret runtime configuration for grok-mcp-server.",
      mimeType: "application/json",
    },
    async () => ({
      contents: [
        {
          uri: "grok://config",
          mimeType: "application/json",
          text: JSON.stringify(getPublicConfig(config), null, 2),
        },
      ],
    })
  );

  // -------------------------------------------------------------------------
  // MCP Prompts: quick workflows for MCP clients
  // -------------------------------------------------------------------------
  server.registerPrompt(
    "x-pulse-check",
    {
      title: "X Pulse Check",
      description: "Summarize what developers on X are saying about a library, API, or release.",
      argsSchema: {
        topic: z.string().describe("Library, framework, or API to check on X."),
        from_date: z.string().optional().describe("Optional YYYY-MM-DD start date."),
      },
    },
    async ({ topic, from_date }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: `Use grok_x_search to check recent developer sentiment, breaking changes, and common pitfalls around "${topic}"${from_date ? ` since ${from_date}` : ""}. Return a brief bulleted summary with links to key posts.`,
          },
        },
      ],
    })
  );

  server.registerPrompt(
    "review-diff",
    {
      title: "Second-Opinion Diff Review",
      description: "Run a high-signal bug and security review on a diff using Grok.",
      argsSchema: {
        diff: z.string().describe("Git diff or code snippet to review."),
        language: z.string().optional().describe("Primary language of the diff."),
      },
    },
    async ({ diff, language }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: `Call grok_code_review with focus="all"${language ? ` and language="${language}"` : ""} on the following diff, then summarize the highest-priority fixes:\n\n\`\`\`diff\n${diff}\n\`\`\``,
          },
        },
      ],
    })
  );
}
