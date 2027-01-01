import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { buildTestPdf } from './helpers/make-pdf.js';

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SERVER_ENTRY = path.join(PACKAGE_ROOT, 'dist', 'src', 'index.js');

test('stdio e2e: lists all 5 read-only MCP tools and distinguishes disabled-root error hints', async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [SERVER_ENTRY],
  });
  const client = new Client({ name: 'test-client', version: '0.3.0' });

  try {
    await client.connect(transport);
    const list = await client.listTools();
    const names = list.tools.map((t) => t.name).sort();
    assert.deepEqual(names, [
      'check_artefact_freshness',
      'extract_pdf_pages',
      'format_validation_report',
      'list_allowed_files',
      'verify_citations',
    ]);
    for (const tool of list.tools) {
      assert.equal(tool.annotations?.readOnlyHint, true);
      assert.equal(tool.annotations?.openWorldHint, false);
    }

    const freshnessTool = list.tools.find((t) => t.name === 'check_artefact_freshness');
    assert.ok(freshnessTool?.description?.includes('sub-processor'));
    const extractTool = list.tools.find((t) => t.name === 'extract_pdf_pages');
    const pwDesc = (extractTool?.inputSchema as { properties?: { password?: { description?: string } } } | undefined)
      ?.properties?.password?.description;
    assert.ok(pwDesc?.includes('context/history'));

    const ok = await client.callTool({
      name: 'verify_citations',
      arguments: {
        documentId: 'doc-1',
        source: { mode: 'pages', pages: [{ page: 1, text: 'Certificate valid until 2028-01-01.' }] },
        citations: [{ id: 'c1', quote: 'valid until 2028-01-01', citedPage: 1 }],
      },
    });
    assert.equal(Boolean(ok.isError), false);
    const okStructured = ok.structuredContent as { matchMode: string; summary: { verified: number } };
    assert.equal(okStructured.matchMode, 'exact');
    assert.equal(okStructured.summary.verified, 1);

    const err = await client.callTool({
      name: 'verify_citations',
      arguments: {
        documentId: 'doc-2',
        source: { mode: 'file', path: 'note.txt' },
        citations: [{ id: 'c1', quote: 'hello' }],
      },
    });
    assert.equal(err.isError, true);
    assert.ok((err.content as Array<{ text: string }>)[0].text.includes('or use inline text'));

    const pdfErr = await client.callTool({
      name: 'extract_pdf_pages',
      arguments: { path: 'sample.pdf' },
    });
    assert.equal(pdfErr.isError, true);
    const pdfErrText = (pdfErr.content as Array<{ text: string }>)[0].text;
    assert.ok(pdfErrText.includes('--allowed-root'));
    assert.equal(pdfErrText.includes('or use inline text'), false);

    const listErr = await client.callTool({
      name: 'list_allowed_files',
      arguments: {},
    });
    assert.equal(listErr.isError, true);
    const listErrText = (listErr.content as Array<{ text: string }>)[0].text;
    assert.ok(listErrText.includes('--allowed-root'));
    assert.equal(listErrText.includes('or use inline text'), false);
  } finally {
    await client.close();
  }
});

test('stdio e2e: list_allowed_files and verify_citations file mode return fingerprints and validate JSON/txt', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'opentprm-mcp-json-'));
  const jsonContent = JSON.stringify([
    { page: 1, text: 'Scope covers platform services.' },
    { page: 4, text: 'No exceptions were noted during testing.' },
  ]);
  const txtContent = 'Page one text\fPage two text';
  await writeFile(path.join(dir, 'pages.json'), jsonContent, 'utf8');
  await writeFile(path.join(dir, 'bad-json.json'), '{not-valid-json', 'utf8');
  await writeFile(path.join(dir, 'bad-schema.json'), JSON.stringify([{ page: 0, text: 'bad page' }]), 'utf8');
  await writeFile(path.join(dir, 'pack.txt'), txtContent, 'utf8');
  await writeFile(path.join(dir, '.hidden.txt'), 'secret', 'utf8');
  await symlink(path.join(dir, 'pack.txt'), path.join(dir, 'link.txt'));

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [SERVER_ENTRY, '--allowed-root', dir],
  });
  const client = new Client({ name: 'test-client', version: '0.3.0' });

  try {
    await client.connect(transport);

    const listed = await client.callTool({
      name: 'list_allowed_files',
      arguments: {},
    });
    assert.equal(Boolean(listed.isError), false);
    const listedStructured = listed.structuredContent as {
      files: Array<{ path: string; extension: string; byteLength: number }>;
      count: number;
      truncated: boolean;
    };
    assert.equal(listedStructured.truncated, false);
    assert.deepEqual(
      listedStructured.files.map((f) => f.path),
      ['bad-json.json', 'bad-schema.json', 'pack.txt', 'pages.json']
    );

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
    const jsonStructured = jsonOk.structuredContent as {
      matchMode: string;
      sha256: string;
      byteLength: number;
      summary: { verified: number; wrongPage: number };
    };
    assert.equal(jsonStructured.matchMode, 'exact');
    assert.equal(jsonStructured.sha256, createHash('sha256').update(jsonContent, 'utf8').digest('hex'));
    assert.equal(jsonStructured.byteLength, Buffer.byteLength(jsonContent, 'utf8'));
    assert.equal(jsonStructured.summary.verified, 1);
    assert.equal(jsonStructured.summary.wrongPage, 1);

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
    const txtStructured = txtOk.structuredContent as {
      sha256: string;
      byteLength: number;
      summary: { verified: number };
    };
    assert.equal(txtStructured.summary.verified, 1);
    assert.equal(txtStructured.sha256, createHash('sha256').update(txtContent, 'utf8').digest('hex'));
    assert.equal(txtStructured.byteLength, Buffer.byteLength(txtContent, 'utf8'));
  } finally {
    await client.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('stdio e2e: extract_pdf_pages and verify_citations .pdf mode default normalised, support startPage/endPage, and never leak host paths or passwords', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'opentprm-mcp-pdf-'));
  const secretPw = 'top-secret-pw-99';
  const wrongPw = 'wrong-secret-pw-88';
  const pdf = buildTestPdf({
    pageLabelsNums: '0 << /S /r >> 1 << /S /D >>',
    pages: [
      { lines: ['Front matter covers supplier governance and confidentiality terms.'] },
      { lines: ['Independent auditor confirmed zero exceptions over sub-', 'processor controls.'] },
    ],
  });
  const encPdf = buildTestPdf({
    encrypt: { userPassword: secretPw },
    pages: [{ lines: ['Encrypted supplier attestation confirming zero critical findings.'] }],
  });
  const bigPdf = buildTestPdf({
    pages: Array.from({ length: 502 }, (_, i) => ({
      lines: [`Large pack page ${i + 1} with sufficient prose for citation checks.`],
    })),
  });
  await writeFile(path.join(dir, 'soc2.pdf'), pdf);
  await writeFile(path.join(dir, 'locked.pdf'), encPdf);
  await writeFile(path.join(dir, 'big.pdf'), bigPdf);

  const child = spawn(process.execPath, [SERVER_ENTRY, '--allowed-root', dir], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const stdoutLines: string[] = [];
  let stderrText = '';
  let stdoutBuffer = '';

  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    stderrText += chunk;
  });

  const pending = new Map<number, (msg: Record<string, unknown>) => void>();
  child.stdout.on('data', (chunk: string) => {
    stdoutBuffer += chunk;
    const lines = stdoutBuffer.split('\n');
    stdoutBuffer = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.trim()) continue;
      stdoutLines.push(line);
      const parsed = JSON.parse(line) as Record<string, unknown>;
      if (typeof parsed.id === 'number' && pending.has(parsed.id)) {
        const resolve = pending.get(parsed.id)!;
        pending.delete(parsed.id);
        resolve(parsed);
      }
    }
  });

  const rpc = (id: number, method: string, params: Record<string, unknown>) =>
    new Promise<Record<string, unknown>>((resolve, reject) => {
      pending.set(id, resolve);
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`, (err) => {
        if (err) reject(err);
      });
    });

  try {
    await rpc(1, 'initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'raw-stdio-test', version: '0.3.0' },
    });
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);

    const extractResp = await rpc(2, 'tools/call', {
      name: 'extract_pdf_pages',
      arguments: { path: 'soc2.pdf' },
    });
    const extractResult = extractResp.result as {
      isError?: boolean;
      structuredContent: {
        sha256: string;
        byteLength: number;
        totalPages: number;
        pageLabelOffsetWarning: boolean;
        warnings: string[];
      };
    };
    assert.equal(Boolean(extractResult.isError), false);
    assert.equal(extractResult.structuredContent.totalPages, 2);
    assert.equal(extractResult.structuredContent.pageLabelOffsetWarning, true);
    assert.equal(extractResult.structuredContent.sha256, createHash('sha256').update(pdf).digest('hex'));
    assert.equal(extractResult.structuredContent.byteLength, pdf.byteLength);

    // Omitting matchMode on .pdf must default to 'normalised' and match line-wrapped quote
    const citeResp = await rpc(3, 'tools/call', {
      name: 'verify_citations',
      arguments: {
        documentId: 'soc2.pdf',
        source: { mode: 'file', path: 'soc2.pdf' },
        citations: [{ id: 'c1', quote: 'zero exceptions over sub-processor controls.', citedPage: 2 }],
      },
    });
    const citeResult = citeResp.result as {
      isError?: boolean;
      structuredContent: {
        matchMode: string;
        sha256: string;
        byteLength: number;
        summary: { verified: number };
        warnings?: string[];
      };
    };
    assert.equal(Boolean(citeResult.isError), false);
    assert.equal(citeResult.structuredContent.matchMode, 'normalised');
    assert.equal(citeResult.structuredContent.sha256, createHash('sha256').update(pdf).digest('hex'));
    assert.equal(citeResult.structuredContent.byteLength, pdf.byteLength);
    assert.equal(citeResult.structuredContent.summary.verified, 1);
    assert.ok(citeResult.structuredContent.warnings && citeResult.structuredContent.warnings.length > 0);

    const badPwResp = await rpc(4, 'tools/call', {
      name: 'extract_pdf_pages',
      arguments: { path: 'locked.pdf', password: wrongPw },
    });
    const badPwResult = badPwResp.result as { isError?: boolean; content: Array<{ text: string }> };
    assert.equal(badPwResult.isError, true);
    assert.equal(badPwResult.content[0].text.includes(wrongPw), false);

    const goodPwResp = await rpc(5, 'tools/call', {
      name: 'verify_citations',
      arguments: {
        documentId: 'locked.pdf',
        source: { mode: 'file', path: 'locked.pdf', password: secretPw },
        citations: [{ id: 'c1', quote: 'confirming zero critical findings.', citedPage: 1 }],
      },
    });
    const goodPwResult = goodPwResp.result as {
      isError?: boolean;
      structuredContent: { summary: { verified: number }; warnings?: string[] };
    };
    assert.equal(Boolean(goodPwResult.isError), false);
    assert.equal(goodPwResult.structuredContent.summary.verified, 1);
    assert.ok(goodPwResult.structuredContent.warnings?.some((w) => w.includes('restrict text copying')));

    // Default window on 502p PDF flags out-of-range citedPage 502 clearly
    const bigCiteResp = await rpc(6, 'tools/call', {
      name: 'verify_citations',
      arguments: {
        documentId: 'big.pdf',
        source: { mode: 'file', path: 'big.pdf' },
        citations: [
          { id: 'c1', quote: 'Large pack page 1', citedPage: 1 },
          { id: 'c2', quote: 'Large pack page 502', citedPage: 502 },
        ],
      },
    });
    const bigCiteResult = bigCiteResp.result as {
      isError?: boolean;
      structuredContent: { summary: { verified: number; notFound: number }; warnings?: string[] };
    };
    assert.equal(Boolean(bigCiteResult.isError), false);
    assert.equal(bigCiteResult.structuredContent.summary.verified, 1);
    assert.equal(bigCiteResult.structuredContent.summary.notFound, 1);
    assert.ok(bigCiteResult.structuredContent.warnings?.some((w) => w.includes('startPage=501')));
    assert.ok(
      bigCiteResult.structuredContent.warnings?.some(
        (w) => w.includes('outside the extracted PDF range') && w.includes('c2 (page 502)')
      )
    );

    // Passing startPage/endPage on verify_citations checks pages 501-502 directly
    const tailCiteResp = await rpc(7, 'tools/call', {
      name: 'verify_citations',
      arguments: {
        documentId: 'big.pdf',
        source: { mode: 'file', path: 'big.pdf', startPage: 501, endPage: 502 },
        citations: [{ id: 'c2', quote: 'Large pack page 502', citedPage: 502 }],
      },
    });
    const tailCiteResult = tailCiteResp.result as {
      isError?: boolean;
      structuredContent: { summary: { verified: number } };
    };
    assert.equal(Boolean(tailCiteResult.isError), false);
    assert.equal(tailCiteResult.structuredContent.summary.verified, 1);

    // Missing file error must not leak host path
    const missingResp = await rpc(8, 'tools/call', {
      name: 'extract_pdf_pages',
      arguments: { path: 'nope.pdf' },
    });
    const missingResult = missingResp.result as { isError?: boolean; content: Array<{ text: string }> };
    assert.equal(missingResult.isError, true);
    assert.ok(missingResult.content[0].text.includes('nope.pdf'));
    assert.equal(missingResult.content[0].text.includes(dir), false);

    assert.ok(stdoutLines.length >= 8);
    for (const line of stdoutLines) {
      const msg = JSON.parse(line) as { jsonrpc?: string };
      assert.equal(msg.jsonrpc, '2.0');
      assert.equal(line.includes(secretPw), false);
      assert.equal(line.includes(wrongPw), false);
    }
    assert.equal(stderrText.includes(secretPw), false);
    assert.equal(stderrText.includes(wrongPw), false);
  } finally {
    child.kill();
    await new Promise((resolve) => child.once('exit', resolve));
    assert.equal(stdoutBuffer.trim(), '');
    await rm(dir, { recursive: true, force: true });
  }
});

test('stdio e2e: offline PDF extraction succeeds under Node 24 --permission without network/worker/child-process flags', async () => {
  const pkgReal = await realpath(PACKAGE_ROOT);
  const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'opentprm-mcp-perm-')));
  const pdf = buildTestPdf({
    pages: [
      {
        includeImage: true,
        lines: ['CONFIDENTIAL - SAFEBASE - DOWNLOADED BY ANALYST@ACME.CO.UK'],
      },
      {
        lines: ['Permission-model sandbox test page confirming offline PDF text extraction works.'],
      },
    ],
  });
  await writeFile(path.join(dir, 'sandbox.pdf'), pdf);

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['--permission', `--allow-fs-read=${pkgReal}`, `--allow-fs-read=${dir}`, SERVER_ENTRY, '--allowed-root', dir],
  });
  const client = new Client({ name: 'perm-test-client', version: '0.3.0' });

  try {
    await client.connect(transport);
    const res = await client.callTool({
      name: 'extract_pdf_pages',
      arguments: { path: 'sandbox.pdf' },
    });
    assert.equal(Boolean(res.isError), false);
    const structured = res.structuredContent as {
      totalPages: number;
      scannedPagesSuspected: number[];
      pages: Array<{ text: string }>;
    };
    assert.equal(structured.totalPages, 2);
    assert.deepEqual(structured.scannedPagesSuspected, [1]);
    assert.match(structured.pages[1].text, /offline PDF text extraction works/);
  } finally {
    await client.close();
    await rm(dir, { recursive: true, force: true });
  }
});
