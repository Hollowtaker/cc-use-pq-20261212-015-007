import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { appendFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pack, unpack, digest, HEADER_BYTES, DIR_BYTES, PACK_LIMIT } from "../src/package/archive.js";
import { assets, fixedRead, intake, manifest, openSet } from "../src/package/intake.js";
import { compareFiles, contents, sectionDependents, transcode } from "../src/package/inspection.js";
import { decodeFact } from "../src/package/model.js";
import { checkReplacement, sourceExposure } from "../src/package/triage.js";
import { directories, routes, synthetic, buildings, foot, step } from "../examples/synthetic.js";

test("old and new bundle editions retain distinct physical ranges alongside lossless domain values", () => {
  const captured=synthetic();
  const a=unpack(captured[0].bytes);
  const b=unpack(captured[1].bytes);
  assert.equal(a.edition,1);
  assert.equal(b.edition,2);
  assert.deepEqual(a.issues,[]);
  assert.deepEqual(b.issues,[]);
  assert.deepEqual(a.sections[0].records,buildings);
  assert.deepEqual(b.sections[0].records,foot);
  assert.deepEqual(b.sections.map(x=>x.position.section),[7,10,11]);
  for (const [file, decoded] of [[captured[0],a],[captured[1],b]] as const) {
    for (const {position} of decoded.sections) {
      assert.equal(position.hash,digest(file.bytes.subarray(position.start,position.end)));
      assert.ok(position.end>position.start);
    }
  }
});

test("a damaged compressed section stays isolated from independently verified sections", () => {
  const source=routes();
  const material=unpack(source);
  const changed=Buffer.from(source);
  const hole=material.sections[1].position;
  changed[hole.start] ^= 0x10;
  const result=unpack(changed);
  assert.deepEqual(result.sections.map(row=>row.position.section),[7,11]);
  assert.equal(result.physical,source.length);
  assert.equal(result.issues.length,1);
  assert.equal(result.issues[0].section,hole.section);
  assert.equal(result.issues[0].offset,hole.start);
  assert.match(result.issues[0].reason,/check value/);
});

test("an incomplete directory withholds all ranges but an incomplete payload leaves the verified prefix", () => {
  const source=routes();
  const cutHeader=unpack(source.subarray(0,HEADER_BYTES+DIR_BYTES-1));
  assert.deepEqual(cutHeader.sections,[]);
  assert.match(cutHeader.issues[0].reason,/directory is incomplete/);
  const payload=unpack(source.subarray(0,-1));
  assert.deepEqual(payload.sections.map(row=>row.position.section),[7,10]);
  assert.deepEqual(payload.issues.map(row=>row.section),[11]);
  assert.match(payload.issues[0].reason,/not fully present/);
});

test("a coherent directory with the wrong recorded plain length cannot convince the reader", () => {
  const source=Buffer.from(routes());
  const shuttle=HEADER_BYTES+DIR_BYTES;
  source.writeUInt32BE(source.readUInt32BE(shuttle+12)-1,shuttle+12);
  const directory=source.subarray(HEADER_BYTES,HEADER_BYTES+3*DIR_BYTES);
  source.writeUInt32BE(createHash("sha256").update(directory).digest().readUInt32BE(),12);
  const read=unpack(source);
  assert.deepEqual(read.sections.map(row=>row.position.section),[7,11]);
  assert.equal(read.issues[0].section,10);
  assert.ok(read.issues[0].reason.length>0);
});

test("unindexed trailing data and oversize bundles are withheld", () => {
  const source=routes();
  const longer=Buffer.concat([source,Buffer.from([0])]);
  const rejected=unpack(longer);
  assert.equal(rejected.sections.length,0);
  assert.equal(rejected.issues[0].section,null);
  assert.equal(rejected.issues[0].offset,source.length);
  assert.match(rejected.issues[0].reason,/unregistered/);
  assert.match(unpack(Buffer.alloc(PACK_LIMIT+1)).issues[0].reason,/length/);
  assert.match(unpack(Buffer.alloc(15)).issues[0].reason,/length/);
});

test("strict section records validate dates, place roles and physical presentation", () => {
  const terminal=buildings[0];
  assert.throws(()=>decodeFact("place",{...terminal,opens:200,closes:200}),/expiry/);
  assert.throws(()=>decodeFact("place",{...terminal,role:"lift"}),/place role/);
  assert.throws(()=>decodeFact("place",{...terminal,extra:true}),/unexpected fields/);
  assert.throws(()=>decodeFact("place",{...terminal,id:"A B"}),/directory key/);
  assert.throws(()=>decodeFact("name",{type:"name",id:"Z",place:"A",channel:"GUEST",title:"e\u0301",from:20,to:70}),/printable/);
  assert.throws(()=>decodeFact("foot",{...foot[0],stepFree:"yes"}),/accessibility/);
  assert.throws(()=>decodeFact("foot",{...foot[0],b:foot[0].a}),/same place/);
  assert.throws(()=>decodeFact("shuttle",{...foot[0]}),/section type/);
});

test("encoder does not mix versions or accept duplicate section and record identifiers", () => {
  const verified={id:1,kind:"place" as const,records:buildings,zipped:false};
  assert.throws(()=>pack([{...verified,zipped:true}],1),/older edition/);
  assert.throws(()=>pack([verified,{...verified}],1),/repeats a section/);
  assert.throws(()=>pack([{...verified,records:[...buildings,buildings[0]]}],1),/duplicate identities/);
  assert.throws(()=>pack([{...verified,records:[]}],1),/row count/);
  assert.throws(()=>pack([{...verified,id:0}],1),/section identifier/);
  assert.throws(()=>pack([],2),/directory count/);
});

test("intake provenance is deterministic across input deliveries and contents count each physical range once", () => {
  const items=synthetic();
  const a=intake(items);
  assert.deepEqual(a,intake(items.toReversed()));
  assert.equal(a.physical,items.reduce((total,row)=>total+row.bytes.length,0));
  assert.equal(a.items.length,15);
  const result=contents(a);
  assert.deepEqual(result.map(row=>row.type),["place","name","foot","shuttle","bulletin"]);
  const folded=result[0].bundles[0];
  assert.equal(folded.facts,4);
  assert.equal(folded.sections.length,1);
  assert.equal(folded.physical,folded.sections[0].end-folded.sections[0].start);
  assert.throws(()=>intake([items[0],items[0]]),/duplicate bundle/);
  assert.throws(()=>intake([]),/bundle count/);
});

test("transcoding retains data and will not produce a purportedly complete edition from damaged input", () => {
  const source=routes();
  const fixture=transcode(source,1);
  assert.equal(fixture.converted,true);
  if (!fixture.converted) return;
  assert.equal(fixture.records,6);
  assert.equal(fixture.before,source.length);
  assert.equal(unpack(fixture.output).edition,1);
  assert.deepEqual(unpack(fixture.output).sections.map(row=>row.records),unpack(source).sections.map(row=>row.records));
  assert.equal(transcode(source.subarray(0,-2),1).converted,false);
});

test("bundle comparison and dependency explain change without replacing other material", () => {
  const fixture=synthetic();
  const original=intake(fixture);
  const sub=intake([fixture[0],{id:"RECOVERED",bytes:fixture[1].bytes}]);
  const changes=compareFiles(original,sub);
  assert.deepEqual(changes.map(row=>[row.bundle,row.change]),[["DIRECTORY","unchanged"],["RECOVERED","added"],["ROUTES","missing"]]);
  const impact=sectionDependents(original,"DIRECTORY",1);
  assert.equal(impact.records,4);
  assert.deepEqual(impact.unavailable.map(x=>x.id),["A","B","C","D"]);
  assert.deepEqual(impact.dangling.map(x=>x.connection),["STAIRS","WALK","WEST","ELM"]);
  assert.deepEqual(sectionDependents(original,"ROUTES",99).dangling,[]);
});

test("filenames and exact reads are metered with the original section fingerprint", async () => {
  const dir=await mkdtemp(join(tmpdir(),"wayfinding-files-"));
  try {
    const target=join(dir,"dir.pack");
    const manifestPath=join(dir,"manifest.json");
    const bytes=directories();
    await writeFile(target,bytes);
    await writeFile(manifestPath,JSON.stringify([{id:"DIR",path:target}]));
    const {state,locate}=await openSet(await manifest(manifestPath));
    const place=state.items[0].at;
    assert.equal(digest((await locate(place))!),place.hash);
    assert.equal(await locate({...place,hash:"0".repeat(64)}),null);
    assert.equal(await locate({...place,bundle:"MISSING"}),null);
    assert.throws(()=>assets([{id:"DIR",path:target,stamp:"extra"}]),/unexpected fields/);
    await assert.rejects(fixedRead(target,PACK_LIMIT,{start:-1,end:10}),/range/);
    await appendFile(target,Buffer.alloc(1));
    await assert.rejects(fixedRead(target,bytes.length),/allowance/);
  } finally {
    await rm(dir,{recursive:true,force:true});
  }
});

test("physical replacement checks the same bundle and explains a route recovery separately from byte budget", () => {
  const actual=synthetic();
  const trimmed=actual[1].bytes.subarray(0,unpack(actual[1].bytes).sections[1].position.start + 1);
  const previous=[actual[0],{...actual[1],bytes:trimmed}];
  const accepted=checkReplacement(previous,actual[1],10000,[step]);
  assert.equal(accepted.accepted,true);
  if (!accepted.accepted) return;
  assert.equal(accepted.impacts[0].old,null);
  assert.equal(accepted.impacts[0].proposed,55);
  assert.equal(accepted.impacts[0].status,"restored");
  assert.deepEqual(accepted.inventory.map(row=>[row.section,row.before,row.after]),[[7,3,3],[10,0,1],[11,0,2]]);
  assert.equal(checkReplacement(previous,actual[1],1,[step]).accepted,false);
  assert.equal(checkReplacement(previous,previous[1],10000,[step]).accepted,false);
  const gone=sourceExposure(actual,"ROUTES",10000,[step]);
  assert.equal(gone.known,true);
  if (gone.known) assert.deepEqual(gone.held,[{origin:"A",destination:"C",previous:55}]);
});
