import { lstat, open, realpath } from 'node:fs/promises';
import path from 'node:path';

export const MAX_FILE_BYTES = 25 * 1024 * 1024;
const ALLOWED_EXTENSIONS = new Set(['.txt', '.md', '.csv', '.json']);

export class SafeFsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SafeFsError';
  }
}

export async function readAllowedTextFile(allowedRoot: string | null, relativePath: string): Promise<string> {
  if (!allowedRoot) {
    throw new SafeFsError('Local file reads are disabled. Pass --allowed-root <dir> at startup or use inline text.');
  }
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
  if (!ALLOWED_EXTENSIONS.has(ext)) {
    throw new SafeFsError(`Unsupported file extension "${ext}". Allowed: .txt, .md, .csv, .json.`);
  }

  const realRoot = await realpath(allowedRoot);
  const candidate = path.resolve(realRoot, relativePath);
  const realTarget = await realpath(candidate);

  if (realTarget !== realRoot && !realTarget.startsWith(realRoot + path.sep)) {
    throw new SafeFsError('Resolved path escapes the configured --allowed-root directory.');
  }

  const linkStats = await lstat(candidate);
  if (linkStats.isSymbolicLink()) {
    throw new SafeFsError('Symbolic links are not permitted.');
  }
  if (!linkStats.isFile()) {
    throw new SafeFsError('Target path is not a regular file.');
  }
  if (linkStats.size > MAX_FILE_BYTES) {
    throw new SafeFsError(`File exceeds maximum size of ${MAX_FILE_BYTES} bytes.`);
  }

  const handle = await open(realTarget, 'r');
  try {
    const fileStats = await handle.stat();
    if (!fileStats.isFile() || fileStats.size > MAX_FILE_BYTES) {
      throw new SafeFsError('Target file failed regular-file or size check.');
    }
    return await handle.readFile({ encoding: 'utf8' });
  } finally {
    await handle.close();
  }
}
