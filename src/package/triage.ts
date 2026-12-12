import { Directory } from "../directory/index.js";
import { journey, type Query } from "../navigation/journeys.js";
import { bound, key, type Kind } from "./model.js";
import { intake, type Input } from "./intake.js";
import { unpack } from "./archive.js";

type RouteImpact={request:Query;old:number|null;proposed:number|null;changedConnections:string[];status:string};

function routeImpact(before:Directory,after:Directory,request:Query):RouteImpact {
  const a=journey(before,request);
  const b=journey(after,request);
  const first=new Set(a.found ? a.legs.map(row=>row.connection) : []);
  const second=new Set(b.found ? b.legs.map(row=>row.connection) : []);
  const changedConnections=[...first].filter(id=>!second.has(id)).concat([...second].filter(id=>!first.has(id))).sort();
  const old=a.found ? a.arrive : null, proposed=b.found ? b.arrive : null;
  const beforeNames=a.found ? JSON.stringify(a.nodes.map(row=>row.title)) : "";
  const afterNames=b.found ? JSON.stringify(b.nodes.map(row=>row.title)) : "";
  const status=old===proposed && !changedConnections.length && beforeNames===afterNames ? "unchanged"
    : proposed===null ? "could not route" : old===null ? "restored" : "updated";
  return {request,old,proposed,changedConnections,status};
}

export function checkReplacement(current:Input[], proposed:Input, limit:number, queries:Query[]) {
  key(proposed.id);
  bound(limit,1,20*1024*1024,"replacement byte allowance");
  bound(queries.length,1,40,"audit journey count");
  const currentFile=current.find(row=>row.id===proposed.id);
  if (!currentFile) return {accepted:false as const,reason:"replacement does not identify an existing bundle"};
  const revised=unpack(proposed.bytes);
  if (revised.issues.length) return {accepted:false as const,reason:"replacement contains unresolved sections",issues:revised.issues};
  const original=unpack(currentFile.bytes);
  const candidate=current.map(row=>row.id===proposed.id ? proposed : row);
  const nextVolume=candidate.reduce((sum,item)=>sum+item.bytes.length,0);
  if (nextVolume>limit) return {accepted:false as const,reason:"replacement exceeds the set allowance",required:nextVolume};
  const before=new Directory(intake(current).items);
  const after=new Directory(intake(candidate).items);
  const previous=new Map(original.sections.map(row=>[row.position.section,row]));
  const next=new Map(revised.sections.map(row=>[row.position.section,row]));
  const inventory: {section:number;kind:Kind;before:number;after:number;identical:boolean}[]=[];
  for (const section of [...new Set([...previous.keys(),...next.keys()])].sort((a,b)=>a-b)) {
    const old=previous.get(section);
    const now=next.get(section);
    inventory.push({section,kind:(now??old)!.records[0].type,before:old?.records.length??0,after:now?.records.length??0,
      identical:old?.position.hash===now?.position.hash});
  }
  return {accepted:true as const,edition:revised.edition,physical:nextVolume,inventory,
    impacts:queries.map(request=>routeImpact(before,after,request)),newCollisions:after.collisions.length};
}

export function sourceExposure(current:Input[], bundle:string, allowance:number, queries:Query[]) {
  key(bundle);
  bound(allowance,1,20*1024*1024,"remaining read allowance");
  bound(queries.length,1,40,"audit journey count");
  const before=intake(current);
  const survivors=current.filter(item=>item.id!==bundle);
  if (survivors.length===current.length) return {known:false as const,reason:"bundle is not in the current catalog"};
  if (!survivors.length) return {known:false as const,reason:"no independent input can be read without this bundle"};
  const bytes=survivors.reduce((sum,row)=>sum+row.bytes.length,0);
  if (bytes>allowance) return {known:false as const,reason:"remaining sources exceed the audit budget",required:bytes};
  const after=intake(survivors);
  const next=new Directory(after.items);
  const prior=new Directory(before.items);
  const effects=queries.map(query=>routeImpact(prior,next,query));
  const held=effects.filter(result=>result.status==="could not route");
  return {
    known:true as const,
    bundle,
    survivors:after.files.map(row=>row.bundle),
    bytes,
    unchanged:effects.filter(result=>result.status==="unchanged").length,
    held:held.map(row=>({origin:row.request.from,destination:row.request.to,previous:row.old})),
    effects,
  };
}
