export const MAX_TIME = 4_000_000_000;
export const KINDS = ["place", "name", "foot", "shuttle", "bulletin"] as const;
export type Kind = typeof KINDS[number];

export type Place = {
  type: "place";
  id: string;
  floor: number;
  role: "terminal" | "station" | "gate";
  opens: number;
  closes: number;
};
export type Name = {
  type: "name";
  id: string;
  place: string;
  channel: string;
  title: string;
  from: number;
  to: number;
};
export type Foot = {
  type: "foot";
  id: string;
  a: string;
  b: string;
  minutes: number;
  stepFree: boolean;
  from: number;
  to: number;
};
export type Shuttle = {
  type: "shuttle";
  id: string;
  a: string;
  b: string;
  first: number;
  last: number;
  every: number;
  ride: number;
  stepFree: boolean;
};
export type Bulletin = {
  type: "bulletin";
  id: string;
  target: string;
  from: number;
  to: number;
  message: string;
};
export type Fact = Place | Name | Foot | Shuttle | Bulletin;
const CONTROL = /[\p{Cc}\p{Cs}]/u;

export function fields(value: unknown, expected: readonly string[]) {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length !== expected.length
      || !expected.every(key => Object.hasOwn(value, key))) throw new TypeError("unexpected fields in object");
  return value as { [key: string]: unknown };
}

export function key(value: unknown) {
  if (typeof value !== "string" || !/^[A-Z][A-Z0-9_-]{0,31}$/.test(value)) throw new RangeError("invalid directory key");
  return value;
}

export function bound(value: unknown, min: number, max: number, name: string) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new RangeError(name + " outside permitted range");
  }
  return value;
}

export function label(input: unknown, max: number) {
  if (typeof input !== "string" || !input.trim() || Buffer.byteLength(input) > max || CONTROL.test(input)
      || input !== input.normalize("NFC")) throw new RangeError("invalid printable value");
  return input;
}

function flag(input: unknown) {
  if (typeof input !== "boolean") throw new TypeError("invalid accessibility flag");
  return input;
}

function endpoints(first: unknown, second: unknown) {
  const a = key(first), b = key(second);
  if (a === b) throw new RangeError("connection starts and ends at the same place");
  return { a, b };
}

function period(first: unknown, second: unknown) {
  const from = bound(first, 0, MAX_TIME - 1, "effective time");
  return { from, to: bound(second, from + 1, MAX_TIME, "expiry time") };
}

export function decodeFact(kind: Kind, input: unknown): Fact {
  const head = input as { type?: unknown } | null;
  if (head?.type !== kind) throw new RangeError("record belongs to another section type");
  switch (kind) {
    case "place": {
      const row = fields(head, ["type", "id", "floor", "role", "opens", "closes"]);
      const floor = bound(row.floor, -4, 30, "floor");
      const role = row.role;
      if (role !== "terminal" && role !== "station" && role !== "gate") throw new RangeError("unknown place role");
      const time = period(row.opens, row.closes);
      return { type: kind, id: key(row.id), floor, role, opens: time.from, closes: time.to };
    }
    case "name": {
      const row = fields(head, ["type", "id", "place", "channel", "title", "from", "to"]);
      return { type: kind, id: key(row.id), place: key(row.place), channel: key(row.channel),
        title: label(row.title, 120), ...period(row.from, row.to) };
    }
    case "foot": {
      const row = fields(head, ["type", "id", "a", "b", "minutes", "stepFree", "from", "to"]);
      return { type: kind, id: key(row.id), ...endpoints(row.a, row.b), minutes: bound(row.minutes, 1, 180, "walk minutes"),
        stepFree: flag(row.stepFree), ...period(row.from, row.to) };
    }
    case "shuttle": {
      const row = fields(head, ["type", "id", "a", "b", "first", "last", "every", "ride", "stepFree"]);
      const first = bound(row.first, 0, MAX_TIME - 1, "first shuttle");
      const last = bound(row.last, first, MAX_TIME - 1, "last shuttle");
      const ride = bound(row.ride, 1, Math.min(180, MAX_TIME - last), "shuttle journey");
      return { type: kind, id: key(row.id), ...endpoints(row.a, row.b), first, last,
        every: bound(row.every, 1, 120, "frequency"), ride, stepFree: flag(row.stepFree) };
    }
    case "bulletin": {
      const row = fields(head, ["type", "id", "target", "from", "to", "message"]);
      return { type: kind, id: key(row.id), target: key(row.target), ...period(row.from, row.to), message: label(row.message, 250) };
    }
  }
}

export function active(from: number, to: number, t: number) {
  return t >= from && t < to;
}
