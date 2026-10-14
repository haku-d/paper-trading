import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { isAbsolute, join, parse, resolve, sep } from "node:path";
import { TextDecoder } from "node:util";

const MAX_INPUT_BYTES = 32 * 1024 * 1024;
const READ_CHUNK_BYTES = 64 * 1024;

/** Only fixed, safe reader messages should be exposed by the CLI. */
export class PaeHistoryFileError extends Error {}

function validateLocalPath(path: string): void {
  const driveAbsolute = /^[a-z]:[\\/]/i.test(path);
  const withoutDrive = driveAbsolute ? path.slice(2) : path;
  if (
    !path.trim() || /[\x00-\x1f]/.test(path) ||
    /^[\\/]{2}/.test(path) ||
    /^[\\/]\?\?[\\/]/.test(path) ||
    /^[\\/](?:Device|DosDevices|GLOBAL\?\?)[\\/]/i.test(path) ||
    withoutDrive.includes(":")
  ) throw new PaeHistoryFileError("Input path must be an ordinary local filesystem path");

  for (const component of withoutDrive.split(/[\\/]+/)) {
    const stem = component.split(".")[0].trimEnd();
    if (/^(?:CON|PRN|AUX|NUL|CLOCK\$|CONIN\$|CONOUT\$|COM[1-9¹²³]|LPT[1-9¹²³])$/i.test(stem)) {
      throw new PaeHistoryFileError("Input path cannot contain DOS reserved names");
    }
  }
}

async function checkedLocalPath(input: string): Promise<string> {
  // Validate before normalization: it must not erase an unsafe component or namespace.
  validateLocalPath(input);
  const absolute = isAbsolute(input) ? input : `${process.cwd()}${sep}${input}`;
  validateLocalPath(absolute);
  const root = parse(absolute).root;
  let current = resolve(root);
  validateLocalPath(current);
  let stat = await lstat(current);
  if (stat.isSymbolicLink()) throw new PaeHistoryFileError("Input path cannot contain symbolic links or junctions");
  const components = absolute.slice(root.length).split(process.platform === "win32" ? /[\\/]+/ : /\/+/).filter(Boolean);
  for (const component of components) {
    if (!stat.isDirectory()) throw new PaeHistoryFileError("Input must be a regular file");
    // Resolve one component at a time, so link/../file cannot bypass the link check.
    current = join(current, component);
    stat = await lstat(current);
    if (stat.isSymbolicLink()) throw new PaeHistoryFileError("Input path cannot contain symbolic links or junctions");
  }
  if (!stat.isFile()) throw new PaeHistoryFileError("Input must be a regular file");
  return current;
}

/**
 * Read an explicitly selected regular file; never follow symlinks/junctions.
 * Operators must ensure the filesystem is local: drive mounts can be remote.
 * Component checks are not atomic with open; local OS paths must not be replaced
 * concurrently. This is a read-only CLI, not a filesystem authorization boundary.
 */
export async function readLocalPaeHistoryFile(input: string): Promise<string> {
  const path = await checkedLocalPath(input);
  const handle = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw new PaeHistoryFileError("Input must be a regular file");
    if (stat.size > MAX_INPUT_BYTES) throw new PaeHistoryFileError("Input exceeds 32 MiB");
    // ignoreBOM preserves the actual BOM instead of stripping bytes from the hash input.
    const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
    const decode = (bytes: Uint8Array, stream: boolean): string => {
      try {
        return decoder.decode(bytes, { stream });
      } catch {
        throw new PaeHistoryFileError("Input must be valid UTF-8");
      }
    };
    const buffer = Buffer.alloc(READ_CHUNK_BYTES);
    const chunks: string[] = [];
    let total = 0;
    while (total <= MAX_INPUT_BYTES) {
      const length = Math.min(buffer.length, MAX_INPUT_BYTES + 1 - total);
      const { bytesRead } = await handle.read(buffer, 0, length, null);
      if (bytesRead === 0) break;
      total += bytesRead;
      if (total > MAX_INPUT_BYTES) throw new PaeHistoryFileError("Input exceeds 32 MiB");
      chunks.push(decode(buffer.subarray(0, bytesRead), true));
    }
    chunks.push(decode(new Uint8Array(0), false));
    return chunks.join("");
  } finally {
    await handle.close();
  }
}
