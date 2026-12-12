import { Directory, sources } from "./index.js";
import { active, bound, key, MAX_TIME } from "../package/model.js";
import type { Origin } from "../package/intake.js";

export function unconnected(directory: Directory, limit: number) {
  bound(limit,1,200,"diagnostic display limit");
  const missing: { record: string; type: string; required: string; evidence: Origin[] }[] = [];
  for (const category of ["foot","shuttle"] as const) {
    for (const { data, sources } of directory.list(category)) {
      for (const required of [data.a,data.b]) {
        if (!directory.read("place",required)) missing.push({record:data.id,type:category,required,evidence:sources});
      }
    }
  }
  for (const item of directory.list("name")) {
    if (!directory.read("place",item.data.place)) {
      missing.push({record:item.data.id,type:"name",required:item.data.place,evidence:item.sources});
    }
  }
  for (const item of directory.list("bulletin")) {
    const { data } = item;
    if (!directory.read("place",data.target) && !directory.read("foot",data.target) && !directory.read("shuttle",data.target)) {
      missing.push({record:data.id,type:"bulletin",required:data.target,evidence:item.sources});
    }
  }
  return { count:missing.length, shown:missing.slice(0,limit), omitted:Math.max(0,missing.length-limit) };
}

export function namingWindow(directory: Directory, id: string, channel: string, start: number, end: number) {
  key(id);
  key(channel);
  bound(start,0,MAX_TIME-1,"start of lookup");
  bound(end,start+1,MAX_TIME,"end of lookup");
  const stop = directory.read("place",id);
  if (!stop) return { exists:false as const, windows:[] };
  const seen = directory.list("name").filter(row => row.data.place===id && row.data.channel===channel);
  const points = new Set([start,end]);
  for (const {data} of seen) {
    for (const candidate of [data.from,data.to]) {
      if (candidate>start && candidate<end) points.add(candidate);
    }
  }
  for (const candidate of [stop.data.opens,stop.data.closes]) {
    if (candidate>start && candidate<end) points.add(candidate);
  }
  const marks = [...points].sort((a,b)=>a-b);
  const windows = marks.slice(0,-1).map((at,i)=>{
    const names = directory.names(id,channel,at);
    return { start:at,end:marks[i+1],title:names.known ? names.title : null,
      alternatives:names.options,proof:names.sources };
  });
  return { exists:true as const, id, channel, windows };
}

export function overlaps(directory: Directory, channel: string, start: number, end: number) {
  const across = [];
  for (const { data } of directory.list("place")) {
    const result = namingWindow(directory,data.id,channel,start,end);
    if (result.exists) {
      across.push(...result.windows.filter(row=>row.alternatives.length>1).map(row=>({place:data.id,...row})));
    }
  }
  return across;
}

export function aliases(directory: Directory, title: string, channel: string, at: number) {
  key(channel);
  bound(at,0,MAX_TIME,"directory time");
  const local = new Map<string, Origin[]>();
  for (const item of directory.list("name")) {
    const {data} = item;
    if (data.title !== title || data.channel!==channel || !active(data.from,data.to,at)) continue;
    const place = directory.place(data.place,at);
    if (!place) continue;
    const current = local.get(data.place) ?? [];
    current.push(...item.sources,...place.sources);
    local.set(data.place,current);
  }
  const choices = [...local].map(([place,proof])=>({place,proof:sources(proof)}));
  return { title, at, channel, ambiguous: choices.length>1, choices };
}
