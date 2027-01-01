import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_BINARY_EXTENSIONS,
  listAllowedFiles,
  readAllowedBinaryFile,
  readAllowedTextFile,
  SafeFsError,
} from '../src/io/safe-fs.js';

test('safe-fs: disabled errors distinguish inline-capable vs file-only tools', async () => {
  await assert.rejects(
    () => readAllowedTextFile(null, 'note.txt'),
    (err: unknown) => err instanceof SafeFsError && err.message.includes('or use inline text')
  );
  await assert.rejects(
    () => readAllowedBinaryFile(null, 'pack.pdf', DEFAULT_BINARY_EXTENSIONS, true),
    (err: unknown) => err instanceof SafeFsError && err.message.includes('or use inline text')
  );
  await assert.rejects(
    () => readAllowedBinaryFile(null, 'pack.pdf'),
    (err: unknown) =>
      err instanceof SafeFsError &&
      err.message.includes('--allowed-root') &&
      !err.message.includes('or use inline text')
  );
  await assert.rejects(
    () => listAllowedFiles(null),
    (err: unknown) =>
      err instanceof SafeFsError &&
      err.message.includes('--allowed-root') &&
      !err.message.includes('or use inline text')
  );
});

test('safe-fs: allows regular utf-8 file inside allowedRoot and blocks traversal/absolute/symlink', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'opentprm-mcp-test-'));
  const outside = await mkdtemp(path.join(os.tmpdir(), 'opentprm-mcp-out-'));
  try {
    const insideFile = path.join(dir, 'sample.txt');
    const outsideFile = path.join(outside, 'secret.txt');
    await writeFile(insideFile, 'clean text', 'utf8');
    await writeFile(outsideFile, 'outside', 'utf8');
    await symlink(outsideFile, path.join(dir, 'escape.txt'));

    const text = await readAllowedTextFile(dir, 'sample.txt');
    assert.equal(text, 'clean text');

    await assert.rejects(() => readAllowedTextFile(dir, '../secret.txt'), SafeFsError);
    await assert.rejects(() => readAllowedTextFile(dir, outsideFile), SafeFsError);
    await assert.rejects(() => readAllowedTextFile(dir, 'escape.txt'), SafeFsError);
    await assert.rejects(() => readAllowedTextFile(dir, 'bad\0name.txt'), SafeFsError);
    await assert.rejects(() => readAllowedTextFile(dir, 'binary.pdf'), SafeFsError);
  } finally {
    await rm(dir, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});

test('safe-fs: rejects broken symlinks, intermediate directory symlinks, and sanitises missing-file errors without leaking host paths', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'opentprm-mcp-sec-'));
  try {
    const realSub = path.join(dir, 'real-sub');
    await mkdir(realSub);
    const pdfBytes = Buffer.from('%PDF-1.4\n%%EOF\n', 'ascii');
    await writeFile(path.join(realSub, 'nested.pdf'), pdfBytes);

    // Intermediate directory symlink pointing inside allowedRoot
    await symlink(realSub, path.join(dir, 'sym-sub'));
    // Broken leaf symlink
    await symlink(path.join(dir, 'does-not-exist.pdf'), path.join(dir, 'broken.pdf'));
    // Broken intermediate directory symlink
    await symlink(path.join(dir, 'missing-dir'), path.join(dir, 'broken-sub'));

    // Direct path works
    const direct = await readAllowedBinaryFile(dir, 'real-sub/nested.pdf');
    assert.deepEqual(Buffer.from(direct), pdfBytes);

    await assert.rejects(
      () => readAllowedBinaryFile(dir, 'sym-sub/nested.pdf'),
      (err: unknown) => err instanceof SafeFsError && err.message === 'Symbolic links are not permitted.'
    );
    await assert.rejects(
      () => readAllowedBinaryFile(dir, 'broken.pdf'),
      (err: unknown) => err instanceof SafeFsError && err.message === 'Symbolic links are not permitted.'
    );
    await assert.rejects(
      () => readAllowedBinaryFile(dir, 'broken-sub/nested.pdf'),
      (err: unknown) => err instanceof SafeFsError && err.message === 'Symbolic links are not permitted.'
    );

    // Missing file must not leak host path, tmpdir, or allowedRoot
    await assert.rejects(
      () => readAllowedBinaryFile(dir, 'nope.pdf'),
      (err: unknown) =>
        err instanceof SafeFsError &&
        err.message.includes('nope.pdf') &&
        !err.message.includes(dir) &&
        !err.message.includes(os.tmpdir())
    );

    // Non-existent allowedRoot must not leak host path
    const missingRoot = path.join(dir, 'nonexistent-root');
    await assert.rejects(
      () => readAllowedBinaryFile(missingRoot, 'a.pdf'),
      (err: unknown) => err instanceof SafeFsError && !err.message.includes(missingRoot) && !err.message.includes(dir)
    );
    await assert.rejects(
      () => listAllowedFiles(missingRoot),
      (err: unknown) => err instanceof SafeFsError && !err.message.includes(missingRoot) && !err.message.includes(dir)
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('safe-fs: readAllowedBinaryFile allows .pdf inside allowedRoot and enforces identical guards', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'opentprm-mcp-bin-'));
  const outside = await mkdtemp(path.join(os.tmpdir(), 'opentprm-mcp-bin-out-'));
  try {
    const pdfBytes = Buffer.from('%PDF-1.4\n%%EOF\n', 'ascii');
    const insidePdf = path.join(dir, 'report.pdf');
    const outsidePdf = path.join(outside, 'outside.pdf');
    await writeFile(insidePdf, pdfBytes);
    await writeFile(outsidePdf, pdfBytes);
    await symlink(outsidePdf, path.join(dir, 'escape.pdf'));
    await writeFile(path.join(dir, 'notes.txt'), 'not a pdf', 'utf8');

    const loaded = await readAllowedBinaryFile(dir, 'report.pdf');
    assert.ok(loaded instanceof Uint8Array);
    assert.deepEqual(Buffer.from(loaded), pdfBytes);

    await assert.rejects(() => readAllowedBinaryFile(dir, '../outside.pdf'), SafeFsError);
    await assert.rejects(() => readAllowedBinaryFile(dir, outsidePdf), SafeFsError);
    await assert.rejects(() => readAllowedBinaryFile(dir, 'escape.pdf'), SafeFsError);
    await assert.rejects(() => readAllowedBinaryFile(dir, 'bad\0name.pdf'), SafeFsError);
    await assert.rejects(() => readAllowedBinaryFile(dir, 'notes.txt'), SafeFsError);
  } finally {
    await rm(dir, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});

test('safe-fs: listAllowedFiles returns sorted POSIX entries, skips hidden/symlinks/unsupported, and respects bounds', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'opentprm-mcp-list-'));
  try {
    await writeFile(path.join(dir, 'b-cert.PDF'), '%PDF-1.4\n', 'ascii');
    await writeFile(path.join(dir, 'a-notes.md'), '# Notes', 'utf8');
    await writeFile(path.join(dir, 'ignore.docx'), 'word', 'utf8');
    await writeFile(path.join(dir, '.hidden.pdf'), '%PDF-1.4\n', 'ascii');

    await mkdir(path.join(dir, '.hidden-dir'));
    await writeFile(path.join(dir, '.hidden-dir', 'secret.pdf'), '%PDF-1.4\n', 'ascii');

    await mkdir(path.join(dir, 'sub', 'nested'), { recursive: true });
    await writeFile(path.join(dir, 'sub', 'dpa.txt'), 'DPA text', 'utf8');
    await writeFile(path.join(dir, 'sub', 'nested', 'pages.json'), '[]', 'utf8');
    await writeFile(path.join(dir, 'sub', 'subprocessors.csv'), 'name\nAWS\n', 'utf8');

    // Symlinks (valid file, broken file, directory) must all be skipped
    await symlink(path.join(dir, 'b-cert.PDF'), path.join(dir, 'link.pdf'));
    await symlink(path.join(dir, 'missing.pdf'), path.join(dir, 'broken.pdf'));
    await symlink(path.join(dir, 'sub'), path.join(dir, 'sub-link'));

    const listed = await listAllowedFiles(dir);
    assert.equal(listed.truncated, false);
    assert.equal(listed.count, 5);
    assert.deepEqual(
      listed.files.map((f) => [f.path, f.extension]),
      [
        ['a-notes.md', '.md'],
        ['b-cert.PDF', '.pdf'],
        ['sub/dpa.txt', '.txt'],
        ['sub/nested/pages.json', '.json'],
        ['sub/subprocessors.csv', '.csv'],
      ]
    );
    assert.equal(listed.files[0].byteLength, 7);

    // Bounded maxEntries
    const capped = await listAllowedFiles(dir, { maxEntries: 2 });
    assert.equal(capped.count, 2);
    assert.equal(capped.truncated, true);

    // Bounded maxDepth (depth 0 = root only; sub/ triggers truncated)
    const shallow = await listAllowedFiles(dir, { maxDepth: 0 });
    assert.deepEqual(
      shallow.files.map((f) => f.path),
      ['a-notes.md', 'b-cert.PDF']
    );
    assert.equal(shallow.truncated, true);

    // Deep subtree alphabetically before a root-level file must NOT abort sibling/root traversal
    await mkdir(path.join(dir, 'a', 'b', 'c', 'd', 'e'), { recursive: true });
    await writeFile(path.join(dir, 'a', 'b', 'c', 'd', 'e', 'deep.pdf'), '%PDF-1.4\n', 'ascii');
    await writeFile(path.join(dir, 'z_soc2_report.pdf'), '%PDF-1.4\n', 'ascii');
    const deepSibling = await listAllowedFiles(dir);
    assert.equal(deepSibling.truncated, true);
    assert.ok(deepSibling.files.some((f) => f.path === 'z_soc2_report.pdf'));
    assert.equal(
      deepSibling.files.some((f) => f.path.endsWith('deep.pdf')),
      false
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
