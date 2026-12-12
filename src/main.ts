import { pathToFileURL } from "node:url";
import { fixedRead, manifest, openSet } from "./package/intake.js";
import { PACK_LIMIT } from "./package/archive.js";
import { MAX_TIME } from "./package/model.js";
import { Directory } from "./directory/index.js";
import { aliases, namingWindow, overlaps, unconnected } from "./directory/audit.js";
import { arrivals, advisories, compared, lookup } from "./navigation/frontdesk.js";
import { journey, type Query } from "./navigation/journeys.js";
import { exportRoute, auditOrigins, importRoute } from "./field/edition.js";
import { distribute, receive } from "./field/catalog.js";
import { compareFiles, contents, sectionDependents, transcode } from "./package/inspection.js";

import { locationBrief, retiringNames, transitionBrief } from "./directory/readiness.js";
import { connectionBrief, departures } from "./navigation/timetable.js";
import { deviceReview, footprint, proofList } from "./field/readout.js";

import { editRequests, inspectEdited, reviewSet, writeNew } from "./field/receipts.js";
import { checkReplacement, sourceExposure } from "./package/triage.js";

const fileLimit=16*1024*1024;
const syntax=new Map([
  ["inventory",""],
  ["contents",""],
  ["compare","OTHER_MANIFEST"],
  ["missing","LIMIT"],
  ["source-impact","BUNDLE SECTION"],
  ["name","ID CHANNEL AT"],
  ["name-history","ID CHANNEL FROM UNTIL"],
  ["ambiguous","CHANNEL FROM UNTIL"],
  ["alias","LABEL CHANNEL AT"],
  ["notices","ID CHANNEL FROM UNTIL"],
  ["arrivals","ORIGIN CHANNEL AT DEADLINE LIMIT"],
  ["route","FROM TO AT DEADLINE CHANNEL all|step-free"],
  ["route-changes","FROM TO AT DEADLINE CHANNEL all|step-free SHIFT"],
  ["lookup","ORIGIN_LABEL TARGET_LABEL AT DEADLINE CHANNEL all|step-free"],
  ["export","FROM TO AT DEADLINE CHANNEL all|step-free BYTES OUTPUT"],
  ["audit","EDITION"],
  ["distribute","REQUESTS BYTES OUTPUT"],
  ["brief","ID CHANNEL AT"],
  ["retiring","CHANNEL FROM UNTIL LIMIT"],
  ["transition","CHANNEL FROM UNTIL BYTES"],
  ["departures","ID CHANNEL FROM UNTIL LIMIT"],
  ["connection","ID CHANNEL AT"],
  ["device-review","EDITION"],
  ["test-deliveries","REQUESTS BYTES"],
  ["review-set","RECEIPTS"],
  ["replacement","BUNDLE PATH BYTES REQUESTS"],
  ["exposure","BUNDLE BYTES REQUESTS"],
  ["proof","FROM TO AT DEADLINE CHANNEL all|step-free LIMIT"],
]);
const standalone="  import EDITION\n  receive CATALOG DEVICE\n  transcode PACKAGE EDITION OUTPUT\n  footprint EDITION";
const help=[...[...syntax].map(([name,args])=>"  "+name+" MANIFEST "+args),standalone].join("\n");
const utf8=new TextDecoder("utf-8",{fatal:true});

function num(raw:string,max=MAX_TIME) {
  if (!/^[0-9]+$/.test(raw) || Number(raw)>max) throw new RangeError("expected a bounded whole number");
  return Number(raw);
}

function variant(raw: string):Query["kind"] {
  if (raw!=="all" && raw!=="step-free") throw new RangeError("expected 'all' or 'step-free'");
  return raw;
}

function timing([at,deadline,channel,kind]:string[]):Omit<Query,"from"|"to"> {
  return {at:num(at),deadline:num(deadline),channel,kind:variant(kind)};
}
function request([from,to,...details]:string[]):Query {
  return {from,to,...timing(details)};
}

async function jsonFile(filename: string,limit=fileLimit) {
  return JSON.parse(utf8.decode(await fixedRead(filename,limit))) as unknown;
}


export async function main(args:string[]) {
  const [command,path,...tail]=args;
  if (!command || command==="--help") return {usage:help};
  if (command==="import" && path && !tail.length) return importRoute(await jsonFile(path));
  if (command==="footprint" && path && !tail.length) return footprint(await jsonFile(path));
  if (command==="receive" && path && tail.length===1) return receive(await jsonFile(path),tail[0]);
  if (command==="transcode" && path && tail.length===2) {
    const edition=num(tail[0],2);
    if (edition!==1 && edition!==2) throw new RangeError("edition must be 1 or 2");
    const result=transcode(await fixedRead(path,PACK_LIMIT),edition);
    if (!result.converted) return result;
    await writeNew(tail[1],result.output);
    return {converted:true,before:result.before,after:result.after,records:result.records};
  }
  const declared=syntax.get(command);
  if (declared===undefined || !path || tail.length!==(declared ? declared.split(" ").length : 0)) {
    throw new RangeError("unknown request or incorrect argument count\n"+help);
  }
  const ticket=await manifest(path);
  if (command==="replacement") {
    const {current,locate:_locate} = await openSet(ticket);
    return checkReplacement(current,{id:tail[0],bytes:await fixedRead(tail[1],PACK_LIMIT)},num(tail[2],20*1024*1024),
      editRequests(await jsonFile(tail[3],64*1024)));
  }
  const {state,locate,current}=await openSet(ticket);
  if (command==="exposure") return sourceExposure(current,tail[0],num(tail[1],20*1024*1024),
    editRequests(await jsonFile(tail[2],64*1024)));
  if (command==="inventory") return {physical:state.physical,files:state.files,verifiedFacts:state.items.length};
  if (command==="contents") return contents(state);
  if (command==="compare") return compareFiles(state,(await openSet(await manifest(tail[0]))).state);
  if (command==="source-impact") return sectionDependents(state,tail[0],num(tail[1],65535));
  if (command==="audit") return auditOrigins(await jsonFile(tail[0]),locate);
  const directory=new Directory(state.items);
  if (command==="test-deliveries") return inspectEdited(directory,await jsonFile(tail[0],64*1024),num(tail[1],PACK_LIMIT),locate);
  if (command==="review-set") return reviewSet(directory,await jsonFile(tail[0]),locate);
  if (command==="device-review") return deviceReview(directory,await jsonFile(tail[0]),locate);
  if (command==="brief") return locationBrief(directory,tail[0],tail[1],num(tail[2]));
  if (command==="retiring") return retiringNames(directory,tail[0],num(tail[1]),num(tail[2]),num(tail[3],250));
  if (command==="transition") return transitionBrief(directory,tail[0],num(tail[1]),num(tail[2]),num(tail[3],PACK_LIMIT));
  if (command==="departures") return departures(directory,tail[0],tail[1],num(tail[2]),num(tail[3]),num(tail[4],300));
  if (command==="connection") return connectionBrief(directory,tail[0],tail[1],num(tail[2]));
  if (command==="missing") return {collisions:directory.collisions,...unconnected(directory,num(tail[0],200))};
  if (command==="name") return directory.names(tail[0],tail[1],num(tail[2]));
  if (command==="name-history") return namingWindow(directory,tail[0],tail[1],num(tail[2]),num(tail[3]));
  if (command==="ambiguous") return overlaps(directory,tail[0],num(tail[1]),num(tail[2]));
  if (command==="alias") return aliases(directory,tail[0],tail[1],num(tail[2]));
  if (command==="notices") return advisories(directory,tail[0],tail[1],num(tail[2]),num(tail[3]));
  if (command==="arrivals") return arrivals(directory,tail[0],tail[1],num(tail[2]),num(tail[3]),num(tail[4]));
  if (command==="lookup") {
    const value=timing(tail.slice(2));
    return lookup(directory,{origin:tail[0],destination:tail[1]},value);
  }
  if (command==="distribute") {
    const result=await distribute(directory,await jsonFile(tail[0],64*1024),num(tail[1],PACK_LIMIT),locate);
    await writeNew(tail[2],JSON.stringify(result));
    return {spent:result.spent,sent:result.deliveries.map(item=>item.device),pending:result.pending};
  }
  const trip=request(tail.slice(0,6));
  if (command==="proof") return proofList(directory,trip,num(tail[6],250));
  if (command==="route-changes") return compared(directory,trip,num(tail[6],720));
  if (command==="export") {
    const result=await exportRoute(directory,trip,num(tail[6],PACK_LIMIT),locate);
    if (!result.delivered) return result;
    await writeNew(tail[7],JSON.stringify(result.delivery));
    return {delivered:true,bytes:result.bytes,sourceBytes:result.sourceBytes};
  }
  return journey(directory,trip);
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(value=>console.log(JSON.stringify(value))).catch((issue:unknown)=>{
    console.error(issue instanceof Error ? issue.message : "unable to read wayfinding package");
    process.exitCode=1;
  });
}
