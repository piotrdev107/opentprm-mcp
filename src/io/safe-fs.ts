import { constants as fsConstants, type Dirent } from 'node:fs';
import { lstat, open, readdir, realpath, type FileHandle } from 'node:fs/promises';
import path from 'node:path';

export const MAX_FILE_BYTES = 25 * 1024 * 1024;
export const ALLOWED_TEXT_EXTENSIONS = new Set(['.txt', '.md', '.csv', '.json']);
export const DEFAULT_BINARY_EXTENSIONS = new Set(['.pdf']);
export const ALL_ALLOWED_EXTENSIONS = new Set([...ALLOWED_TEXT_EXTENSIONS, ...DEFAULT_BINARY_EXTENSIONS]);
export const MAX_LIST_DEPTH = 4;
export const MAX_LIST_ENTRIES = 500;

export class SafeFsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SafeFsError';
  }
}

export interface AllowedFileEntry {
  path: string;
  extension: string;
  byteLength: number;
}

export interface ListAllowedFilesResult {
  files: AllowedFileEntry[];
  count: number;
  truncated: boolean;
  maxDepth: number;
  maxEntries: number;
}

function getErrnoCode(err: unknown): string | undefined {
  if (err && typeof err === 'object' && 'code' in err && typeof err.code === 'string') {
    return err.code;
  }
  return undefined;
}

function mapFsError(err: unknown, relativePath: string): SafeFsError {
  if (err instanceof SafeFsError) {
    return err;
  }
  const code = getErrnoCode(err);
  if (code === 'ENOENT') {
    return new SafeFsError(`File not found: "${relativePath}".`);
  }
  if (code === 'EACCES' || code === 'EPERM') {
    return new SafeFsError(`Permission denied reading "${relativePath}".`);
  }
  if (code === 'ENOTDIR') {
    return new SafeFsError(`Invalid file path: "${relativePath}".`);
  }
  if (code === 'ELOOP') {
    return new SafeFsError('Symbolic links are not permitted.');
  }
  if (code === 'EISDIR') {
    return new SafeFsError('Target path is not a regular file.');
  }
  return new SafeFsError(`Unable to access "${relativePath}".`);
}

function disabledReadsError(allowInlineHint: boolean): SafeFsError {
  if (allowInlineHint) {
    return new SafeFsError('Local file reads are disabled. Pass --allowed-root <dir> at startup or use inline text.');
  }
  return new SafeFsError('Local file reads are disabled. Pass --allowed-root <dir> at startup.');
}

async function resolveAllowedRoot(allowedRoot: string | null, allowInlineHint: boolean): Promise<string> {
  if (!allowedRoot) {
    throw disabledReadsError(allowInlineHint);
  }
  let realRoot: string;
  try {
    realRoot = await realpath(allowedRoot);
    const rootStats = await lstat(realRoot);
    if (!rootStats.isDirectory()) {
      throw new SafeFsError('Configured --allowed-root is not a directory.');
    }
  } catch (err) {
    if (err instanceof SafeFsError) {
      throw err;
    }
    throw new SafeFsError('Configured --allowed-root directory is not accessible.');
  }
  return realRoot;
}

async function openAllowedFile(
  allowedRoot: string | null,
  relativePath: string,
  allowedExtensions: ReadonlySet<string>,
  allowInlineHint: boolean
): Promise<FileHandle> {
  const realRoot = await resolveAllowedRoot(allowedRoot, allowInlineHint);

  if (!relativePath || relativePath.includes('\0')) {
    throw new SafeFsError('Invalid file path.');
  }
  if (path.isAbsolute(relativePath)) {
    throw new SafeFsError('Absolute paths are not permitted.');
  }
  const segments = relativePath.split(/[\\/]+/);
  if (segments.some((segment) => segment === '..')) {
    throw new SafeFsError('Parent directory traversal (..) is not permitted.');
  }

  const ext = path.extname(relativePath).toLowerCase();
  if (!allowedExtensions.has(ext)) {
    const list = [...allowedExtensions].sort().join(', ');
    throw new SafeFsError(`Unsupported file extension "${ext}". Allowed: ${list}.`);
  }

  const candidate = path.resolve(realRoot, relativePath);
  if (candidate === realRoot || !candidate.startsWith(realRoot + path.sep)) {
    throw new SafeFsError('Resolved path escapes the configured --allowed-root directory.');
  }

  // Walk every path segment inside realRoot with lstat before calling realpath,
  // rejecting both leaf symlinks (including broken symlinks) and intermediate directory symlinks.
  const relFromRoot = path.relative(realRoot, candidate);
  const parts = relFromRoot.split(path.sep).filter(Boolean);
  if (parts.length === 0) {
    throw new SafeFsError('Invalid file path.');
  }

  let current = realRoot;
  let leafStats: Awaited<ReturnType<typeof lstat>> | null = null;
  for (let i = 0; i < parts.length; i += 1) {
    current = path.join(current, parts[i]);
    let st: Awaited<ReturnType<typeof lstat>>;
    try {
      st = await lstat(current);
    } catch (err) {
      throw mapFsError(err, relativePath);
    }
    if (st.isSymbolicLink()) {
      throw new SafeFsError('Symbolic links are not permitted.');
    }
    if (i < parts.length - 1) {
      if (!st.isDirectory()) {
        throw new SafeFsError(`Invalid file path: "${relativePath}".`);
      }
    } else {
      leafStats = st;
    }
  }

  if (!leafStats || !leafStats.isFile()) {
    throw new SafeFsError('Target path is not a regular file.');
  }
  if (leafStats.size > MAX_FILE_BYTES) {
    throw new SafeFsError(`File exceeds maximum size of ${MAX_FILE_BYTES} bytes.`);
  }

  let realTarget: string;
  try {
    realTarget = await realpath(candidate);
  } catch (err) {
    throw mapFsError(err, relativePath);
  }

  if (realTarget !== realRoot && !realTarget.startsWith(realRoot + path.sep)) {
    throw new SafeFsError('Resolved path escapes the configured --allowed-root directory.');
  }

  const openFlags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0);
  let handle: FileHandle;
  try {
    handle = await open(realTarget, openFlags);
  } catch (err) {
    throw mapFsError(err, relativePath);
  }

  try {
    const fileStats = await handle.stat();
    if (!fileStats.isFile() || fileStats.size > MAX_FILE_BYTES) {
      throw new SafeFsError('Target file failed regular-file or size check.');
    }
    return handle;
  } catch (err) {
    await handle.close();
    throw mapFsError(err, relativePath);
  }
}

export async function readAllowedTextFile(
  allowedRoot: string | null,
  relativePath: string,
  allowInlineHint = true
): Promise<string> {
  const handle = await openAllowedFile(allowedRoot, relativePath, ALLOWED_TEXT_EXTENSIONS, allowInlineHint);
  try {
    return await handle.readFile({ encoding: 'utf8' });
  } catch (err) {
    throw mapFsError(err, relativePath);
  } finally {
    await handle.close();
  }
}

export async function readAllowedBinaryFile(
  allowedRoot: string | null,
  relativePath: string,
  allowedExtensions: ReadonlySet<string> = DEFAULT_BINARY_EXTENSIONS,
  allowInlineHint = false
): Promise<Uint8Array> {
  const handle = await openAllowedFile(allowedRoot, relativePath, allowedExtensions, allowInlineHint);
  try {
    const buffer = await handle.readFile();
    if (buffer.byteLength > MAX_FILE_BYTES) {
      throw new SafeFsError(`File exceeds maximum size of ${MAX_FILE_BYTES} bytes.`);
    }
    return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  } catch (err) {
    throw mapFsError(err, relativePath);
  } finally {
    await handle.close();
  }
}

export async function listAllowedFiles(
  allowedRoot: string | null,
  options?: { maxDepth?: number; maxEntries?: number }
): Promise<ListAllowedFilesResult> {
  const realRoot = await resolveAllowedRoot(allowedRoot, false);
  const maxDepth = Math.max(0, Math.min(options?.maxDepth ?? MAX_LIST_DEPTH, MAX_LIST_DEPTH));
  const maxEntries = Math.max(1, Math.min(options?.maxEntries ?? MAX_LIST_ENTRIES, MAX_LIST_ENTRIES));

  const files: AllowedFileEntry[] = [];
  let truncated = false;
  let entryCapReached = false;

  async function walk(currentDir: string, relParts: string[], depth: number): Promise<void> {
    if (entryCapReached) {
      return;
    }

    let entries: Dirent<string>[];
    try {
      entries = await readdir(currentDir, { withFileTypes: true });
    } catch (err) {
      if (relParts.length === 0) {
        throw new SafeFsError('Configured --allowed-root directory is not accessible.');
      }
      throw mapFsError(err, relParts.join('/'));
    }

    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.isSymbolicLink()) {
        continue;
      }

      const nextParts = [...relParts, entry.name];
      const relPosix = nextParts.join('/');
      const fullPath = path.join(currentDir, entry.name);

      let st: Awaited<ReturnType<typeof lstat>>;
      try {
        st = await lstat(fullPath);
      } catch (err) {
        throw mapFsError(err, relPosix);
      }

      if (st.isSymbolicLink()) {
        continue;
      }

      if (st.isDirectory()) {
        if (depth >= maxDepth) {
          truncated = true;
          continue;
        }
        await walk(fullPath, nextParts, depth + 1);
        if (entryCapReached) {
          return;
        }
      } else if (st.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (!ALL_ALLOWED_EXTENSIONS.has(ext)) {
          continue;
        }
        if (files.length >= maxEntries) {
          truncated = true;
          entryCapReached = true;
          return;
        }
        files.push({
          path: relPosix,
          extension: ext,
          byteLength: st.size,
        });
      }
    }
  }

  await walk(realRoot, [], 0);
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  return {
    files,
    count: files.length,
    truncated,
    maxDepth,
    maxEntries,
  };
}
