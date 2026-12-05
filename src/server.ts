import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { SERVER_NAME, SERVER_VERSION, type GrokServerConfig } from "./config.js";
import { registerGrokCapabilities } from "./tools.js";
import { XaiClient } from "./xai-client.js";

export function createGrokMcpServer(
  config: GrokServerConfig,
  client: XaiClient = new XaiClient(config)
): McpServer {
  const server = new McpServer({
    name: SERVER_NAME,
    version: SERVER_VERSION,
  });

  registerGrokCapabilities(server, config, client);
  return server;
}
