import { Directory, sources } from "../directory/index.js";
import type { Origin } from "../package/intake.js";
import { active, bound, key, MAX_TIME } from "../package/model.js";
import { journey, type Query } from "./journeys.js";

export function departures(directory:Directory,id:string,channel:string,start:number,end:number,max:number) {
  key(id);
  key(channel);
  bound(start,0,MAX_TIME-1,"first time");
  bound(end,start+1,Math.min(MAX_TIME,start+720),"last time");
  bound(max,1,300,"arrival count limit");
  const place=directory.read("place",id);
  if (!place) return { exists:false as const, departures:[], excluded:[] };
  const lines=[];
  const excluded=[];
  for (const row of directory.list("shuttle")) {
    if (row.data.a!==id) continue;
    const {first,last,every,ride,b}=row.data;
    const time=Math.max(start,first,place.data.opens);
    const serviceEnd=Math.min(last,end-1,place.data.closes-1);
    if (time>serviceEnd) continue;
    const initial=first+Math.ceil((time-first)/every)*every;
    for (let at=initial;at<=serviceEnd;at+=every) {
      const destination=directory.names(b,channel,at+ride);
      const departure=directory.names(id,channel,at);
      if (!destination.known || !departure.known) {
        excluded.push({id:row.data.id,time:at,cause:!departure.known ? "departure identity unavailable" : "destination identity unavailable"});
      } else {
        lines.push({id:row.data.id,target:b,title:destination.title,at,arrive:at+ride,accessible:row.data.stepFree,
          proof:sources([...row.sources,...departure.sources,...destination.sources])});
      }
      if (lines.length+excluded.length>25_000) throw new RangeError("service inventory exceeds the planning allowance");
    }
  }
  lines.sort((a,b)=>a.at-b.at || a.id.localeCompare(b.id,"en"));
  return {exists:true as const,total:lines.length,departures:lines.slice(0,max),excluded:excluded.slice(0,max),excludedCount:excluded.length};
}

interface TransferRequest extends Query { earliest:number; latest:number; frequency:number }
export function availability(directory:Directory, request:TransferRequest, limit:number) {
  const {earliest,latest,frequency,...original}=request;
  bound(earliest, original.at, MAX_TIME-1,"first departure");
  bound(latest,earliest,Math.min(MAX_TIME-1,earliest+360),"last departure");
  bound(frequency,1,60,"sample gap");
  bound(limit,1,200,"availability result limit");
  if (Math.floor((latest-earliest)/frequency)+1>120) throw new RangeError("too many transfer windows requested");
  const blocks:{depart:number;result:ReturnType<typeof journey>}[]=[];
  let available=0;
  let stepFree=0;
  for (let at=earliest;at<=latest;at+=frequency) {
    if (at>=original.deadline) break;
    const result=journey(directory,{...original,at});
    if (result.found) available++;
    if (result.found && original.kind==="step-free") stepFree++;
    blocks.push({ depart:at,result });
  }
  return { earliest, latest, evaluated:blocks.length, available, stepFree,
    periods:blocks.slice(0,limit),hidden:Math.max(0,blocks.length-limit) };
}

export function connectionBrief(directory:Directory,id:string,channel:string,at:number) {
  key(id);
  key(channel);
  bound(at,0,MAX_TIME,"connection time");
  const foot=directory.read("foot",id);
  const shuttle=directory.read("shuttle",id);
  if (Number(Boolean(foot))+Number(Boolean(shuttle))!==1) {
    return { found:false as const,reason:"connection identity missing or shared between modes" };
  }
  const row=(foot??shuttle)!;
  const {a,b}=row.data;
  const entrance=directory.names(a,channel,at);
  const departure=directory.bulletins(id,at);
  const legs=[];
  let proof:Origin[]=[...row.sources,...departure.flatMap(item=>item.sources)];
  if (row.data.type==="foot" && active(row.data.from,row.data.to,at) && at+row.data.minutes<=row.data.to) {
    const exit=directory.names(b,channel,at+row.data.minutes);
    if (entrance.known && exit.known) {
      legs.push({at,arrive:at+row.data.minutes,origin:entrance.title,destination:exit.title});
      proof=proof.concat(entrance.sources,exit.sources);
    }
  }
  if (row.data.type==="shuttle") {
    const {first,last,every,ride}=row.data;
    const step=Math.max(0,Math.ceil((at-first)/every));
    const time=first+step*every;
    if (time<=last) {
      const start=directory.names(a,channel,time);
      const end=directory.names(b,channel,time+ride);
      if (start.known && end.known) {
        legs.push({at:time,arrive:time+ride,origin:start.title,destination:end.title});
        proof=proof.concat(start.sources,end.sources);
      }
    }
  }
  return {found:true as const,id,mode:row.data.type,accessible:row.data.stepFree,
    active:legs.length>0,legs,notices:departure.map(item=>item.data.message),proof:sources(proof)};
}
