import { open, link, unlink } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { randomUUID } from "node:crypto";
import { bound, fields, key, MAX_TIME } from "../package/model.js";
import type { Directory } from "../directory/index.js";
import type { Query } from "../navigation/journeys.js";
import { classifyEdits, deviceReview } from "./readout.js";
import type { Origin } from "../package/intake.js";

const ALLOWANCE = 16 * 1024 * 1024;
type Reader=(x:Origin)=>Promise<Buffer|null>;

export async function writeNew(name:string,value:Buffer|string) {
  const payload=typeof value==="string" ? Buffer.from(value) : value;
  if (payload.length>ALLOWANCE) throw new RangeError("output exceeds file budget");
  const final=resolve(name);
  const pending=resolve(dirname(final),".wayfinding-"+randomUUID());
  const file=await open(pending,"wx",0o600);
  try {
    try {
      await file.writeFile(payload);
      await file.sync();
    } finally {
      await file.close();
    }
    await link(pending,final);
  } finally {
    await unlink(pending);
  }
  return {bytes:payload.length};
}

export function editRequests(raw:unknown) {
  if (!Array.isArray(raw) || !raw.length || raw.length>40) throw new RangeError("cannot review this many journeys at once");
  return raw.map(item=>{
    const row=fields(item,["from","to","channel","at","deadline","kind"]);
    const at=bound(row.at,0,MAX_TIME-1,"working time");
    const deadline=bound(row.deadline,at+1,Math.min(MAX_TIME,at+1440),"arrival deadline");
    if (row.kind!=="all" && row.kind!=="step-free") throw new RangeError("unknown arrival preference");
    return {from:key(row.from),to:key(row.to),channel:key(row.channel),at,deadline,kind:row.kind} satisfies Query;
  });
}

export async function inspectEdited(directory:Directory,raw:unknown,budget:number,read:Reader) {
  const sets=editRequests(raw);
  const result=await classifyEdits(directory,sets,budget,read);
  const notes=[];
  for (const row of result.outputs) {
    if (row.sourceBytes<row.bytes) notes.push({to:row.request.to,message:"independent copy costs more bytes than referenced sections"});
    if (row.arrive===row.request.deadline) notes.push({to:row.request.to,message:"route uses all of the available time"});
  }
  return {...result,notes};
}

export async function reviewSet(directory:Directory,raw:unknown,read:Reader) {
  if (!Array.isArray(raw) || !raw.length || raw.length>40) throw new RangeError("invalid field receipt count");
  const seen=new Set<string>();
  const results=[];
  for (const item of raw) {
    const found=fields(item,["device","edition"]);
    const device=key(found.device);
    if (seen.has(device)) throw new RangeError("duplicate device in review");
    seen.add(device);
    const result=await deviceReview(directory,found.edition,read);
    results.push({device,result});
  }
  const revised=results.filter(row=>row.result.comparable && row.result.status!=="unchanged");
  return {checked:results.length,revised:revised.length,receipts:results};
}
