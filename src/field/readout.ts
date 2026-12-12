import { auditOrigins, exportRoute, importRoute } from "./edition.js";
import { Directory, sources } from "../directory/index.js";
import { bound, key } from "../package/model.js";
import type { Origin } from "../package/intake.js";
import { journey, type Query } from "../navigation/journeys.js";

type Reader = (x:Origin)=>Promise<Buffer | null>;

export function footprint(raw:unknown) {
  const report=importRoute(raw);
  if (!report.ok) return report;
  const materials=new Map<string,{ids:number[];from:number;to:number;bytes:number}>();
  let bytes=0;
  for (const proof of report.origins) {
    const topic=materials.get(proof.bundle) ?? {ids:[],from:proof.start,to:proof.end,bytes:0};
    topic.ids.push(proof.section);
    topic.from=Math.min(topic.from,proof.start);
    topic.to=Math.max(topic.to,proof.end);
    const size=proof.end-proof.start;
    topic.bytes+=size;
    bytes+=size;
    materials.set(proof.bundle,topic);
  }
  return {ok:true as const,transportBytes:report.bytes,originBytes:bytes,sources:[...materials].map(([bundle,row])=>({bundle,...row})),
    legs:report.route.legs.length,records:report.recordCount};
}

export async function deviceReview(directory:Directory,raw:unknown,read:Reader) {
  const previous=importRoute(raw);
  if (!previous.ok) return {comparable:false as const,reason:previous.reason};
  const archive=await auditOrigins(raw,read);
  const id=raw as {query:Query};
  const current=journey(directory,id.query);
  if (!current.found) {
    return {comparable:true as const,status:"temporarily unavailable",reason:current.reason,oldAvailable:archive.ok,
      pastArrival:previous.route.arrive};
  }
  const before=new Set(previous.route.legs.map(row=>row.connection));
  const after=new Set(current.legs.map(row=>row.connection));
  const links={
    installed:[...after].filter(id=>!before.has(id)),removed:[...before].filter(id=>!after.has(id)),
  };
  const past=new Map(previous.route.nodes.map(row=>[row.id,row.title]));
  const naming=current.nodes.filter(row=>past.has(row.id) && past.get(row.id)!==row.title)
    .map(row=>({id:row.id,old:past.get(row.id),now:row.title}));
  return {comparable:true as const,status:links.installed.length || links.removed.length || naming.length
    || current.arrive!==previous.route.arrive ? "updated" : "unchanged",
    previous:previous.route.arrive,current:current.arrive,links,naming,oldAvailable:archive.ok};
}

export function proofList(directory:Directory,request:Query,maximum:number) {
  bound(maximum,1,250,"proof display length");
  const routed=journey(directory,request);
  if (!routed.found) return routed;
  const bySource=new Map<string,Origin[]>();
  for (const row of routed.proof) {
    const rows=bySource.get(row.bundle) ?? [];
    rows.push(row);
    bySource.set(key(row.bundle),rows);
  }
  const volumes=[...bySource].map(([id,positions])=>{
    const unique=sources(positions);
    return {id,ranges:unique.length,exactBytes:unique.reduce((sum,item)=>sum+item.end-item.start,0),
      first:unique[0].start,last:unique.at(-1)!.end};
  });
  return {found:true as const,plan:routed.legs.map(row=>row.connection),arrive:routed.arrive,
    volumes:volumes.slice(0,maximum),extra:Math.max(0,volumes.length-maximum)};
}

export async function classifyEdits(directory:Directory,requests:Query[],allowance:number,read:Reader) {
  bound(allowance,1,4*1024*1024,"edition comparison allowance");
  bound(requests.length,1,40,"number of edited routes");
  const outputs=[];
  const pending=[];
  for (const request of requests) {
    const current=await exportRoute(directory,request,allowance,read);
    if (!current.delivered) pending.push({request,reason:current.reason});
    else {
      const imported=importRoute(current.delivery);
      if (!imported.ok) throw new RangeError("verified edition could not be independently imported");
      outputs.push({request,bytes:current.bytes,sourceBytes:current.sourceBytes,arrive:imported.route.arrive});
    }
  }
  return {allowance,outputs,pending,count:outputs.length};
}
