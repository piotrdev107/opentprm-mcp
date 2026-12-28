# OpenTPRM MCP & CLI (`@opentprm/mcp` v0.2)

Local, offline-safe deterministic third-party risk checker, available both as a **direct CLI (`opentprm-check`, zero LLM)** and a **local `stdio` MCP server (`opentprm-mcp`)** for power users in **Claude Desktop**, **Claude Code**, **Antigravity**, **Cursor**, **VS Code Copilot**, and **Codex**.

Runs with **zero outbound network access**, **zero telemetry**, and **zero document retention**.

## Two worlds, one standard

| Environment                                                                                         | Recommended setup                                                                                                                                                                                                                                                                                                                      |
| --------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Microsoft 365 Copilot, Claude web, ChatGPT Enterprise, Archer / Omnea / OneTrust / ProcessUnity** | Use the standalone script-free Markdown skills at [`opentprm.com/skills`](https://opentprm.com/skills) ([`piotrdev107/opentprm-skills`](https://github.com/piotrdev107/opentprm-skills)). **M365 Copilot does not support local `stdio` MCP**; a zero-upload browser checker and self-hosted `Streamable HTTP` MCP are on the roadmap. |
| **Any Node terminal (zero LLM)**                                                                    | Run `opentprm-check validate-roi`, `check-freshness`, or `verify-citations` directly.                                                                                                                                                                                                                                                  |
| **Claude Desktop, Claude Code, Antigravity, Cursor, VS Code Copilot, Codex**                        | Connect `opentprm-mcp` over local `stdio` alongside the skills in [`piotrdev107/opentprm-skills`](https://github.com/piotrdev107/opentprm-skills).                                                                                                                                                                                     |

## Tools

| Tool                       | Purpose                                                                                                                                                                                                                                                                                                                              |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `check_artefact_freshness` | Deterministically validates ISO/IEC 27001:2022 edition & expiry (enforcing the 31 October 2025 IAF MD 26 cutoff for 2013 certificates), SOC 2 Type II period/continuity/opinion/bridge letters, penetration-test age/methodology/retest checks, DPA signature/freshness, and subprocessor list diffs against an explicit `asOfDate`. |
| `validate_roi_package`     | Validates EU DORA (`B_01.01`–`B_99.01`, ITS `(EU) 2024/2956`) and UK FCA PS26/2 / PRA PS7/26 logical baseline Registers of information offline (LEI MOD 97-10, ISO codes, PK `805`, FK `807`, `B_05.02` rank contiguity, placeholders).                                                                                              |
| `verify_citations`         | Checks verbatim quotes and page numbers against local UTF-8 text, Markdown, or pre-extracted page-indexed text (`exact` or `normalised`).                                                                                                                                                                                            |
| `format_validation_report` | Deterministically formats canonical findings into CSV (with formula-injection guard), Markdown, or JSON.                                                                                                                                                                                                                             |

## Build & verify from source (GitHub clone)

```sh
git clone https://github.com/piotrdev107/opentprm-mcp.git opentprm-mcp
cd opentprm-mcp
npm install
npm run build
npm test
npm run check:offline
```

Optional global link for `opentprm-mcp` and `opentprm-check`:

```sh
npm link
```

## Connect to your AI host (`stdio` MCP)

Replace `/ABS/PATH/TO/opentprm-mcp` with the cloned repository path, and `/ABS/PATH/TO/SUPPLIER-PACKS` with the single folder you want the read-only server permitted to inspect (omit `--allowed-root` if you only pass inline text/JSON).

### Antigravity (`mcp_config.json`) & Claude Desktop (`claude_desktop_config.json`)

```json
{
  "mcpServers": {
    "opentprm": {
      "command": "node",
      "args": [
        "--permission",
        "--allow-fs-read=/ABS/PATH/TO/opentprm-mcp",
        "--allow-fs-read=/ABS/PATH/TO/SUPPLIER-PACKS",
        "/ABS/PATH/TO/opentprm-mcp/dist/src/index.js",
        "--allowed-root",
        "/ABS/PATH/TO/SUPPLIER-PACKS"
      ]
    }
  }
}
```

### Claude Code (CLI or `.mcp.json`)

```sh
claude mcp add opentprm -- node /ABS/PATH/TO/opentprm-mcp/dist/src/index.js --allowed-root /ABS/PATH/TO/SUPPLIER-PACKS
```

### Cursor (`.cursor/mcp.json`)

```json
{
  "mcpServers": {
    "opentprm": {
      "command": "node",
      "args": ["/ABS/PATH/TO/opentprm-mcp/dist/src/index.js", "--allowed-root", "/ABS/PATH/TO/SUPPLIER-PACKS"]
    }
  }
}
```

### VS Code / GitHub Copilot (`.vscode/mcp.json`)

```json
{
  "servers": {
    "opentprm": {
      "type": "stdio",
      "command": "node",
      "args": ["/ABS/PATH/TO/opentprm-mcp/dist/src/index.js", "--allowed-root", "/ABS/PATH/TO/SUPPLIER-PACKS"]
    }
  }
}
```

## Direct CLI examples (zero LLM)

```sh
node dist/src/cli.js validate-roi --framework dora-2024-2956 --dir /path/to/csvs --format csv
node dist/src/cli.js validate-roi --framework uk-mtp-ps26-2-ps7-26 --dir /path/to/uk-csvs --format markdown
node dist/src/cli.js check-freshness --input /path/to/freshness.json --format markdown
node dist/src/cli.js verify-citations --doc /path/to/report.txt --citations /path/to/citations.json --mode normalised
```

## Runtime network isolation (Node 24 Permission Model)

Omitting `--allow-net` blocks outbound sockets at the Node runtime level:

```sh
node --permission --allow-fs-read=/path/to/pack dist/src/index.js --allowed-root /path/to/pack
```

Inline text/JSON mode requires no `--allowed-root` and performs zero filesystem reads.

## Explicit limits

- No live GLEIF lookup (checks ISO 17442 format, dummy patterns, and MOD 97-10 checksum offline).
- No PDF binary parsing or OCR (pass extracted UTF-8 page text).
- UK FCA PS26/2 / PRA PS7/26 rule pack is a logical baseline until official BoE Appendix 6 and FCA `SUP 16.33` Excel headers are imported verbatim.

## Licence

MIT. See [`LICENSE`](./LICENSE).
