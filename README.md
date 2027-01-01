# OpenTPRM MCP (`@opentprm/mcp` v0.2)

An open, offline-safe local `stdio` Model Context Protocol (MCP) server for deterministic third-party risk checks. Built to run alongside the MIT-licensed AI review workflows in [`piotrdev107/opentprm-skills`](https://github.com/piotrdev107/opentprm-skills) inside **Claude Desktop**, **Claude Code**, **Antigravity**, **Cursor**, **VS Code Copilot**, and **Codex**.

Runs with **zero outbound network access**, **zero telemetry**, and **zero document retention**.

## Two ways to run OpenTPRM

| Environment                                                                                         | Recommended setup                                                                                                                                                                                                                 |
| --------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Microsoft 365 Copilot, Claude web, ChatGPT Enterprise, Archer / Omnea / OneTrust / ProcessUnity** | Use the standalone script-free Markdown skills at [`opentprm.com/skills`](https://opentprm.com/skills) ([`piotrdev107/opentprm-skills`](https://github.com/piotrdev107/opentprm-skills)). No Node install or local server needed. |
| **Claude Desktop, Claude Code, Antigravity, Cursor, VS Code Copilot, Codex**                        | Connect `opentprm-mcp` over local `stdio` alongside the skills in [`piotrdev107/opentprm-skills`](https://github.com/piotrdev107/opentprm-skills) for deterministic date checks, verbatim citation matching, and audit exports.   |

## MCP tools (local `stdio`)

| Tool                       | Purpose                                                                                                                                                                                                                                                                                                                              |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `check_artefact_freshness` | Deterministically validates ISO/IEC 27001:2022 edition & expiry (enforcing the 31 October 2025 IAF MD 26 cutoff for 2013 certificates), SOC 2 Type II period/continuity/opinion/bridge letters, penetration-test age/methodology/retest checks, DPA signature/freshness, and subprocessor list diffs against an explicit `asOfDate`. |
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

Optional global link for `opentprm-mcp`:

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

## Runtime network isolation (Node 24 Permission Model)

Omitting `--allow-net` blocks outbound sockets at the Node runtime level:

```sh
node --permission --allow-fs-read=/path/to/pack dist/src/index.js --allowed-root /path/to/pack
```

Inline text/JSON mode requires no `--allowed-root` and performs zero filesystem reads.

## Explicit limits

- No PDF binary parsing or OCR (pass extracted UTF-8 text, Markdown, or page-indexed JSON).
- Decision support only: a named human owner holds final approval, risk acceptance, and regulatory sign-off.

## Build with us

This server is built in the open for anyone in third-party risk to use, fork, and extend. Open an issue or pull request on [`piotrdev107/opentprm-mcp`](https://github.com/piotrdev107/opentprm-mcp) to propose a new deterministic check, report a date-rule edge case, or improve host configs.

## Licence

MIT. See [`LICENSE`](./LICENSE).
