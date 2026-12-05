import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { loadConfig } from "../config.js";
import { createGrokMcpServer } from "../server.js";
import { normalizeHandles } from "../tools.js";
import { extractResponseData, XaiApiError, XaiClient, type FetchLike } from "../xai-client.js";

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

test("normalizeHandles strips leading @, trims whitespace, and deduplicates", () => {
  assert.deepEqual(normalizeHandles(["@xai", " grok ", "@@xai", ""]), ["xai", "grok"]);
  assert.equal(normalizeHandles([]), undefined);
  assert.equal(normalizeHandles(undefined), undefined);
});

test("extractResponseData parses output_text, nested annotations, and deduplicates citations", () => {
  const parsed = extractResponseData(
    {
      id: "resp_123",
      model: "grok-4.7",
      output: [
        {
          type: "message",
          content: [
            {
              type: "output_text",
              text: "xAI released Grok 4.7 with native x_search.",
              annotations: [
                {
                  type: "url_citation",
                  url: "https://x.com/xai/status/1",
                  title: "xAI Announcement",
                },
              ],
            },
          ],
        },
      ],
      citations: ["https://x.com/xai/status/1", "https://docs.x.ai/docs/overview"],
      usage: { input_tokens: 120, output_tokens: 45, total_tokens: 165 },
    },
    "grok-4.7"
  );

  assert.equal(parsed.id, "resp_123");
  assert.equal(parsed.text, "xAI released Grok 4.7 with native x_search.");
  assert.equal(parsed.citations.length, 2);
  assert.equal(parsed.citations[0].title, "xAI Announcement");
  assert.equal(parsed.usage?.totalTokens, 165);
});

test("XaiClient surfaces clear errors for missing key, 401, and 429", async () => {
  const noKeyClient = new XaiClient(loadConfig({}));
  await assert.rejects(
    () => noKeyClient.listModels(),
    (err: unknown) => err instanceof XaiApiError && err.status === 401 && err.code === "missing_api_key"
  );

  const rateLimitedFetch: FetchLike = async () =>
    makeJsonResponse({ error: { message: "Too many requests", code: "rate_limit" } }, 429);

  const client = new XaiClient(loadConfig({ XAI_API_KEY: "xai-test" }), rateLimitedFetch);
  await assert.rejects(
    () => client.listModels(),
    (err: unknown) => err instanceof XaiApiError && err.status === 429
  );
});

test("MCP server registers tools/resources/prompts and executes mocked tool calls end-to-end", async () => {
  const capturedRequests: Array<{ url: string; body?: Record<string, unknown> }> = [];
  const tinyPngBase64 =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

  const mockFetch: FetchLike = async (input, init) => {
    const url = String(input);
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
    capturedRequests.push({ url, body });

    if (url.endsWith("/responses")) {
      return makeJsonResponse({
        id: "resp_test",
        model: body?.model ?? "grok-4.7",
        output_text: "Mocked Grok synthesis with verified references.",
        citations: [{ url: "https://x.com/xai/status/42", title: "xAI post" }],
        usage: { total_tokens: 99 },
      });
    }

    if (url.endsWith("/images/generations")) {
      return makeJsonResponse({
        data: [
          {
            b64_json: tinyPngBase64,
            revised_prompt: "Minimal obsidian studio lighting render",
          },
        ],
      });
    }

    if (url.endsWith("/models")) {
      return makeJsonResponse({
        data: [
          { id: "grok-4.7", owned_by: "xai" },
          { id: "grok-imagine-image-2.0", owned_by: "xai" },
        ],
      });
    }

    return makeJsonResponse({ error: "Not found" }, 404);
  };

  const config = loadConfig({
    XAI_API_KEY: "xai-test-key",
    XAI_BASE_URL: "https://api.x.ai/v1",
  });
  const server = createGrokMcpServer(config, new XaiClient(config, mockFetch));
  const client = new Client({ name: "test-client", version: "1.0.0" });

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

  try {
    // 1. Verify tools list
    const tools = await client.listTools();
    const names = tools.tools.map((t) => t.name).sort();
    assert.deepEqual(names, [
      "grok_ask",
      "grok_code_review",
      "grok_imagine",
      "grok_list_models",
      "grok_web_search",
      "grok_x_search",
    ]);

    // 2. Verify resource grok://config redacts secret key
    const configRes = await client.readResource({ uri: "grok://config" });
    const firstContent = configRes.contents[0];
    assert.ok("text" in firstContent && typeof firstContent.text === "string");
    const parsedConfig = JSON.parse(firstContent.text);
    assert.equal(parsedConfig.apiKeyConfigured, true);
    assert.equal(parsedConfig.apiKey, undefined);

    // 3. Verify grok_x_search normalizes handles and rejects mutual exclusion
    const xRes = await client.callTool({
      name: "grok_x_search",
      arguments: {
        query: "Latest xAI Responses API updates",
        allowed_x_handles: ["@xai", "grok"],
        from_date: "2026-01-01",
      },
    });
    assert.equal(xRes.isError, undefined);
    const xText = (xRes.content as Array<{ type: string; text: string }>)[0].text;
    assert.match(xText, /Mocked Grok synthesis/);
    assert.match(xText, /https:\/\/x\.com\/xai\/status\/42/);

    const lastXReq = capturedRequests.at(-1)?.body;
    assert.deepEqual((lastXReq?.tools as Array<Record<string, unknown>>)[0].allowed_x_handles, [
      "xai",
      "grok",
    ]);

    const invalidXRes = await client.callTool({
      name: "grok_x_search",
      arguments: {
        query: "Conflicting filters",
        allowed_x_handles: ["xai"],
        excluded_x_handles: ["spam"],
      },
    });
    assert.equal(invalidXRes.isError, true);

    // 4. Verify grok_imagine saves base64 image locally when save_to is passed
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "grok-mcp-test-"));
    try {
      const saveTarget = path.join(tempDir, "assets", "hero.png");
      const imgRes = await client.callTool({
        name: "grok_imagine",
        arguments: {
          prompt: "Minimal obsidian hardware render",
          aspect_ratio: "16:9",
          resolution: "2k",
          save_to: saveTarget,
        },
      });
      assert.equal(imgRes.isError, undefined);
      const savedBytes = await readFile(saveTarget);
      assert.equal(savedBytes.subarray(0, 4).toString("hex"), "89504e47");
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }

    // 5. Verify grok_list_models filter works
    const modelsRes = await client.callTool({
      name: "grok_list_models",
      arguments: { filter: "imagine" },
    });
    const modelsText = (modelsRes.content as Array<{ type: string; text: string }>)[0].text;
    assert.match(modelsText, /grok-imagine-image-2\.0/);
    assert.doesNotMatch(modelsText, /grok-4\.7/);
  } finally {
    await client.close();
    await server.close();
  }
});
