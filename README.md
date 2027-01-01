# OpenTPRM MCP (`@opentprm/mcp` v0.3)

Optional offline `stdio` Model Context Protocol (MCP) server for the five OpenTPRM supplier-review workflows ([`piotrdev107/opentprm-skills`](https://github.com/piotrdev107/opentprm-skills): materiality, SOC 2 Type II, DPA and contracts, ISO 27001 and pen tests, and AI vendor screening).

The five workflows run standalone in Microsoft 365 Copilot, Claude web, or ChatGPT with zero Node install. Connect `@opentprm/mcp` inside **Claude Desktop**, **Claude Code**, **Antigravity**, **Cursor**, **VS Code Copilot**, or **Codex** to list supplier pack files, extract bounded local text-PDF pages with SHA-256 fingerprints, verify verbatim citations, run deterministic certificate date maths, and export formula-safe audit reports.

OpenTPRM runs zero servers and receives zero uploads. PDF parsing and checks execute offline on your machine over `stdio`, and extracted page text passes only to the AI host your firm already approves.

## Two ways to run OpenTPRM

| Environment                                                                                         | Recommended setup                                                                                                                                                                                                                                        |
| --------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Microsoft 365 Copilot, Claude web, ChatGPT Enterprise, Archer / Omnea / OneTrust / ProcessUnity** | Use the standalone script-free Markdown skills at [`opentprm.com/skills`](https://opentprm.com/skills) ([`piotrdev107/opentprm-skills`](https://github.com/piotrdev107/opentprm-skills)). Zero Node install or local server required.                    |
| **Claude Desktop, Claude Code, Antigravity, Cursor, VS Code Copilot, Codex**                        | Connect `opentprm-mcp` over local `stdio` alongside [`piotrdev107/opentprm-skills`](https://github.com/piotrdev107/opentprm-skills) for local text-PDF extraction, file listing, certificate date checks, verbatim citation matching, and audit exports. |

## MCP tools (local `stdio`)

| Tool                       | Purpose                                                                                                                                                                                                                                                                                                                                  |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `list_allowed_files`       | Lists readable supplier pack files (`.pdf`, `.txt`, `.md`, `.csv`, `.json`) inside `--allowed-root` as sorted relative paths with extensions and byte sizes (max depth 4, max 500 entries, skipping dotfiles and symlinks).                                                                                                              |
| `extract_pdf_pages`        | Extracts bounded page text, `sha256` fingerprint, and triage metadata (`/PageLabels` offset warnings, encryption/copy-permission flags, repeated static or dynamic watermarks, suspected scans, and garbled encoding) offline from a local text PDF inside `--allowed-root`. No OCR.                                                     |
| `check_artefact_freshness` | Deterministically validates ISO/IEC 27001:2022 edition and expiry (enforcing the 31 October 2025 IAF MD 26 cut-off for 2013 certificates), SOC 2 Type II period/continuity/opinion/bridge letters, penetration-test age/methodology/retest checks, DPA signature/freshness, and sub-processor list diffs against an explicit `asOfDate`. |
| `verify_citations`         | Checks quoted passages and page numbers against local text PDFs (up to 500 pages per call with optional `startPage`/`endPage`), UTF-8 text, Markdown, CSV, or page-indexed JSON (`Array<{ page: number; text: string }>`), returning `sha256` and `byteLength` in `file` mode.                                                           |
| `format_validation_report` | Deterministically formats canonical findings into CSV (with formula-injection guard), Markdown, or JSON.                                                                                                                                                                                                                                 |

### `extract_pdf_pages` options and limits

- **`startPage` and `endPage`:** 1-indexed inclusive bounds. Defaults to 30 pages per call (`startPage` to `startPage + 29`) when `includeText` is `true`, capped at 500 pages per call (`MAX_PDF_PAGE_WINDOW`).
- **`includeText: false` triage mode:** omits extracted page text, ignores `maxChars`, and defaults to up to 500 pages per call so you can triage a full SOC 2 pack for scans, watermarks, garbled fonts, and page-label offsets in one call.
- **`maxChars`:** optional character budget across extracted pages when `includeText` is `true`; stops cleanly after at least 1 page and returns `nextStartPage`.
- **File size and fingerprint:** local reads enforce a `25 MB` file ceiling (`MAX_FILE_BYTES`) and reject symlinks and path traversal. Every extraction returns the lowercase hex `sha256` and `byteLength` of the raw PDF bytes for audit trails.
- **Scan and watermark triage:** strips repeated static and digit-varying watermarks (for example `Page 1 of 10` or download timestamps) on 2+ page PDFs without mutating `page.text`, and flags image-heavy low-text pages (such as 1-page or 2-page scanned ISO 27001 certificates) as `suspectedScan: true`.
- **`password` caveat:** optional PDF decryption password, never logged or returned by this server. Passing a password in chat exposes it to your AI host's context and history, so strip reusable or sensitive passwords locally before opening the file.

### Default `check_artefact_freshness` policy thresholds

All defaults are overridable per call via `input.policy` and reflect firm proportionality defaults (rather than statutory deadlines):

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
| `lowRiskMaxPentestAgeMonths`     | `24`     | Penetration test age cap for `low` suppliers (matches `18-24 months` skill)  |

Supplied `iso27001.issueDate` and `soc2.bridgeLetter.signedDate` values are validated for ISO format, future dates (`> asOfDate`), and logical ordering (`issueDate <= expiryDate`, `signedDate >= coveredFrom`, with an `info` note if `signedDate < coveredTo`). Any supplied `soc2.bridgeLetter` is validated even when the SOC 2 gap is within the tier ceiling.

### `verify_citations` `file` mode and `matchMode`

- **Default `matchMode`:** defaults to `'normalised'` for local `.pdf` files and `'exact'` for inline text, page arrays, and non-PDF text files.
- **`.pdf` files (case-insensitive):** parsed offline using `pdfjs-dist` (up to 500 pages per call). Pass optional `source.startPage` and `source.endPage` to check page windows beyond page 500; citations referencing pages outside the checked window produce an explicit warning. Optional `source.password` decrypts password-protected PDFs (same chat-history caveat as `extract_pdf_pages`). Any PDF warnings (suspected scans, page-label offsets, copy-permission notes, garbled encoding, truncation) are returned in `warnings`.
- **`.json` files (case-insensitive):** parsed and validated with Zod as `Array<{ page: number; text: string }>` (with positive integer `page`). Invalid JSON or schema mismatches return a tool error.
- **`.txt`, `.md`, and `.csv` files:** split on form-feed (`\f`) delimiters into 1-indexed pages.
- **Fingerprinting:** `file` mode returns `sha256` and `byteLength` for the verified file bytes.
- **Matching behaviour:** `normalised` mode folds Unicode presentation ligatures (`ﬀ`, `ﬁ`, `ﬂ`, `ﬃ`, `ﬄ`, `ﬅ`, `ﬆ`), maps Unicode hyphens and dashes (`U+2010`-`U+2014`) to `-`, strips soft hyphens/zero-width characters/BOM, preserves hyphens across digit-adjacent line breaks (`ISO/IEC 27001-\n2022` -> `ISO/IEC 27001-2022`, `CC6-\n1` -> `CC6-1`), handles letter line-break hyphenation for both joined words (`certifi-\ncate` -> `certificate`) and UK hyphenated compounds (`sub-\nprocessor` -> `sub-processor` or `subprocessor`), normalises curly quotes, and collapses whitespace. `exact` mode performs a literal substring match on extracted UTF-8 text.

### Mapping skill JSON outputs to `CanonicalFinding` (`format_validation_report`)

`format_validation_report` accepts an array of canonical finding objects with fields: `finding_id`, `severity` (`blocker | warning | info`), `checklist_item`, `document`, `page` (`number | null`), `evidence` (`string | null`), `action`, `owner`, `due_date` (`string | null`), and `status`. When calling it after one of the five skills in `opentprm-skills`, map the native JSON array as follows:

| Skill array                                        | `finding_id`           | `severity`                                                                            | `checklist_item`        | `document`                                        | `page`          | `evidence`                              | `action`                             | `owner`                                                | `due_date` | `status` |
| -------------------------------------------------- | ---------------------- | ------------------------------------------------------------------------------------- | ----------------------- | ------------------------------------------------- | --------------- | --------------------------------------- | ------------------------------------ | ------------------------------------------------------ | ---------- | -------- |
| `soc2-type2-review` (`findings[]`)                 | `finding_id`           | `severity`                                                                            | `title` (or `category`) | `'SOC 2 Type II'` (or `evidence.section`)         | `evidence.page` | `evidence.quote`                        | `action`                             | `owner`                                                | `null`     | `'open'` |
| `iso27001-pentest-review` (`findings[]`)           | `finding_id`           | `severity`                                                                            | `title` (or `category`) | `evidence.document` (or `'ISO 27001 / Pen-Test'`) | `evidence.page` | `evidence.quote`                        | `action`                             | `owner`                                                | `null`     | `'open'` |
| `supplier-contract-dpa-review` (`clause_checks[]`) | `` `${regime}-${i}` `` | `severity`                                                                            | `clause`                | `regime` (or contract artefact name)              | `evidence.page` | `evidence.quote` (or `issue` if `null`) | `redline_request`                    | `decision_owner`                                       | `null`     | `status` |
| `ai-vendor-screening` (`screening_checks[]`)       | `check_id`             | `severity`                                                                            | `issue` (or `check_id`) | `regime` (or AI artefact name)                    | `evidence.page` | `evidence.quote`                        | `required_action`                    | `decision_owner`                                       | `null`     | `status` |
| `supplier-materiality-check` (`reasons[]`)         | `` `MAT-${rule}` ``    | `met` -> `blocker`/`info`, `undetermined` -> `warning`, `not_met` -> skip (or `info`) | `rule`                  | `evidence.location` (or `'Intake / Register'`)    | `null`          | `evidence.quote`                        | Linked follow-up question or confirm | `decision_owner` (or follow-up `owner_role` / `owner`) | `null`     | `result` |

## Quick setup

### Option 1: Let your AI agent set it up (recommended)

Paste this prompt into **Antigravity**, **Claude Code**, **Cursor**, **VS Code Copilot**, or **Codex**:

> Set up `@opentprm/mcp` (`npx -y @opentprm/mcp --allowed-root /ABS/PATH/TO/SUPPLIER-PACKS`) as a local stdio MCP server in this workspace so you can list local supplier pack files, extract text-PDF pages offline, run freshness checks, verify verbatim citations, and format audit reports. Ask me for my local supplier-packs folder path first (or omit `--allowed-root` if I want inline dates/citations only).

Requires Node `>= 22.22.3`. Runs with zero outbound network calls. Omit `--allowed-root` for inline dates/citations only (zero local filesystem reads).

### Option 2: Manual host configuration

Replace `/ABS/PATH/TO/SUPPLIER-PACKS` with your dedicated local supplier-packs folder. Omit `--allowed-root` and its path for inline dates/citations only.

**Antigravity (`mcp_config.json`), Claude Desktop (`claude_desktop_config.json`), and Cursor (`.cursor/mcp.json`):**

```json
{
  "mcpServers": {
    "opentprm": {
      "command": "npx",
      "args": ["-y", "@opentprm/mcp", "--allowed-root", "/ABS/PATH/TO/SUPPLIER-PACKS"]
    }
  }
}
```

**Claude Code:**

```sh
claude mcp add opentprm -- npx -y @opentprm/mcp --allowed-root /ABS/PATH/TO/SUPPLIER-PACKS
```

**VS Code / GitHub Copilot (`.vscode/mcp.json`):**

```json
{
  "servers": {
    "opentprm": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@opentprm/mcp", "--allowed-root", "/ABS/PATH/TO/SUPPLIER-PACKS"]
    }
  }
}
```

**Codex (`~/.codex/config.toml`):**

```toml
[mcp_servers.opentprm]
command = "npx"
args = ["-y", "@opentprm/mcp", "--allowed-root", "/ABS/PATH/TO/SUPPLIER-PACKS"]
```

## Optional: inline-only mode, Node 24 sandbox, and building from source

- **Inline dates/citations only (zero filesystem reads):** omit `--allowed-root` from `args`. `check_artefact_freshness`, `format_validation_report`, and inline `verify_citations` work with zero local disk access.
- **Audit and build from GitHub source:**

```sh
git clone https://github.com/piotrdev107/opentprm-mcp.git opentprm-mcp
cd opentprm-mcp
npm install
npm run build
npm test
npm run check:offline
```

- **Node 24 Permission Model (blocks outbound sockets at the runtime level by omitting `--allow-net`):**

```sh
node --permission --allow-fs-read=/ABS/PATH/TO/opentprm-mcp --allow-fs-read=/ABS/PATH/TO/SUPPLIER-PACKS /ABS/PATH/TO/opentprm-mcp/dist/src/index.js --allowed-root /ABS/PATH/TO/SUPPLIER-PACKS
```

Keep `--allow-fs-read` scoped to the realpath of the `@opentprm/mcp` package directory (so `pdfjs-dist` can load its local worker, `cmaps/`, and `standard_fonts/`) and your supplier-packs folder (zero `--allow-net`, `--allow-worker`, or `--allow-child-process` flags are needed).

Under `--permission` (or when optional native canvas bindings are absent), `pdfjs-dist` may emit benign `stderr` warnings mentioning `@napi-rs/canvas`, `DOMMatrix`, or `Path2D`. `stdout` stays strict JSON-RPC 2.0 and text extraction is unaffected.

## Explicit limits

- Local text PDFs only: no OCR for scanned image PDFs (check `scannedPagesSuspected` and `warnings` from `extract_pdf_pages` or `verify_citations`, and supply OCR-extracted text or review those pages visually).
- No `.docx` parsing yet: export Word DPAs or MSAs to PDF or text first, or review redlines directly in Word.
- Multi-column PDF tables follow PDF content-stream order: if a SOC 2 control matrix interleaves columns across a row, verify shorter cell-level quotes.
- Decision support only: a named human owner holds final approval, risk acceptance, and regulatory sign-off.

## Build with us

This server is built in the open for anyone in third-party risk to use, fork, and extend. Open an issue or pull request on [`piotrdev107/opentprm-mcp`](https://github.com/piotrdev107/opentprm-mcp) to propose a new deterministic check, report a date-rule edge case, or improve host configs.

## Licence

MIT. See [`LICENSE`](./LICENSE).
