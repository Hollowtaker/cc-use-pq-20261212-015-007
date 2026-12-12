import { pack, digest, unpack, SECTION_LIMIT, type Section } from "../package/archive.js";
import { decodeFact, fields, KINDS, bound, key, type Fact } from "../package/model.js";
import { intake, type Origin } from "../package/intake.js";
import { Directory, sources } from "../directory/index.js";
import { journey, query, type Query } from "../navigation/journeys.js";

const TRANSFER_LIMIT = 4 * 1024 * 1024;
const ORIGIN_LIMIT = 7500;
type OriginReader = (at: Origin) => Promise<Buffer | null>;
type Route = Extract<ReturnType<typeof journey>,{found:true}>;
type Delivery = { version: "WFD1"; route: string; package: string; checksum: string; origins: Origin[]; query: Query };
type Body = Omit<Delivery,"checksum">;

function notation(route: Route) {
  const { proof: _proof, ...trip } = route;
  return JSON.stringify(trip);
}

function relevant(directory: Directory, route: Route, request: Query) {
  const result = new Map<string, Fact>();
  const keep = (fact: Fact) => result.set(fact.type+":"+fact.id,fact);
  const names = directory.list("name");
  for (const visit of route.nodes) {
    const place = directory.read("place",visit.id);
    if (place) keep(place.data);
    for (const {data} of names) {
      if (data.place===visit.id && data.channel===request.channel && data.from<=visit.time && data.to>visit.time) keep(data);
    }
    if (visit.id !== request.from || visit.time !== request.at) {
      for (const {data} of directory.bulletins(visit.id,visit.time)) keep(data);
    }
  }
  for (const leg of route.legs) {
    const edge = directory.read(leg.travel,leg.connection);
    if (edge) keep(edge.data);
    for (const {data} of directory.bulletins(leg.connection,leg.depart)) keep(data);
  }
  return [...result.values()];
}

function sections(included: Fact[]) {
  const all: Section[] = [];
  for (const kind of KINDS) {
    const eligible = included.filter(item=>item.type===kind).sort((a,b)=>a.id.localeCompare(b.id,"en"));
    let first=0;
    while (first<eligible.length) {
      let last=first;
      let size=2;
      while (last<eligible.length && last-first<1024) {
        const length=Buffer.byteLength(JSON.stringify(eligible[last]))+Number(last>first);
        if (size+length>SECTION_LIMIT) break;
        size+=length;
        last++;
      }
      if (last===first) throw new RangeError("record exceeds independent export capacity");
      all.push({id:all.length+1,kind,records:eligible.slice(first,last),zipped:true});
      first=last;
    }
  }
  return all;
}

function parseQuery(raw: unknown) {
  const row=fields(raw,["from","to","at","deadline","channel","kind"]);
  return query(row as unknown as Query);
}

function parseOrigins(raw: unknown) {
  if (!Array.isArray(raw) || !raw.length || raw.length>ORIGIN_LIMIT) throw new RangeError("origin list outside limits");
  const parsed=raw.map(item=>{
    const row=fields(item,["bundle","section","start","end","hash"]);
    const bundle=key(row.bundle);
    const section=bound(row.section,1,65535,"section ID");
    const start=bound(row.start,16,TRANSFER_LIMIT-1,"source offset");
    const end=bound(row.end,start+1,Math.min(TRANSFER_LIMIT,start+SECTION_LIMIT),"source end");
    if (typeof row.hash!=="string" || !/^[a-f0-9]{64}$/.test(row.hash)) throw new RangeError("invalid source hash");
    return {bundle,section,start,end,hash:row.hash};
  });
  if (JSON.stringify(parsed)!==JSON.stringify(sources(parsed))) throw new RangeError("origins are not canonical");
  return parsed;
}

function unpackTransfer(encoded: unknown) {
  if (typeof encoded!=="string" || encoded.length>Math.ceil(TRANSFER_LIMIT/3)*4) throw new RangeError("edition bytes outside transfer bounds");
  const bytes=Buffer.from(encoded,"base64");
  if (!bytes.length || bytes.length>TRANSFER_LIMIT || encoded!==bytes.toString("base64")) throw new RangeError("bad edition bytes");
  return bytes;
}

export function importRoute(raw: unknown) {
  const row=fields(raw,["version","route","package","checksum","origins","query"]);
  if (row.version!=="WFD1" || typeof row.route!=="string" || !/^[a-f0-9]{64}$/.test(row.route)) {
    throw new RangeError("unsupported portable edition");
  }
  const request=parseQuery(row.query);
  const origins=parseOrigins(row.origins);
  const bytes=unpackTransfer(row.package);
  const body: Body={version:row.version,route:row.route,package:bytes.toString("base64"),origins,query:request};
  if (digest(JSON.stringify(body))!==row.checksum) throw new RangeError("delivery receipt checksum differs");
  const checked=unpack(bytes);
  if (checked.issues.length || !checked.sections.length) throw new RangeError("delivery package cannot be fully decoded");
  const state=intake([{id:"DELIVERY",bytes}]);
  const facts=checked.sections.flatMap(section=>section.records.map(record=>decodeFact(record.type,record)));
  const reconstructed=journey(new Directory(state.items),request);
  if (!reconstructed.found || digest(notation(reconstructed))!==row.route) return {ok:false as const,reason:"route cannot be reproduced from delivered data"};
  const {proof:_localProof,...route}=reconstructed;
  return {ok:true as const,route,origins,bytes:bytes.length,recordCount:facts.length};
}

export async function exportRoute(directory: Directory, request: Query, max: number, read: OriginReader) {
  bound(max,1,TRANSFER_LIMIT,"transfer allowance");
  const route=journey(directory,request);
  if (!route.found) return {delivered:false as const,reason:route.reason};
  if (route.proof.length>ORIGIN_LIMIT) return {delivered:false as const,reason:"too many origin ranges"};
  for (const at of route.proof) {
    const found=await read(at);
    if (!found || found.length!==at.end-at.start || digest(found)!==at.hash) {
      return {delivered:false as const,reason:"an original section is unavailable",origin:at};
    }
  }
  const bytes=pack(sections(relevant(directory,route,request)),2);
  if (bytes.length>max) return {delivered:false as const,reason:"independent edition exceeds transfer allowance",required:bytes.length};
  const body:Body={version:"WFD1",route:digest(notation(route)),package:bytes.toString("base64"),
    origins:route.proof,query:request};
  const delivery={...body,checksum:digest(JSON.stringify(body))};
  if (!importRoute(delivery).ok) return {delivered:false as const,reason:"independent edition cannot retain the selected route"};
  return {delivered:true as const,delivery,bytes:bytes.length,sourceBytes:route.proof.reduce((sum,row)=>sum+row.end-row.start,0)};
}

export async function auditOrigins(raw: unknown, read: OriginReader) {
  const local=importRoute(raw);
  if (!local.ok) return local;
  const missing=[];
  for (const origin of local.origins) {
    const original=await read(origin);
    if (!original || original.length!==origin.end-origin.start || digest(original)!==origin.hash) missing.push(origin);
  }
  return {ok:missing.length===0,route:local.route,missing,bytes:local.bytes};
}
