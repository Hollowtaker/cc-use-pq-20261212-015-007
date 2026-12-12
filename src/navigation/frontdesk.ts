import { aliases, namingWindow } from "../directory/audit.js";
import { type Directory } from "../directory/index.js";
import { bound, key, label, MAX_TIME } from "../package/model.js";
import { journey, type Query } from "./journeys.js";

export function lookup(directory: Directory, names: { origin:string; destination:string }, query: Omit<Query,"from"|"to">) {
  const a=aliases(directory,label(names.origin,120),query.channel,query.at);
  const b=aliases(directory,label(names.destination,120),query.channel,query.at);
  const missing=[];
  if (a.choices.length!==1) missing.push({input:names.origin,matches:a.choices});
  if (b.choices.length!==1) missing.push({input:names.destination,matches:b.choices});
  if (missing.length) return { resolved:false as const,missing };
  const result=journey(directory,{...query,from:a.choices[0].place,to:b.choices[0].place});
  return {resolved:true as const,aliases:[a.choices[0],b.choices[0]],result};
}

export function compared(directory: Directory, raw: Query, shift: number) {
  bound(shift,1,720,"departure comparison gap");
  const first=journey(directory,raw);
  const second=journey(directory,{...raw,at:raw.at+shift,deadline:raw.deadline+shift});
  const previous=new Set(first.found ? first.legs.map(row=>row.connection) : []);
  const next=new Set(second.found ? second.legs.map(row=>row.connection) : []);
  const original=first.found ? first.nodes : [];
  const updated=new Map(second.found ? second.nodes.map(row=>[row.id,row]) : []);
  return { first,second,removed:[...previous].filter(id=>!next.has(id)),
    added:[...next].filter(id=>!previous.has(id)),
    changedNames:original.flatMap(item=>{
      const current=updated.get(item.id);
      return current && current.title!==item.title ? [{stop:item.id,old:item.title,current:current.title}] : [];
    }),
  };
}

export function arrivals(directory: Directory, terminal: string, channel: string, at: number, deadline: number, limit: number) {
  key(terminal);
  key(channel);
  bound(at,0,MAX_TIME-1,"start");
  bound(deadline,at+1,Math.min(MAX_TIME,at+1440),"arrival deadline");
  bound(limit,1,100,"result limit");
  const known=directory.place(terminal,at);
  if (!known) return { active:false as const,founds:[],unreachable:[] };
  const founds=[];
  const unreachable=[];
  const destinations=directory.list("place").filter(row=>row.data.role==="gate" && row.data.id!==terminal);
  if (destinations.length>200) throw new RangeError("destination count outside arrivals allowance");
  for (const {data} of destinations) {
    const result=journey(directory,{kind:"step-free",from:terminal,to:data.id,at,deadline,channel});
    if (result.found) {
      founds.push({ stop:data.id,arrive:result.arrive,transfers:Math.max(result.nodes.length-2,0),proof:result.proof });
    } else unreachable.push({ stop:data.id,reason:result.reason });
  }
  return { active:true as const,founds:founds.sort((a,b)=>a.arrive-b.arrive || a.stop.localeCompare(b.stop,"en")).slice(0,limit),
    unreachable:unreachable.slice(0,limit), reachableCount:founds.length,unreachableCount:unreachable.length };
}

export function advisories(directory: Directory, stop: string, channel: string, at: number, until: number) {
  const names=namingWindow(directory,stop,channel,at,until);
  if (!names.exists) return {found:false as const};
  const notices=directory.list("bulletin").filter(row=>row.data.target===stop && row.data.to>at && row.data.from<until);
  return {found:true as const,stop,channel,windows:names.windows.map(entry=>({
    ...entry, notations:notices.filter(row=>row.data.from<entry.end && row.data.to>entry.start).map(row=>({
      from:Math.max(entry.start,row.data.from),to:Math.min(entry.end,row.data.to),detail:row.data.message,proof:row.sources,
    })),
  }))};
}
