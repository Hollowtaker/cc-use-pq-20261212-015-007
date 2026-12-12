import { unpack, pack, type Section } from "./archive.js";
import { KINDS, bound, key, type Fact } from "./model.js";
import type { Origin, Observation } from "./intake.js";
import { Directory } from "../directory/index.js";

type Snapshot = { files: { bundle: string; digest: string; sections: number; bytes: number }[]; items: Observation[] };
export function contents(input: Snapshot) {
  type Coverage = { bundle: string; ranges: Map<number,Origin>; factCount: number };
  const coverage = new Map<Fact["type"],Map<string,Coverage>>();
  for (const {data,at} of input.items) {
    const groups = coverage.get(data.type) ?? new Map<string,Coverage>();
    const item = groups.get(at.bundle) ?? { bundle:at.bundle,ranges:new Map(),factCount:0 };
    item.ranges.set(at.section,at);
    item.factCount++;
    groups.set(at.bundle,item);
    coverage.set(data.type,groups);
  }
  return [...coverage].sort(([a],[b])=>KINDS.indexOf(a)-KINDS.indexOf(b)).map(([type,bundles])=>({
    type,bundles:[...bundles.values()].map(row=>({bundle:row.bundle,facts:row.factCount,
      physical:[...row.ranges.values()].reduce((sum,item)=>sum+item.end-item.start,0),
      sections:[...row.ranges.values()]})),
  }));
}

export function compareFiles(a: Snapshot,b: Snapshot) {
  const previous=new Map(a.files.map(item=>[item.bundle,item]));
  const next=new Map(b.files.map(item=>[item.bundle,item]));
  const ids=[...new Set([...previous.keys(),...next.keys()])].sort();
  const result=[];
  for (const id of ids) {
    const start=previous.get(id);
    const end=next.get(id);
    const change=!start ? "added" : !end ? "missing" : start.digest===end.digest ? "unchanged" : "changed";
    result.push({bundle:id,change,before:start?.sections??0,after:end?.sections??0,byteChange:(end?.bytes??0)-(start?.bytes??0)});
  }
  return result;
}

export function transcode(bytes: Buffer, target: 1|2) {
  const saved=unpack(bytes);
  if (saved.issues.length || !saved.sections.length) return {converted:false as const,issues:saved.issues};
  const selected=saved.sections.map(row=>({
    id:row.position.section,kind:row.records[0].type,zipped:target===2,records:row.records,
  } satisfies Section));
  const output=pack(selected,target);
  return {converted:true as const,output,before:saved.physical,after:output.length,records:selected.reduce((sum,x)=>sum+x.records.length,0)};
}

export function sectionDependents(input: Snapshot,bundle:string,section:number) {
  key(bundle);
  bound(section,1,65535,"section");
  const source=input.items.filter(row=>row.at.bundle===bundle && row.at.section===section);
  const filtered=new Directory(input.items.filter(row=>row.at.bundle!==bundle || row.at.section!==section));
  const unique=new Map<string,Fact>();
  for (const row of source) unique.set(row.data.type+":"+row.data.id,row.data);
  const lost=[...unique.values()].filter(row=>!filtered.read(row.type,row.id));
  const places=new Set(lost.filter(row=>row.type==="place").map(row=>row.id));
  const dangling=[];
  for (const mode of ["foot","shuttle"] as const) {
    for (const {data} of filtered.list(mode)) {
      if (places.has(data.a) || places.has(data.b)) dangling.push({ connection:data.id,mode,from:data.a,to:data.b });
    }
  }
  return { bundle,section,records:source.length,unavailable:lost.map(row=>({type:row.type,id:row.id})),dangling };
}
