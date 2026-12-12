import { createHash } from "node:crypto";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import { bound, decodeFact, KINDS, type Kind, type Fact } from "./model.js";

export const PACK_LIMIT = 4 * 1024 * 1024;
export const SECTION_LIMIT = 256 * 1024;
export const UNPACK_LIMIT = 8 * 1024 * 1024;
export const HEADER_BYTES = 16;
export const DIR_BYTES = 20;
export const SECTION_COUNT = 96;
const BANNER = Buffer.from("WFPK");
const ROWS = 1024;
const text = new TextDecoder("utf-8", { fatal: true });
export type Section = { id: number; kind: Kind; zipped: boolean; records: Fact[] };
export type SourceRange = { section: number; start: number; end: number; hash: string };
type Directory = { id: number; kind: Kind; compressed: boolean; offset: number; length: number; plain: number; check: number };
type ReadSection = { records: Fact[]; position: SourceRange };
type Issue = { section: number | null; offset: number; reason: string };

export function digest(bytes: Uint8Array | string) {
  return createHash("sha256").update(bytes).digest("hex");
}

function checksum(bytes: Buffer) {
  return createHash("sha256").update(bytes).digest().readUInt32BE();
}

function material(bytes: Buffer, row: Directory) {
  const chunk = bytes.subarray(row.offset, row.offset + row.length);
  if (checksum(chunk) !== row.check) throw new RangeError("section does not match its check value");
  let unpacked = chunk;
  if (row.compressed) {
    const result = inflateRawSync(chunk,{maxOutputLength:row.plain,info:true}) as unknown as {buffer:Buffer;engine:{bytesWritten:number}};
    if (result.engine.bytesWritten!==chunk.length) throw new RangeError("surplus bytes follow the compressed section");
    unpacked=result.buffer;
  }
  if (unpacked.length !== row.plain) throw new RangeError("section differs from declared decoded size");
  const result: unknown = JSON.parse(text.decode(unpacked));
  if (!Array.isArray(result) || result.length < 1 || result.length > ROWS) throw new RangeError("section record count outside limits");
  const records = result.map(item => decodeFact(row.kind, item));
  if (new Set(records.map(x => x.id)).size !== records.length) throw new RangeError("section repeats a record key");
  return { records, position: { section: row.id, start: row.offset, end: row.offset + row.length, hash: digest(chunk) } };
}

export function unpack(bytes: Buffer) {
  let edition: number | null = null;
  const issues: Issue[] = [];
  const sections: ReadSection[] = [];
  const done = () => ({ edition, issues, sections, physical: bytes.length });
  function stop(reason: string, offset: number) {
    issues.push({ section: null, offset, reason });
    return done();
  }
  if (bytes.length < HEADER_BYTES || bytes.length > PACK_LIMIT || !bytes.subarray(0, 4).equals(BANNER)) {
    return stop("bundle length or header signature is invalid", 0);
  }
  if ((bytes[4] !== 1 && bytes[4] !== 2) || bytes[5] !== 0) return stop("unsupported bundle edition", 4);
  const count = bytes.readUInt16BE(6);
  const end = HEADER_BYTES + count * DIR_BYTES;
  if (!count || count > SECTION_COUNT || end > bytes.length) return stop("directory is incomplete", 6);
  if (bytes.readUInt32BE(8) !== end || bytes.readUInt32BE(12) !== checksum(bytes.subarray(HEADER_BYTES, end))) {
    return stop("directory could not be verified", HEADER_BYTES);
  }
  edition = bytes[4];
  const entries: Directory[] = [];
  let previous = end;
  let expanded = 0;
  let id = 0;
  for (let i = 0, at = HEADER_BYTES; i < count; i++, at += DIR_BYTES) {
    const section = bytes.readUInt16BE(at);
    const kind = KINDS[bytes[at + 2]];
    const flags = bytes[at + 3];
    const offset = bytes.readUInt32BE(at + 4);
    const length = bytes.readUInt32BE(at + 8);
    const plain = bytes.readUInt32BE(at + 12);
    if (!kind || section <= id || flags > 1 || (edition === 1 && flags === 1) || offset !== previous
        || !length || length > SECTION_LIMIT || !plain || plain > SECTION_LIMIT || (!flags && plain !== length)) {
      return stop("directory contains an inconsistent section", at);
    }
    const consumed = offset + length;
    expanded += plain;
    if (consumed > PACK_LIMIT || expanded > UNPACK_LIMIT) return stop("section exceeds the package budget", at);
    entries.push({ id: section, kind, compressed: flags === 1, offset, length, plain, check: bytes.readUInt32BE(at + 16) });
    id = section;
    previous = consumed;
  }
  if (previous < bytes.length) return stop("unregistered bytes follow the directory", previous);
  for (const row of entries) {
    if (row.offset + row.length > bytes.length) {
      issues.push({ section: row.id, offset: row.offset, reason: "declared section is not fully present" });
      continue;
    }
    try {
      sections.push(material(bytes, row));
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      issues.push({ section: row.id, offset: row.offset, reason: error.message });
    }
  }
  return done();
}

function encodeEntries(input: Section[], edition: 1 | 2) {
  const list = [...input].sort((a, b) => a.id - b.id);
  const encoded = [];
  let total = 0;
  for (const row of list) {
    bound(row.id, 1, 65535, "section identifier");
    bound(row.records.length, 1, ROWS, "section row count");
    if (edition === 1 && row.zipped) throw new RangeError("older edition has no compressed sections");
    const records = row.records.map(item => decodeFact(row.kind, item));
    if (new Set(records.map(x => x.id)).size !== records.length) throw new RangeError("section has duplicate identities");
    const plain = Buffer.from(JSON.stringify(records));
    const data = row.zipped ? deflateRawSync(plain) : plain;
    total += plain.length;
    if (plain.length > SECTION_LIMIT || data.length > SECTION_LIMIT || total > UNPACK_LIMIT) {
      throw new RangeError("section data exceeds byte allowance");
    }
    encoded.push({ ...row, plain: plain.length, data });
  }
  if (new Set(list.map(item => item.id)).size !== list.length) throw new RangeError("directory repeats a section id");
  return encoded;
}

export function pack(input: Section[], edition: 1 | 2) {
  bound(edition, 1, 2, "edition");
  bound(input.length, 1, SECTION_COUNT, "directory count");
  const entries = encodeEntries(input, edition);
  const prefix = Buffer.alloc(HEADER_BYTES + DIR_BYTES * input.length);
  BANNER.copy(prefix);
  prefix[4] = edition;
  prefix.writeUInt16BE(input.length, 6);
  prefix.writeUInt32BE(prefix.length, 8);
  let offset = prefix.length;
  for (const [i, item] of entries.entries()) {
    const start = HEADER_BYTES + i * DIR_BYTES;
    prefix.writeUInt16BE(item.id, start);
    prefix[start + 2] = KINDS.indexOf(item.kind);
    prefix[start + 3] = Number(item.zipped);
    prefix.writeUInt32BE(offset, start + 4);
    prefix.writeUInt32BE(item.data.length, start + 8);
    prefix.writeUInt32BE(item.plain, start + 12);
    prefix.writeUInt32BE(checksum(item.data), start + 16);
    offset += item.data.length;
    if (offset > PACK_LIMIT) throw new RangeError("encoded package exceeds physical allowance");
  }
  prefix.writeUInt32BE(checksum(prefix.subarray(HEADER_BYTES)), 12);
  return Buffer.concat([prefix, ...entries.map(item => item.data)], offset);
}
