import { active, bound, key, MAX_TIME, type Kind, type Fact, type Place, type Name, type Foot, type Shuttle, type Bulletin } from "../package/model.js";
import type { Observation, Origin } from "../package/intake.js";

export type Known<T> = { data: T; sources: Origin[] };
type Collisions = { kind: Kind; id: string; alternatives: number; proof: Origin[] };
type World = { place: Place; name: Name; foot: Foot; shuttle: Shuttle; bulletin: Bulletin };

export function sources(proof: Iterable<Origin>) {
  const distinct = new Map<string, Origin>();
  for (const place of proof) {
    const external = [place.bundle, place.section, place.start, place.end, place.hash].join(":");
    distinct.set(external, place);
  }
  return [...distinct.values()].sort((a,b) => a.bundle.localeCompare(b.bundle, "en")
    || a.section-b.section || a.start-b.start || a.end-b.end || a.hash.localeCompare(b.hash, "en"));
}

export class Directory {
  readonly collisions: Collisions[] = [];
  private readonly verified = new Map<Kind, Map<string, Known<Fact>>>();
  private readonly namesByPlace = new Map<string, Known<Name>[]>();
  private readonly messagesByTarget = new Map<string, Known<Bulletin>[]>();

  constructor(input: Observation[]) {
    const bins = new Map<Kind, Map<string, Map<string, Known<Fact>>>>();
    for (const { data, at } of input) {
      const kind = bins.get(data.type) ?? new Map<string, Map<string, Known<Fact>>>();
      const row = kind.get(data.id) ?? new Map<string, Known<Fact>>();
      const shape = JSON.stringify(data);
      const fact = row.get(shape) ?? { data, sources: [] };
      fact.sources.push(at);
      row.set(shape, fact);
      kind.set(data.id, row);
      bins.set(data.type, kind);
    }
    for (const [kind, set] of bins) {
      const outcomes = new Map<string, Known<Fact>>();
      for (const [id, variants] of [...set].sort(([a], [b]) => a.localeCompare(b, "en"))) {
        if (variants.size > 1) {
          this.collisions.push({ kind,id,alternatives:variants.size,proof:sources([...variants.values()].flatMap(x=>x.sources)) });
          continue;
        }
        const fact = variants.values().next().value!;
        fact.sources = sources(fact.sources);
        outcomes.set(id, fact);
      }
      this.verified.set(kind, outcomes);
    }
    for (const row of this.list("name")) {
      const list = this.namesByPlace.get(row.data.place) ?? [];
      list.push(row);
      this.namesByPlace.set(row.data.place, list);
    }
    for (const row of this.list("bulletin")) {
      const list = this.messagesByTarget.get(row.data.target) ?? [];
      list.push(row);
      this.messagesByTarget.set(row.data.target, list);
    }
  }

  read<K extends Kind>(kind: K, id: string) {
    return this.verified.get(kind)?.get(id) as Known<World[K]> | undefined;
  }

  list<K extends Kind>(kind: K) {
    return [...(this.verified.get(kind)?.values() ?? [])] as Known<World[K]>[];
  }

  place(id: string, at: number) {
    const found = this.read("place", key(id));
    return found && active(found.data.opens, found.data.closes, at) ? found : null;
  }

  names(id: string, channel: string, at: number) {
    key(channel);
    bound(at, 0, MAX_TIME, "name lookup time");
    const place = this.place(id, at);
    if (!place) return { known: false as const, options: [], sources: [] };
    const chosen = (this.namesByPlace.get(id) ?? []).filter(({ data }) => data.channel === channel && active(data.from,data.to,at));
    const distinct = new Set(chosen.map(x => x.data.title));
    const proof = sources([...place.sources, ...chosen.flatMap(x => x.sources)]);
    if (distinct.size !== 1) {
      return { known: false as const, options: [...distinct].sort(), sources: proof };
    }
    return { known: true as const, options: [...distinct], title: chosen[0].data.title, sources: proof };
  }

  bulletins(target: string, at: number) {
    key(target);
    return (this.messagesByTarget.get(target) ?? []).filter(({ data }) => active(data.from,data.to,at));
  }
}
