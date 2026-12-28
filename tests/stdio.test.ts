import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const SERVER_ENTRY = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'index.js');

test('stdio e2e: lists all 4 read-only tools and executes verify_citations + error handling', async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [SERVER_ENTRY],
  });
  const client = new Client({ name: 'test-client', version: '0.1.0' });

  try {
    await client.connect(transport);
    const list = await client.listTools();
    const names = list.tools.map((t) => t.name).sort();
    assert.deepEqual(names, [
      'check_artefact_freshness',
      'format_validation_report',
      'validate_roi_package',
      'verify_citations',
    ]);
    for (const tool of list.tools) {
      assert.equal(tool.annotations?.readOnlyHint, true);
      assert.equal(tool.annotations?.openWorldHint, false);
    }

    const ok = await client.callTool({
      name: 'verify_citations',
      arguments: {
        documentId: 'doc-1',
        matchMode: 'exact',
        source: { mode: 'pages', pages: [{ page: 1, text: 'Certificate valid until 2028-01-01.' }] },
        citations: [{ id: 'c1', quote: 'valid until 2028-01-01', citedPage: 1 }],
      },
    });
    assert.equal(Boolean(ok.isError), false);
    assert.equal((ok.structuredContent as { summary: { verified: number } }).summary.verified, 1);

    const err = await client.callTool({
      name: 'verify_citations',
      arguments: {
        documentId: 'doc-2',
        source: { mode: 'file', path: 'note.txt' },
        citations: [{ id: 'c1', quote: 'hello' }],
      },
    });
    assert.equal(err.isError, true);
  } finally {
    await client.close();
  }
});
