import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { readAllowedTextFile, SafeFsError } from '../src/io/safe-fs.js';

test('safe-fs: disabled when allowedRoot is null', async () => {
  await assert.rejects(() => readAllowedTextFile(null, 'note.txt'), SafeFsError);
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
