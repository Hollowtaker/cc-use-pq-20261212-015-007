import { Directory, sources, type Known } from "../directory/index.js";
import { namingWindow } from "../directory/audit.js";
import type { Origin } from "../package/intake.js";
import { active, bound, key, MAX_TIME, type Foot, type Shuttle } from "../package/model.js";

type Connection = Known<Foot | Shuttle>;
type Stop = { id: string; title: string; time: number };
type Leg = { from: string; to: string; depart: number; arrive: number; connection: string; travel: "foot" | "shuttle"; notices: string[] };
type Path = { at: number; stop: string; legs: Leg[]; stops: Stop[]; proof: Origin[][]; signature: string };
export type Query = { from: string; to: string; at: number; deadline: number; channel: string; kind: "all" | "step-free" };
const MAX_WINDOW = 1440;

export function query(input: Query) {
  key(input.from);
  key(input.to);
  key(input.channel);
  const at = bound(input.at, 0, MAX_TIME - 1, "query time");
  bound(input.deadline, at+1, Math.min(MAX_TIME,at+MAX_WINDOW), "arrival deadline");
  if (input.kind !== "all" && input.kind !== "step-free") throw new RangeError("unknown journey preference");
  return input;
}

function passage(link: Foot | Shuttle, earliest: number, opens: number) {
  if (link.type === "foot") {
    const time = Math.max(earliest,link.from,opens-link.minutes);
    const arrive = time+link.minutes;
    return arrive <= link.to ? { depart:time,arrive } : null;
  }
  const time = Math.max(earliest,link.first,opens-link.ride);
  const step = Math.ceil((time-link.first)/link.every);
  const depart = link.first+step*link.every;
  return depart<=link.last ? {depart,arrive:depart+link.ride} : null;
}

function rank(a: Path,b: Path) {
  return a.at-b.at || a.legs.length-b.legs.length || a.signature.localeCompare(b.signature,"en");
}

class Frontier {
  readonly list: Path[] = [];
  add(x: Path) {
    let cursor = this.list.length;
    this.list.push(x);
    while (cursor>0) {
      const parent = (cursor-1)>>1;
      if (rank(this.list[parent],x)<=0) break;
      this.list[cursor]=this.list[parent];
      cursor=parent;
    }
    this.list[cursor]=x;
  }
  next() {
    const best = this.list[0];
    const last = this.list.pop();
    if (!this.list.length || !last) return best;
    let cursor=0;
    while (cursor*2+1<this.list.length) {
      const a=cursor*2+1, b=a+1;
      const child=b<this.list.length && rank(this.list[b],this.list[a])<0 ? b : a;
      if (rank(last,this.list[child])<=0) break;
      this.list[cursor]=this.list[child];
      cursor=child;
    }
    this.list[cursor]=last;
    return best;
  }
}

export function journey(directory: Directory, raw: Query) {
  const request=query(raw);
  const origin=directory.place(request.from,request.at);
  const last=directory.read("place",request.to);
  const title=directory.names(request.from,request.channel,request.at);
  if (!origin || !last || !title.known) return { found:false as const, reason:"departure or arrival directory unavailable" };
  const adjacency=new Map<string,{link:Connection;target:string}[]>();
  function append(from:string,target:string,link:Connection) {
    const current=adjacency.get(from)??[];
    current.push({link,target});
    adjacency.set(from,current);
  }
  for (const x of directory.list("foot")) {
    append(x.data.a,x.data.b,x);
    append(x.data.b,x.data.a,x);
  }
  for (const x of directory.list("shuttle")) append(x.data.a,x.data.b,x);
  const frontier=new Frontier();
  const first={at:request.at,stop:request.from,legs:[],stops:[{id:request.from,title:title.title,time:request.at}],
    proof:[title.sources],signature:request.from};
  frontier.add(first);
  const best=new Map<string,Path>([[request.from+":"+request.at,first]]);
  while (frontier.list.length) {
    const node=frontier.next();
    if (best.get(node.stop+":"+node.at)!==node) continue;
    if (node.stop===request.to) return { found:true as const, arrive:node.at, from:request.from, to:request.to, at:request.at,
      nodes:node.stops, legs:node.legs, proof:sources(node.proof.flat()) };
    const from=directory.read("place",node.stop)!.data;
    for (const {link,target} of adjacency.get(node.stop)??[]) {
      if (request.kind==="step-free" && !link.data.stepFree) continue;
      const next=directory.read("place",target);
      if (!next) continue;
      const start=Math.max(node.at,next.data.opens);
      const end=Math.min(request.deadline+1,next.data.closes);
      if (start>=end) continue;
      const published=namingWindow(directory,target,request.channel,start,end);
      if (!published.exists) continue;
      for (const period of published.windows) {
        if (!period.title) continue;
        const range=passage(link.data,node.at,period.start);
        if (!range || range.depart>=from.closes || !active(period.start,period.end,range.arrive)) continue;
        const notices=directory.bulletins(link.data.id,range.depart).concat(directory.bulletins(target,range.arrive));
        const leg={from:node.stop,to:target,...range,connection:link.data.id,travel:link.data.type,
          notices:[...new Set(notices.map(row=>row.data.message))].sort()};
        const candidate={at:range.arrive,stop:target,legs:[...node.legs,leg],
          stops:[...node.stops,{id:target,title:period.title,time:range.arrive}],
          proof:[...node.proof,link.sources,period.proof,...notices.map(x=>x.sources)],
          signature:node.signature+"/"+link.data.id+"/"+target};
        const mark=target+":"+range.arrive;
        const previous=best.get(mark);
        if (!previous || rank(candidate,previous)<0) {
          if (!previous && best.size>=100000) return {found:false as const,reason:"journey exceeds exploration allowance"};
          best.set(mark,candidate);
          frontier.add(candidate);
        }
      }
    }
  }
  return { found:false as const, reason:"no journey within the directory and time window" };
}
