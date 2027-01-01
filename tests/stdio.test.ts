import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const SERVER_ENTRY = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'index.js');

test('stdio e2e: lists all 3 read-only MCP tools and executes verify_citations + error handling', async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [SERVER_ENTRY],
  });
  const client = new Client({ name: 'test-client', version: '0.1.0' });

  try {
    await client.connect(transport);
    const list = await client.listTools();
    const names = list.tools.map((t) => t.name).sort();
    assert.deepEqual(names, ['check_artefact_freshness', 'format_validation_report', 'verify_citations']);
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

test('stdio e2e: verify_citations file mode parses page-indexed JSON, validates schema, and splits .txt on form-feed', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'opentprm-mcp-json-'));
  await writeFile(
    path.join(dir, 'pages.json'),
    JSON.stringify([
      { page: 1, text: 'Scope covers platform services.' },
      { page: 4, text: 'No exceptions were noted during testing.' },
    ]),
    'utf8'
  );
  await writeFile(path.join(dir, 'bad-json.json'), '{not-valid-json', 'utf8');
  await writeFile(path.join(dir, 'bad-schema.json'), JSON.stringify([{ page: 0, text: 'bad page' }]), 'utf8');
  await writeFile(path.join(dir, 'pack.txt'), 'Page one text\fPage two text', 'utf8');

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [SERVER_ENTRY, '--allowed-root', dir],
  });
  const client = new Client({ name: 'test-client', version: '0.2.0' });

  try {
    await client.connect(transport);

    const jsonOk = await client.callTool({
      name: 'verify_citations',
      arguments: {
        documentId: 'soc2-json',
        source: { mode: 'file', path: 'pages.json' },
        citations: [
          { id: 'c1', quote: 'No exceptions were noted', citedPage: 4 },
          { id: 'c2', quote: 'Scope covers platform services', citedPage: 2 },
        ],
      },
    });
    assert.equal(Boolean(jsonOk.isError), false);
    const jsonSummary = (jsonOk.structuredContent as { summary: { verified: number; wrongPage: number } }).summary;
    assert.equal(jsonSummary.verified, 1);
    assert.equal(jsonSummary.wrongPage, 1);

    const badJson = await client.callTool({
      name: 'verify_citations',
      arguments: {
        documentId: 'bad-1',
        source: { mode: 'file', path: 'bad-json.json' },
        citations: [{ id: 'c1', quote: 'anything' }],
      },
    });
    assert.equal(badJson.isError, true);

    const badSchema = await client.callTool({
      name: 'verify_citations',
      arguments: {
        documentId: 'bad-2',
        source: { mode: 'file', path: 'bad-schema.json' },
        citations: [{ id: 'c1', quote: 'anything' }],
      },
    });
    assert.equal(badSchema.isError, true);

    const txtOk = await client.callTool({
      name: 'verify_citations',
      arguments: {
        documentId: 'pack-txt',
        source: { mode: 'file', path: 'pack.txt' },
        citations: [{ id: 'c1', quote: 'Page two text', citedPage: 2 }],
      },
    });
    assert.equal(Boolean(txtOk.isError), false);
    assert.equal((txtOk.structuredContent as { summary: { verified: number } }).summary.verified, 1);
  } finally {
    await client.close();
    await rm(dir, { recursive: true, force: true });
  }
});
