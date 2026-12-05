#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { loadConfig, SERVER_NAME, SERVER_VERSION } from "./config.js";
import { createGrokMcpServer } from "./server.js";

async function main(): Promise<void> {
  const config = loadConfig(process.env);
  const server = createGrokMcpServer(config);
  const transport = new StdioServerTransport();

  if (!config.apiKey) {
    process.stderr.write(
      `[${SERVER_NAME}] Warning: XAI_API_KEY is not set. Tool calls will fail until configured.\n`
    );
  }

  await server.connect(transport);
  process.stderr.write(
    `[${SERVER_NAME}] v${SERVER_VERSION} listening on stdio (base=${config.baseUrl}, model=${config.defaultModel})\n`
  );

  const shutdown = async () => {
    try {
      await server.close();
    } finally {
      process.exit(0);
    }
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err) => {
  process.stderr.write(`[${SERVER_NAME}] Fatal startup error: ${err instanceof Error ? err.stack ?? err.message : String(err)}\n`);
  process.exit(1);
});
