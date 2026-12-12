import { digest } from "../package/archive.js";
import { fields, bound, key, MAX_TIME } from "../package/model.js";
import type { Origin } from "../package/intake.js";
import type { Directory } from "../directory/index.js";
import { exportRoute, importRoute } from "./edition.js";
import type { Query } from "../navigation/journeys.js";

type Request = { device: string; from: string; to: string; at: number; deadline: number; channel: string; kind: Query["kind"] };
type Reader = (item: Origin) => Promise<Buffer | null>;
const LIMIT = 4 * 1024 * 1024;
const REQUESTS = 40;

function entries(raw: unknown) {
  if (!Array.isArray(raw) || !raw.length || raw.length>REQUESTS) throw new RangeError("handoff request count outside limits");
  const seen=new Set<string>();
  return raw.map(input=>{
    const row=fields(input,["device","from","to","at","deadline","channel","kind"]);
    const device=key(row.device);
    const start=bound(row.at,0,MAX_TIME-1,"journey time");
    const endpoint=bound(row.deadline,start+1,Math.min(MAX_TIME,start+1440),"arrival deadline");
    if (seen.has(device)) throw new RangeError("device appears twice");
    seen.add(device);
    if (row.kind!=="all" && row.kind!=="step-free") throw new RangeError("unsupported route preference");
    return { device,from:key(row.from),to:key(row.to),at:start,deadline:endpoint,channel:key(row.channel),kind:row.kind } satisfies Request;
  });
}

export async function distribute(directory: Directory, raw: unknown, allowance: number, read: Reader) {
  bound(allowance,1,LIMIT,"distribution bytes");
  const deliveries=[];
  const pending=[];
  let spent=0;
  for (const {device,...request} of entries(raw)) {
    const entry=await exportRoute(directory,request,Math.max(1,allowance-spent),read);
    if (!entry.delivered) {
      pending.push({device,reason:entry.reason,required:"required" in entry ? entry.required : null});
      continue;
    }
    if (spent+entry.bytes>allowance) {
      pending.push({device,reason:"distribution allowance exhausted",required:entry.bytes});
      continue;
    }
    deliveries.push({device,bytes:entry.bytes,delivery:entry.delivery});
    spent+=entry.bytes;
  }
  const payload={allowance,spent,deliveries,pending};
  return { version:"WFC1",...payload,stamp:digest(JSON.stringify(payload)) };
}

export function receive(raw: unknown, selected: string) {
  key(selected);
  const row=fields(raw,["version","allowance","spent","deliveries","pending","stamp"]);
  if (row.version!=="WFC1") throw new RangeError("unsupported distribution catalog");
  const allowance=bound(row.allowance,1,LIMIT,"catalog allowance");
  const spent=bound(row.spent,0,allowance,"catalog bytes");
  const {deliveries,pending}=row;
  if (!Array.isArray(deliveries) || !Array.isArray(pending) || deliveries.length+pending.length>REQUESTS
      || digest(JSON.stringify({allowance,spent,deliveries,pending}))!==row.stamp) {
    throw new RangeError("distribution catalog is inconsistent");
  }
  const devices=new Set<string>();
  let total=0;
  let result=null;
  for (const item of deliveries) {
    const output=fields(item,["device","bytes","delivery"]);
    const device=key(output.device);
    if (devices.has(device)) throw new RangeError("device appears twice in deliveries");
    devices.add(device);
    const size=bound(output.bytes,1,allowance,"device bytes");
    total+=size;
    if (total>spent) throw new RangeError("delivered bytes exceed distribution receipts");
    const local=importRoute(output.delivery);
    if (!local.ok || local.bytes!==size) throw new RangeError("declared delivery does not reproduce the route");
    if (device===selected) result=local;
  }
  const notices=pending.map(item=>{
    const issue=fields(item,["device","reason","required"]);
    const device=key(issue.device);
    if (devices.has(device)) throw new RangeError("duplicate device disposition");
    devices.add(device);
    if (typeof issue.reason!=="string" || !issue.reason || issue.reason.length>240) throw new RangeError("invalid distribution reason");
    const required=issue.required===null ? null : bound(issue.required,1,LIMIT,"required bytes");
    return { device,reason:issue.reason,required };
  });
  if (total!==spent) throw new RangeError("catalog byte accounting differs");
  return result ? {delivered:true as const,result} : {delivered:false as const,
    reason:notices.find(row=>row.device===selected)?.reason ?? "no delivery was requested for this device"};
}
