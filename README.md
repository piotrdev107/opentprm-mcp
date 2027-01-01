# OpenTPRM MCP (`@opentprm/mcp` v0.2)

An open, offline-safe local `stdio` Model Context Protocol (MCP) server for deterministic third-party risk checks. Built to run alongside the MIT-licensed AI review workflows in [`piotrdev107/opentprm-skills`](https://github.com/piotrdev107/opentprm-skills) inside **Claude Desktop**, **Claude Code**, **Antigravity**, **Cursor**, **VS Code Copilot**, and **Codex**.

Runs with **zero outbound network access**, **zero telemetry**, and **zero document retention**.

## Two ways to run OpenTPRM

| Environment                                                                                         | Recommended setup                                                                                                                                                                                                                 |
| --------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Microsoft 365 Copilot, Claude web, ChatGPT Enterprise, Archer / Omnea / OneTrust / ProcessUnity** | Use the standalone script-free Markdown skills at [`opentprm.com/skills`](https://opentprm.com/skills) ([`piotrdev107/opentprm-skills`](https://github.com/piotrdev107/opentprm-skills)). No Node install or local server needed. |
| **Claude Desktop, Claude Code, Antigravity, Cursor, VS Code Copilot, Codex**                        | Connect `opentprm-mcp` over local `stdio` alongside the skills in [`piotrdev107/opentprm-skills`](https://github.com/piotrdev107/opentprm-skills) for deterministic date checks, verbatim citation matching, and audit exports.   |

## MCP tools (local `stdio`)

| Tool                       | Purpose                                                                                                                                                                                                                                                                                                                               |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `check_artefact_freshness` | Deterministically validates ISO/IEC 27001:2022 edition & expiry (enforcing the 31 October 2025 IAF MD 26 cutoff for 2013 certificates), SOC 2 Type II period/continuity/opinion/bridge letters, penetration-test age/methodology/retest checks, DPA signature/freshness, and sub-processor list diffs against an explicit `asOfDate`. |
| `verify_citations`         | Checks verbatim quotes and page numbers against local UTF-8 text, Markdown, or page-indexed JSON (`Array<{ page: number; text: string }>`) (`exact` or `normalised`).                                                                                                                                                                 |
| `format_validation_report` | Deterministically formats canonical findings into CSV (with formula-injection guard), Markdown, or JSON.                                                                                                                                                                                                                              |

### Default `check_artefact_freshness` policy thresholds

All defaults are overridable per call via `input.policy` and reflect firm proportionality defaults (not universal statutory deadlines):

| Policy key                       | Default  | Applies to                                                                   |
| -------------------------------- | -------- | ---------------------------------------------------------------------------- |
| `requiredIsoEdition`             | `'2022'` | ISO/IEC 27001 edition check (2013 is a `blocker` after `2025-10-31`)         |
| `isoExpiryWarningDays`           | `60`     | ISO/IEC 27001 expiry warning window (days)                                   |
| `maxSoc2AgeMonths`               | `12`     | SOC 2 Type II `periodEnd` ceiling (months)                                   |
| `maxBridgeLetterDays`            | `90`     | SOC 2 gap ceiling for `material` / financial-control suppliers & bridge span |
| `nonMaterialMaxGapDays`          | `180`    | SOC 2 gap ceiling for `standard` and `low` suppliers                         |
| `maxDpaAgeMonths`                | `12`     | DPA `updatedDate` / `signedDate` review window (months)                      |
| `maxSubprocessorAgeMonths`       | `12`     | Sub-processor list `dated` review window (months)                            |
| `maxPentestAgeMonths`            | `12`     | Penetration test age cap for `material` / financial-control suppliers        |
| `nonMaterialMaxPentestAgeMonths` | `18`     | Penetration test age cap for `standard` suppliers                            |
| `lowRiskMaxPentestAgeMonths`     | `24`     | Penetration test age cap for `low` suppliers (matches `18–24 months` skill)  |

Supplied `iso27001.issueDate` and `soc2.bridgeLetter.signedDate` values are validated for ISO format, future dates (`> asOfDate`), and logical ordering (`issueDate <= expiryDate`, `signedDate >= coveredFrom`, with an `info` note if `signedDate < coveredTo`). Any supplied `soc2.bridgeLetter` is validated even when the SOC 2 gap is within the tier ceiling.

### `verify_citations` `file` mode

- `.json` files (case-insensitive) are parsed and validated with Zod as `Array<{ page: number; text: string }>` (with positive integer `page`). Invalid JSON or schema mismatches return a tool error.
- `.txt`, `.md`, and `.csv` files are split on form-feed (`\f`) delimiters into 1-indexed pages.

### Mapping skill JSON outputs to `CanonicalFinding` (`format_validation_report`)

`format_validation_report` accepts an array of canonical finding objects with fields: `finding_id`, `severity` (`blocker | warning | info`), `checklist_item`, `document`, `page` (`number | null`), `evidence` (`string | null`), `action`, `owner`, `due_date` (`string | null`), and `status`. When calling it after one of the five skills in `opentprm-skills`, map the native JSON array as follows:

| Skill array                                        | `finding_id`           | `severity`                                                                            | `checklist_item`        | `document`                                        | `page`          | `evidence`                              | `action`                             | `owner`                                                | `due_date` | `status` |
| -------------------------------------------------- | ---------------------- | ------------------------------------------------------------------------------------- | ----------------------- | ------------------------------------------------- | --------------- | --------------------------------------- | ------------------------------------ | ------------------------------------------------------ | ---------- | -------- |
| `soc2-type2-review` (`findings[]`)                 | `finding_id`           | `severity`                                                                            | `title` (or `category`) | `'SOC 2 Type II'` (or `evidence.section`)         | `evidence.page` | `evidence.quote`                        | `action`                             | `owner`                                                | `null`     | `'open'` |
| `iso27001-pentest-review` (`findings[]`)           | `finding_id`           | `severity`                                                                            | `title` (or `category`) | `evidence.document` (or `'ISO 27001 / Pen-Test'`) | `evidence.page` | `evidence.quote`                        | `action`                             | `owner`                                                | `null`     | `'open'` |
| `supplier-contract-dpa-review` (`clause_checks[]`) | `` `${regime}-${i}` `` | `severity`                                                                            | `clause`                | `regime` (or contract artefact name)              | `evidence.page` | `evidence.quote` (or `issue` if `null`) | `redline_request`                    | `decision_owner`                                       | `null`     | `status` |
| `ai-vendor-screening` (`screening_checks[]`)       | `check_id`             | `severity`                                                                            | `issue` (or `check_id`) | `regime` (or AI artefact name)                    | `evidence.page` | `evidence.quote`                        | `required_action`                    | `decision_owner`                                       | `null`     | `status` |
| `supplier-materiality-check` (`reasons[]`)         | `` `MAT-${rule}` ``    | `met` -> `blocker`/`info`, `undetermined` -> `warning`, `not_met` -> skip (or `info`) | `rule`                  | `evidence.location` (or `'Intake / Register'`)    | `null`          | `evidence.quote`                        | Linked follow-up question or confirm | `decision_owner` (or follow-up `owner_role` / `owner`) | `null`     | `result` |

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

### Codex (`~/.codex/config.toml`)

```toml
[mcp_servers.opentprm]
command = "node"
args = ["/ABS/PATH/TO/opentprm-mcp/dist/src/index.js", "--allowed-root", "/ABS/PATH/TO/SUPPLIER-PACKS"]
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
