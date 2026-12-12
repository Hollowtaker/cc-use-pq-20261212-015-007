import { open, realpath } from "node:fs/promises";
import { PACK_LIMIT, unpack, digest, type SourceRange } from "./archive.js";
import { fields, key, type Fact } from "./model.js";

const INPUT_LIMIT = 20 * 1024 * 1024;
const SOURCES = 24;
const FACTS = 30_000;
export type Origin = SourceRange & { bundle: string };
export type Observation = { data: Fact; at: Origin };
export type Input = { id: string; bytes: Buffer };
export type Asset = { id: string; path: string };

function unique<T extends { id: string }>(items: readonly T[]) {
  if (!items.length || items.length > SOURCES) throw new RangeError("bundle count outside limits");
  const found = items.map(row => ({ ...row, id: key(row.id) }));
  if (new Set(found.map(row => row.id)).size !== found.length) throw new RangeError("duplicate bundle identity");
  return found.sort((a, b) => a.id.localeCompare(b.id, "en"));
}

export function assets(input: unknown) {
  if (!Array.isArray(input)) throw new TypeError("manifest must contain a list of bundles");
  return unique(input.map(item => {
    const known = fields(item, ["id", "path"]);
    if (typeof known.path !== "string" || !known.path || known.path.includes("\0")) throw new TypeError("bundle path required");
    return { id: key(known.id), path: known.path };
  }));
}

export function intake(input: readonly Input[]) {
  let physical = 0;
  const items: Observation[] = [];
  const files = [];
  for (const file of unique(input)) {
    physical += file.bytes.length;
    if (physical > INPUT_LIMIT) throw new RangeError("bundle set exceeds physical byte allowance");
    const loaded = unpack(file.bytes);
    files.push({ bundle: file.id, edition: loaded.edition, sections: loaded.sections.length,
      bytes: loaded.physical, digest: digest(file.bytes), issues: loaded.issues });
    for (const row of loaded.sections) {
      const at = { bundle: file.id, ...row.position };
      if (items.length+row.records.length>FACTS) throw new RangeError("bundle set exceeds decoded record allowance");
      for (const data of row.records) items.push({ data, at });
    }
  }
  return { physical, files, items };
}

export async function fixedRead(path: string, limit: number, range?: { start: number; end: number }) {
  const file = await open(path, "r");
  try {
    const original = await file.stat();
    if (!original.isFile() || original.size > limit) throw new RangeError("bundle is not a file within its byte allowance");
    const { start, end } = range ?? { start: 0, end: original.size };
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start > end || end > original.size) {
      throw new RangeError("byte range not present in bundle");
    }
    const result = Buffer.alloc(end - start);
    let n = 0;
    while (n < result.length) {
      const resultPage = await file.read(result, n, result.length - n, start + n);
      if (!resultPage.bytesRead) throw new Error("bundle was clipped while being read");
      n += resultPage.bytesRead;
    }
    const current = await file.stat();
    if (original.mtimeMs !== current.mtimeMs || original.ctimeMs !== current.ctimeMs || original.size !== current.size) {
      throw new Error("bundle changed while being read");
    }
    return result;
  } finally {
    await file.close();
  }
}

export async function manifest(name: string) {
  const data = await fixedRead(name, 64 * 1024);
  return assets(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(data)));
}

export async function openSet(ticket: readonly Asset[]) {
  const arranged = unique(ticket);
  const inputs = [];
  const names = new Map<string, string>();
  let left = INPUT_LIMIT;
  for (const row of arranged) {
    const source = await realpath(row.path);
    const bytes = await fixedRead(source, Math.min(left, PACK_LIMIT));
    inputs.push({ id: row.id, bytes });
    names.set(row.id, source);
    left -= bytes.length;
  }
  const state = intake(inputs);
  return { state, current:inputs, locate: async (at: Origin) => {
    const path = names.get(at.bundle);
    if (!path) return null;
    try {
      const found = await fixedRead(path, PACK_LIMIT, at);
      return digest(found) === at.hash ? found : null;
    } catch (error) {
      if (error instanceof Error) return null;
      throw error;
    }
  } };
}
