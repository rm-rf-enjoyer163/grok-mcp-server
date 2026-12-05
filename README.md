# grok-mcp-server

[![CI](https://github.com/rm-rf-enjoyer163/grok-mcp-server/actions/workflows/ci.yml/badge.svg)](https://github.com/rm-rf-enjoyer163/grok-mcp-server/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/rm-rf-enjoyer163/grok-mcp-server?color=111111&label=release)](https://github.com/rm-rf-enjoyer163/grok-mcp-server/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-111111.svg)](LICENSE)

A lightweight [Model Context Protocol (MCP)](https://modelcontextprotocol.io) server for **xAI Grok**, built on xAI's `/v1/responses` API and `grok-imagine-image-2.0`.

Plug it into Cursor, Claude Desktop, VS Code, or any MCP-compatible coding agent to run live X/Web searches, get second-opinion code reviews, and generate local image assets directly from your editor.

![grok-mcp-server demo](docs/demo.gif)

## Features

- **Native `/v1/responses` integration** — uses xAI's Responses API with built-in server-side `x_search` and `web_search` tools, citation extraction, and reasoning effort controls (`low` / `medium` / `high` / `xhigh`).
- **Local asset workflow for Grok Imagine** — `grok_imagine` calls `grok-imagine-image-2.0` and can save generated PNGs straight to a project path (`save_to`) instead of expiring 24h URLs.
- **Minimal footprint** — TypeScript, native `fetch`, only `@modelcontextprotocol/sdk` and `zod` at runtime.
- **Regional endpoint support** — switch to `https://us.api.x.ai/v1` via `XAI_BASE_URL` when needed.

## Tools

| Tool | Endpoint | Description |
| --- | --- | --- |
| `grok_ask` | `POST /v1/responses` | General prompt with optional `reasoning_effort`, `web_search`, and `x_search`. |
| `grok_x_search` | `POST /v1/responses` | Live X (Twitter) search with `allowed_x_handles` / `excluded_x_handles`, `from_date` / `to_date`, and media understanding flags. |
| `grok_web_search` | `POST /v1/responses` | Grounded live web search with optional domain allow/deny filters and citations. |
| `grok_code_review` | `POST /v1/responses` | Severity-grouped (`Critical` / `Warning` / `Suggestion`) second-opinion code or diff review, optionally using `grok-420-reasoning`. |
| `grok_imagine` | `POST /v1/images/generations` | Generate images with `grok-imagine-image-2.0` (`aspect_ratio`, `resolution`, `quality`, batch `n`, optional local `save_to`). |
| `grok_list_models` | `GET /v1/models` | Inspect models currently enabled on your xAI API key. |

### Resources & Prompts

- **Resource `grok://config`** — returns active non-secret runtime settings (base URL, default models, key presence flag).
- **Prompt `x-pulse-check`** — quick developer sentiment and breaking-changes sweep on X for any library or API.
- **Prompt `review-diff`** — structured second-opinion review template for git diffs.

## Quick Start

### Prerequisites

- Node.js `>= 20`
- An xAI API key from [console.x.ai](https://console.x.ai)

### Run via `npx` (no clone required)

Add this directly to your MCP config file (`.cursor/mcp.json`, `claude_desktop_config.json`, or VS Code MCP settings):

```json
{
  "mcpServers": {
    "grok": {
      "command": "npx",
      "args": ["-y", "github:rm-rf-enjoyer163/grok-mcp-server"],
      "env": {
        "XAI_API_KEY": "xai-your-api-key"
      }
    }
  }
}
```

### Or build from source

```bash
git clone https://github.com/rm-rf-enjoyer163/grok-mcp-server.git
cd grok-mcp-server
npm install
npm run build
```

Then point your MCP client to `dist/index.js`:

```json
{
  "mcpServers": {
    "grok": {
      "command": "node",
      "args": ["/absolute/path/to/grok-mcp-server/dist/index.js"],
      "env": {
        "XAI_API_KEY": "xai-your-api-key"
      }
    }
  }
}
```

## Configuration

| Variable | Default | Notes |
| --- | --- | --- |
| `XAI_API_KEY` | *(required)* | API key from `console.x.ai`. |
| `XAI_BASE_URL` | `https://api.x.ai/v1` | Set to `https://us.api.x.ai/v1` for US regional routing. |
| `XAI_DEFAULT_MODEL` | `grok-4.7` | Default model for `grok_ask`, `grok_x_search`, `grok_web_search`, and `grok_code_review`. |
| `XAI_REASONING_MODEL` | `grok-420-reasoning` | Used when `grok_code_review` is called with `use_reasoning_model: true`. |
| `XAI_IMAGE_MODEL` | `grok-imagine-image-2.0` | Default model for `grok_imagine`. |
| `XAI_TIMEOUT_MS` | `90000` | Per-request HTTP timeout in milliseconds (`5000`–`600000`). |

## Example Workflows

Once connected to your IDE agent, you can ask:

- *"Use `grok_x_search` to check what `@xai` posted about Responses API changes since 2026-01-01."*
- *"Run `grok_code_review` with focus `security` on `src/auth.ts` before I open this PR."*
- *"Call `grok_imagine` to generate a minimal dark 16:9 hero banner at 2k resolution and save it to `./public/hero.png`."*
- *"List available `imagine` and `grok-4` models on my key using `grok_list_models`."*

## Development & Tests

Tests use Node's built-in test runner (`node:test`) and `InMemoryTransport` from `@modelcontextprotocol/sdk` with a mocked HTTP transport — no API credits required:

```bash
npm run typecheck
npm test
```

### Project Layout

```text
src/
├── config.ts           # Env loading & redacted public config view
├── xai-client.ts       # Native fetch client for /v1/responses, /v1/images/generations, /v1/models
├── tools.ts            # MCP tool, resource, and prompt registrations
├── server.ts           # McpServer factory
├── index.ts            # stdio entrypoint
└── test/
    └── server.test.ts  # Unit + end-to-end MCP transport tests
```

## License

MIT
