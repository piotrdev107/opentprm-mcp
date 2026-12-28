#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { buildServer } from './server.js';

function parseAllowedRoot(argv: string[]): string | null {
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--allowed-root') {
      const value = argv[i + 1];
      if (!value) {
        throw new Error('--allowed-root requires a directory path.');
      }
      return value;
    }
  }
  return null;
}

async function main(): Promise<void> {
  const allowedRoot = parseAllowedRoot(process.argv.slice(2));
  const server = buildServer({ allowedRoot });
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
