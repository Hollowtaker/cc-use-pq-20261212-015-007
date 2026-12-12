import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { digest } from "../src/package/archive.js";
import { intake } from "../src/package/intake.js";
import { Directory } from "../src/directory/index.js";
import { exportRoute, importRoute, auditOrigins } from "../src/field/edition.js";
import { distribute, receive } from "../src/field/catalog.js";
import { deviceReview, footprint, proofList } from "../src/field/readout.js";
import { editRequests, inspectEdited, reviewSet, writeNew } from "../src/field/receipts.js";
import { main } from "../src/main.js";
import { directories, memory, routes, step, synthetic, titles } from "../examples/synthetic.js";

const create = () => new Directory(intake(synthetic()).items);

test("a portable edition opens without originals and the distinct source audit uses them", async () => {
  const inputs=synthetic();
  const handle=memory(inputs);
  const artifact=await exportRoute(create(),step,10000,handle);
  assert.ok(artifact.delivered);
  assert.equal(artifact.bytes,Buffer.from(artifact.delivery.package,"base64").length);
  assert.ok(artifact.sourceBytes>artifact.bytes);
  const result=importRoute(artifact.delivery);
  assert.ok(result.ok);
  assert.deepEqual(result.route.legs.map(row=>row.connection),["WALK","ELM"]);
  assert.equal(result.route.arrive,55);
  assert.equal(result.origins.length,5);
  assert.ok((await auditOrigins(artifact.delivery,handle)).ok);
  const partial=await auditOrigins(artifact.delivery,memory(inputs.slice(0,1)));
  assert.equal(partial.ok,false);
  assert.ok("missing" in partial && partial.missing.length===3);
  assert.equal(importRoute(artifact.delivery).ok,true);
});

test("single byte export limit prevents incomplete edition while unchanged source replays", async () => {
  const read=memory(synthetic());
  const directory=create();
  const first=await exportRoute(directory,step,5000,read);
  assert.ok(first.delivered);
  const exact=await exportRoute(directory,step,first.bytes,read);
  assert.ok(exact.delivered);
  assert.equal(exact.delivery.checksum,first.delivery.checksum);
  const smaller=await exportRoute(directory,step,first.bytes-1,read);
  assert.equal(smaller.delivered,false);
  assert.ok("required" in smaller && smaller.required===first.bytes);
  const missing=await exportRoute(directory,step,5000,memory(synthetic().slice(1)));
  assert.equal(missing.delivered,false);
  assert.ok("origin" in missing && missing.origin?.bundle==="DIRECTORY");
});

test("invalid transfers fail before independent import; altered route claims do not reproduce", async () => {
  const at=await exportRoute(create(),step,5000,memory(synthetic()));
  assert.ok(at.delivered);
  const content=at.delivery;
  assert.throws(()=>importRoute({...content,package:content.package+"."}),/bad edition/);
  assert.throws(()=>importRoute({...content,origins:[...content.origins,content.origins[0]]}),/canonical/);
  assert.throws(()=>importRoute({...content,query:{...step,deadline:99}}),/checksum/);
  assert.throws(()=>importRoute({...content,origins:[{...content.origins[0],end:2}]}),/source end/);
  const body={version:content.version,route:"0".repeat(64),package:content.package,origins:content.origins,query:content.query};
  const falseOutcome=importRoute({...body,checksum:digest(JSON.stringify(body))});
  assert.equal(falseOutcome.ok,false);
  if (!falseOutcome.ok) assert.match(falseOutcome.reason,/cannot be reproduced/);
});

test("distribution allocates complete editions to devices and checks the entire receipt before importing", async () => {
  const read=memory(synthetic());
  const room=create();
  const selection=[{...step,device:"NORTH"},{...step,device:"SOUTH"}];
  const complete=await distribute(room,selection,10000,read);
  assert.equal(complete.deliveries.length,2);
  assert.equal(complete.deliveries[0].bytes+complete.deliveries[1].bytes,complete.spent);
  const limited=await distribute(room,selection,complete.spent-1,read);
  assert.deepEqual(limited.deliveries.map(row=>row.device),["NORTH"]);
  assert.equal(limited.pending[0].device,"SOUTH");
  assert.equal(receive(limited,"NORTH").delivered,true);
  assert.equal(receive(limited,"SOUTH").delivered,false);
  assert.equal(receive(limited,"OTHER").delivered,false);
  assert.throws(()=>receive({...limited,spent:1},"NORTH"),/inconsistent/);
  await assert.rejects(distribute(room,[selection[0],selection[0]],10000,read),/twice/);
});

test("receipt review detects changed names without making the original archive unreadable", async () => {
  const read=memory(synthetic());
  const artifact=await exportRoute(create(),step,10000,read);
  assert.ok(artifact.delivered);
  const revised=directories({names:titles.map(row=>row.id==="A-OLD" ? {...row,title:"River Hall"} : row)});
  const next=new Directory(intake([{id:"DIRECTORY",bytes:revised},{id:"ROUTES",bytes:routes()}]).items);
  const review=await deviceReview(next,artifact.delivery,read);
  assert.ok(review.comparable && review.status==="updated");
  assert.deepEqual(review.naming,[{id:"A",old:"Old Hall",now:"River Hall"}]);
  assert.equal(review.oldAvailable,true);
  const batch=await reviewSet(next,[{device:"NORTH",edition:artifact.delivery}],read);
  assert.equal(batch.checked,1);
  assert.equal(batch.revised,1);
  await assert.rejects(reviewSet(next,[{device:"X",edition:artifact.delivery},{device:"X",edition:artifact.delivery}],read),/duplicate/);
});

test("source footprint and planned work distinguish originals from transported bytes", async () => {
  const directory=create();
  const read=memory(synthetic());
  const arrival={...step,deadline:55};
  const artifact=await exportRoute(directory,arrival,10000,read);
  assert.ok(artifact.delivered);
  const report=footprint(artifact.delivery);
  assert.ok(report.ok);
  assert.equal(report.transportBytes,artifact.bytes);
  assert.equal(report.originBytes,artifact.sourceBytes);
  assert.deepEqual(report.sources.map(x=>x.bundle),["DIRECTORY","ROUTES"]);
  const plan=proofList(directory,arrival,1);
  assert.ok(plan.found);
  assert.equal(plan.extra,1);
  assert.equal(plan.volumes[0].ranges,2);
  const planSet=await inspectEdited(directory,[arrival,{...arrival,deadline:54}],10000,read);
  assert.equal(planSet.outputs.length,1);
  assert.equal(planSet.pending.length,1);
  assert.ok(planSet.notes.some(x=>x.message.includes("available time")));
  assert.throws(()=>editRequests([{...arrival,from:"not a key"}]),/directory key/);
});

test("simultaneous receipts share neither partial files nor a mutable previous result", async () => {
  const folder=await mkdtemp(join(tmpdir(),"wayfinding-io-"));
  try {
    const output=join(folder,"saved");
    const results=await Promise.allSettled([writeNew(output,"first"),writeNew(output,"second")]);
    assert.equal(results.filter(x=>x.status==="fulfilled").length,1);
    const previous=await readFile(output,"utf8");
    assert.ok(previous==="first" || previous==="second");
    await assert.rejects(writeNew(output,"again"),/EEXIST/);
    assert.equal(await readFile(output,"utf8"),previous);
    assert.deepEqual(await readdir(folder),["saved"]);
  } finally {
    await rm(folder,{recursive:true,force:true});
  }
});

test("command-line paths compose the immutable bundle and the saved independent receipt", async () => {
  const folder=await mkdtemp(join(tmpdir(),"wayfinding-desk-"));
  try {
    const pointer=join(folder,"manifest");
    const editable=join(folder,"delivery");
    const original=synthetic();
    const links=[];
    for (const row of original) {
      const path=join(folder,row.id);
      await writeFile(path,row.bytes);
      links.push({id:row.id,path});
    }
    await writeFile(pointer,JSON.stringify(links));
    const schedule=await main(["route",pointer,"A","C","42","100","GUEST","step-free"]);
    assert.ok(schedule && "found" in schedule && schedule.found);
    await main(["export",pointer,"A","C","42","100","GUEST","step-free","10000",editable]);
    const imported=await main(["import",editable]);
    assert.ok(imported && "ok" in imported && imported.ok);
    const match=await main(["audit",pointer,editable]);
    assert.ok(match && "ok" in match && match.ok);
    await assert.rejects(main(["export",pointer,"A","C","42","100","GUEST","step-free","10000",editable]),/EEXIST/);
    await assert.rejects(main(["route",pointer,"A","C","42","100","GUEST","private"]),/expected/);
  } finally {
    await rm(folder,{recursive:true,force:true});
  }
});
