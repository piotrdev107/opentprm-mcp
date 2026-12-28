import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC_DIR = path.join(ROOT, 'src');

const BANNED_IMPORTS = [
  'http',
  'https',
  'http2',
  'net',
  'tls',
  'dns',
  'dgram',
  'undici',
  'node:http',
  'node:https',
  'node:http2',
  'node:net',
  'node:tls',
  'node:dns',
  'node:dgram',
  'axios',
  'node-fetch',
  'child_process',
  'node:child_process',
  'worker_threads',
  'node:worker_threads',
];

const BANNED_GLOBALS = [
  /\bfetch\s*\(/,
  /\bXMLHttpRequest\b/,
  /\bWebSocket\b/,
  /\bconsole\.log\s*\(/,
  /\bprocess\.stdout\.write\s*\(/,
  /\bimport\s*\(/,
];

async function listTsFiles(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await listTsFiles(full)));
    } else if (entry.name.endsWith('.ts') || entry.name.endsWith('.js')) {
      files.push(full);
    }
  }
  return files;
}

const files = await listTsFiles(SRC_DIR);
const violations = [];

for (const file of files) {
  const content = await readFile(file, 'utf8');
  const rel = path.relative(ROOT, file);

  for (const mod of BANNED_IMPORTS) {
    const escaped = mod.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const importRe = new RegExp(`(?:from|require\\s*\\()\\s*['"]${escaped}['"]`);
    if (importRe.test(content)) {
      violations.push(`${rel}: forbidden network import "${mod}"`);
    }
  }

  for (const pattern of BANNED_GLOBALS) {
    // Only src/cli.ts is permitted to write human/JSON output to stdout.
    if (
      rel === path.join('src', 'cli.ts') &&
      (pattern.source.includes('console\\.log') || pattern.source.includes('stdout'))
    ) {
      continue;
    }
    if (pattern.test(content)) {
      violations.push(`${rel}: forbidden global or stdout call matching ${pattern}`);
    }
  }
}

if (violations.length > 0) {
  console.error('Offline/stdout safety check FAILED:');
  for (const v of violations) {
    console.error(`  - ${v}`);
  }
  process.exit(1);
}

console.log(`check:offline ok (${files.length} source files scanned)`);
