import { constants, type Stats } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, parse, relative, resolve, sep } from "node:path";
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return { ...actual, lstat: vi.fn(actual.lstat), open: vi.fn(actual.open), readlink: vi.fn(actual.readlink) };
});

import { lstat, open, readlink } from "node:fs/promises";
import { readLocalPaeHistoryFile } from "../pae-history-file";

const realFs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
const MAX_BYTES = 32 * 1024 * 1024;
let directory: string;

beforeEach(async () => {
  vi.mocked(lstat).mockReset().mockImplementation(realFs.lstat);
  vi.mocked(open).mockReset().mockImplementation(realFs.open);
  vi.mocked(readlink).mockReset().mockImplementation(realFs.readlink);
  directory = await realFs.mkdtemp(join(tmpdir(), "pae-file-"));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await realFs.rm(directory, { recursive: true, force: true });
});

function fakeStat(overrides: Partial<Stats> = {}): Stats {
  return { size: 0, isSymbolicLink: () => false, isFile: () => true, isDirectory: () => true, ...overrides } as Stats;
}
function mockHandle(stat = fakeStat()) {
  const handle = {
    stat: vi.fn().mockResolvedValue(stat),
    read: vi.fn().mockResolvedValue({ bytesRead: 0 }),
    close: vi.fn().mockResolvedValue(undefined),
  };
  vi.mocked(lstat).mockResolvedValue(fakeStat());
  vi.mocked(open).mockResolvedValue(handle as unknown as FileHandle);
  return handle;
}

describe("readLocalPaeHistoryFile", () => {
  it("reads exact valid UTF-8, including BOM, whitespace, Unicode and literal replacement characters", async () => {
    const text = '\uFEFF{ "name": "café 東京 😀 \uFFFD" }\r\n';
    const bytes = Buffer.from(text, "utf8");
    const file = join(directory, "history.json");
    await realFs.writeFile(file, bytes);
    const result = await readLocalPaeHistoryFile(file);
    expect(result).toBe(text);
    expect(createHash("sha256").update(result).digest("hex")).toBe(createHash("sha256").update(bytes).digest("hex"));
  });
  it("supports empty files and ordinary relative paths with parent traversal", async () => {
    await realFs.mkdir(join(directory, "nested"));
    const file = join(directory, "empty.json");
    await realFs.writeFile(file, "");
    const path = relative(process.cwd(), directory) + sep + "nested" + sep + ".." + sep + "empty.json";
    expect(await readLocalPaeHistoryFile(path)).toBe("");
  });
  it.each([
    [0xff], [0xfe], [0xc0, 0xaf], [0xe2, 0x82], [0xed, 0xa0, 0x80], [0xf4, 0x90, 0x80, 0x80],
  ])("rejects malformed UTF-8 bytes %j rather than repairing them", async (...bytes) => {
    const file = join(directory, "invalid.json");
    await realFs.writeFile(file, Buffer.from(bytes));
    await expect(readLocalPaeHistoryFile(file)).rejects.toThrow(/UTF-8/);
  });
  it("decodes multi-byte characters across read boundaries", async () => {
    const file = join(directory, "chunked.json");
    const text = "a".repeat(64 * 1024 - 1) + "😀東京";
    await realFs.writeFile(file, text);
    expect(await readLocalPaeHistoryFile(file)).toBe(text);
  });
  it("accepts exactly 32 MiB and rejects larger sparse files", async () => {
    const file = join(directory, "sparse.json");
    const handle = await realFs.open(file, "w");
    try { await handle.truncate(MAX_BYTES); } finally { await handle.close(); }
    expect((await readLocalPaeHistoryFile(file)).length).toBe(MAX_BYTES);
    await realFs.truncate(file, MAX_BYTES + 1);
    await expect(readLocalPaeHistoryFile(file)).rejects.toThrow(/32 MiB/);
  });
  it("rejects directories and missing paths", async () => {
    await expect(readLocalPaeHistoryFile(directory)).rejects.toThrow(/regular file/);
    await expect(readLocalPaeHistoryFile(join(directory, "missing.json"))).rejects.toThrow();
  });
  it.each([
    "", "   ", "\\\\server\\share\\history.json", "//server/share/history.json", "/\\server/share/history.json",
    "\\/server/share/history.json", "\\\\?\\UNC\\server\\share\\history.json", "\\\\?\\C:\\history.json",
    "\\\\.\\pipe\\history", "\\??\\C:\\history.json", "\\Device\\HarddiskVolume1\\history.json",
    "https://example.com/history.json", "file:///C:/history.json", "smb://server/share/history.json",
    "file:history.json", "C:relative.json", "history.json:stream", "C:\\history.json:stream",
    "dir/../NUL.json", "CON", "aux.txt", "PRN.json", "NUL .json", "COM1", "LPT9.log", "COM¹.txt",
    "dir/CONIN$", "CONOUT$.json", "CLOCK$", "dir/NUL/../history.json", "history\u0000.json",
  ])("rejects unsafe lexical path %j before any filesystem access", async (path) => {
    await expect(readLocalPaeHistoryFile(path)).rejects.toThrow(/path/);
    expect(lstat).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    expect(readlink).not.toHaveBeenCalled();
  });
  it.each(["network-target", "loop", "junction"])("rejects a mocked %s link component without following or opening it", async () => {
    const link = join(directory, "link");
    vi.mocked(lstat).mockImplementation(async (path) => {
      if (String(path) === link) return fakeStat({ isSymbolicLink: () => true });
      return fakeStat();
    });
    await expect(readLocalPaeHistoryFile(join(link, "history.json"))).rejects.toThrow(/symbolic links|junctions/);
    expect(open).not.toHaveBeenCalled();
    expect(readlink).not.toHaveBeenCalled();
    expect(vi.mocked(lstat).mock.calls.some(([path]) => String(path).startsWith(link + sep))).toBe(false);
  });
  it("rejects an unsafe working directory before filesystem access for a relative path", async () => {
    vi.spyOn(process, "cwd").mockReturnValue("\\\\server\\share");
    await expect(readLocalPaeHistoryFile("history.json")).rejects.toThrow(/path/);
    expect(lstat).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
  });
  it("rejects a link in the final file component before opening", async () => {
    const file = join(directory, "history.json");
    vi.mocked(lstat).mockImplementation(async (path) => fakeStat({ isSymbolicLink: () => String(path) === file }));
    await expect(readLocalPaeHistoryFile(file)).rejects.toThrow(/symbolic links|junctions/);
    expect(open).not.toHaveBeenCalled();
    expect(readlink).not.toHaveBeenCalled();
  });
  it("rejects a real directory junction or symlink without following it", async () => {
    const target = join(directory, "target");
    const link = join(directory, "link");
    await realFs.mkdir(target);
    await realFs.writeFile(join(target, "history.json"), "{}");
    try {
      await realFs.symlink(target, link, process.platform === "win32" ? "junction" : "dir");
    } catch (error) {
      if (!["EPERM", "EACCES"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
      // Still exercise rejection when the host cannot create links; never skip the test.
      vi.mocked(lstat).mockImplementation(async (path) => String(path) === link
        ? fakeStat({ isSymbolicLink: () => true }) : realFs.lstat(path));
    }
    await expect(readLocalPaeHistoryFile(join(link, "history.json"))).rejects.toThrow(/symbolic links|junctions/);
    expect(open).not.toHaveBeenCalled();
    expect(readlink).not.toHaveBeenCalled();
  });
  it("does not normalize away a symlink before a parent traversal", async () => {
    const link = join(directory, "link");
    vi.mocked(lstat).mockImplementation(async (path) => fakeStat({ isSymbolicLink: () => String(path) === link }));
    await expect(readLocalPaeHistoryFile(link + sep + ".." + sep + "history.json")).rejects.toThrow(/symbolic links|junctions/);
    expect(open).not.toHaveBeenCalled();
  });
  it("checks the final component and every ancestor sequentially before opening", async () => {
    const file = join(directory, "history.json");
    const calls: string[] = [];
    vi.mocked(lstat).mockImplementation(async (path) => { calls.push(String(path)); return fakeStat(); });
    const handle = mockHandle();
    vi.mocked(lstat).mockImplementation(async (path) => { calls.push(String(path)); return fakeStat(); });
    await readLocalPaeHistoryFile(file);
    const root = parse(resolve(file)).root;
    expect(calls[0]).toBe(root);
    expect(calls.at(-1)).toBe(resolve(file));
    for (let i = 1; i < calls.length; i++) expect(calls[i].startsWith(calls[i - 1])).toBe(true);
    expect(vi.mocked(lstat).mock.invocationCallOrder.at(-1)).toBeLessThan(vi.mocked(open).mock.invocationCallOrder[0]);
    expect(handle.close).toHaveBeenCalledOnce();
  });
  it("opens read-only and nonblocking when supported, then checks the opened file", async () => {
    const handle = mockHandle(fakeStat({ isFile: () => false }));
    await expect(readLocalPaeHistoryFile(join(directory, "fifo"))).rejects.toThrow(/regular file/);
    const flags = vi.mocked(open).mock.calls[0][1];
    expect(flags).toBe(constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
    expect(handle.close).toHaveBeenCalledOnce();
    expect(handle.read).not.toHaveBeenCalled();
  });
  it.each(["stat", "read", "oversized", "decode"])("closes the opened handle after %s failure", async (failure) => {
    const handle = mockHandle();
    if (failure === "stat") handle.stat.mockRejectedValue(new Error("stat failed"));
    if (failure === "read") handle.read.mockRejectedValue(new Error("read failed"));
    if (failure === "oversized") handle.stat.mockResolvedValue(fakeStat({ size: MAX_BYTES + 1 }));
    if (failure === "decode") handle.read.mockImplementation(async (buffer: Buffer) => {
      buffer[0] = 0xff;
      return { bytesRead: 1 };
    });
    await expect(readLocalPaeHistoryFile(join(directory, "history.json"))).rejects.toThrow();
    expect(handle.close).toHaveBeenCalledOnce();
  });
  it("bounds reads to 32 MiB plus one byte even if the file grows forever after stat", async () => {
    const handle = mockHandle(fakeStat({ size: 1 }));
    let total = 0;
    handle.read.mockImplementation(async (buffer: Buffer, offset: number, length: number) => {
      expect(buffer.length).toBeLessThanOrEqual(64 * 1024);
      buffer.fill(0x61, offset, offset + length);
      total += length;
      return { bytesRead: length };
    });
    await expect(readLocalPaeHistoryFile(join(directory, "growing.json"))).rejects.toThrow(/32 MiB/);
    expect(total).toBe(MAX_BYTES + 1);
    expect(handle.close).toHaveBeenCalledOnce();
  });
  it("handles partial reads without truncating the text and closes on success", async () => {
    const handle = mockHandle();
    let i = 0;
    handle.read.mockImplementation(async (buffer: Buffer) => {
      if (i === 3) return { bytesRead: 0 };
      buffer[0] = [0xe2, 0x82, 0xac][i++];
      return { bytesRead: 1 };
    });
    expect(await readLocalPaeHistoryFile(join(directory, "partial.json"))).toBe("€");
    expect(handle.close).toHaveBeenCalledOnce();
  });
});
