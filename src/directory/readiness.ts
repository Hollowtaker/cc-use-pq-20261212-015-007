import { Directory, sources } from "./index.js";
import { namingWindow } from "./audit.js";
import { active, bound, key, MAX_TIME } from "../package/model.js";
import type { Origin } from "../package/intake.js";

type Issue = { id:string; type:string; issue:string; proof:Origin[] };
type Window = { from:number; to:number };

function timeWindow(from:number,to:number) {
  return {from:bound(from,0,MAX_TIME-1,"start time"),to:bound(to,from+1,MAX_TIME,"end time")};
}

function proofCost(input: Origin[]) {
  return sources(input).reduce((total,item)=>total+item.end-item.start,0);
}

export function locationBrief(directory:Directory,id:string,channel:string,at:number) {
  key(id);
  key(channel);
  bound(at,0,MAX_TIME,"brief time");
  const position=directory.place(id,at);
  if (!position) return {found:false as const,reason:"the place is not available"};
  const visible=directory.names(id,channel,at);
  const advisories=directory.bulletins(id,at);
  const approaches=[];
  for (const {data,sources} of directory.list("foot")) {
    if (!active(data.from,data.to,at) || (data.a!==id && data.b!==id)) continue;
    const neighbor=data.a===id ? data.b : data.a;
    const other=directory.names(neighbor,channel,at);
    if (!other.known) continue;
    approaches.push({id:data.id,other:neighbor,title:other.title,minutes:data.minutes,accessible:data.stepFree,
      proof:sources.concat(other.sources)});
  }
  const replies=sources([...position.sources,...visible.sources,...advisories.flatMap(row=>row.sources)]);
  return {found:true as const,id,channel,at,floor:position.data.floor,role:position.data.role,
    name:visible.known ? visible.title : null,advisories:advisories.map(row=>({id:row.data.id,text:row.data.message})),
    approaches,proof:replies,physical:proofCost(replies)};
}

function partitions(directory:Directory,id:string,channel:string,period:Window) {
  const report=namingWindow(directory,id,channel,period.from,period.to);
  if (!report.exists) return [];
  return report.windows.map(item=>({id,from:item.start,to:item.end,name:item.title,
    conflicting:item.alternatives.length>1,proof:item.proof}));
}

export function transitionBrief(directory:Directory,channel:string,from:number,to:number,allowance:number) {
  key(channel);
  const period=timeWindow(from,to);
  bound(allowance,1,4*1024*1024,"transition proof allowance");
  const result=[];
  const issues:Issue[]=[];
  let used=0;
  let evidence:Origin[]=[];
  for (const row of directory.list("place")) {
    if (row.data.closes<=from || row.data.opens>=to) continue;
    const windows=partitions(directory,row.data.id,channel,period);
    const visible=windows.filter(item=>item.from>=row.data.opens && item.to<=row.data.closes);
    const problems=visible.filter(item=>!item.name);
    if (problems.length) {
      issues.push({id:row.data.id,type:row.data.role,issue:problems.some(item=>item.conflicting) ? "conflicting notices" : "name not in effect",
        proof:sources(problems.flatMap(item=>item.proof))});
      continue;
    }
    const merged=sources([...evidence,...visible.flatMap(item=>item.proof)]);
    const total=proofCost(merged);
    if (total>allowance) {
      issues.push({id:row.data.id,type:row.data.role,issue:"name history does not fit the evidence budget",proof:[]});
      continue;
    }
    result.push({id:row.data.id,role:row.data.role,windows:visible,extraBytes:total-used});
    evidence=merged;
    used=total;
  }
  return {channel,from,to,allowance,used,result,issues};
}

export function retiringNames(directory:Directory,channel:string,from:number,to:number,max:number) {
  key(channel);
  const period=timeWindow(from,to);
  bound(max,1,250,"maximum name updates");
  const items=[];
  for (const place of directory.list("place")) {
    const ordered=partitions(directory,place.data.id,channel,period);
    for (let i=1;i<ordered.length;i++) {
      const a=ordered[i-1],b=ordered[i];
      if (a.name===b.name || (!a.name && !b.name)) continue;
      const proof=sources([...a.proof,...b.proof]);
      items.push({id:place.data.id,changeAt:b.from,from:a.name,to:b.name,open:active(place.data.opens,place.data.closes,b.from),
        proof,bytes:proofCost(proof)});
    }
  }
  items.sort((a,b)=>a.changeAt-b.changeAt || a.id.localeCompare(b.id,"en"));
  return {channel,from,to,transitions:items.slice(0,max),remaining:Math.max(0,items.length-max)};
}
