import assert from "node:assert/strict";
import {mkdtemp,writeFile,rm} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {main} from "../src/main.js";
import {synthetic} from "./synthetic.js";

const materials=synthetic();
const dir=await mkdtemp(join(tmpdir(),"wayfinding-practice-"));
try {
  const names=[];
  for (const item of materials) {
    const path=join(dir,item.id);
    await writeFile(path,item.bytes);
    names.push({id:item.id,path});
  }
  const files=join(dir,"manifest.json"), output=join(dir,"terminal.json");
  await writeFile(files,JSON.stringify(names));
  const before=await main(["name",files,"A","GUEST","79"]);
  const after=await main(["name",files,"A","GUEST","80"]);
  assert.ok(before && "title" in before && before.title==="Old Hall");
  assert.ok(after && "title" in after && after.title==="Elm Hall");
  const full=await main(["route",files,"A","C","42","120","GUEST","step-free"]);
  assert.ok(full && "arrive" in full && full.arrive===55);
  const ship=await main(["export",files,"A","C","42","120","GUEST","step-free","3000",output]);
  assert.ok(ship && "delivered" in ship && ship.delivered);
  const portable=await main(["import",output]);
  assert.ok(portable && "ok" in portable && portable.ok);
  const clipped=materials[1].bytes.subarray(0,-2);
  await writeFile(names[1].path,clipped);
  const inspected=await main(["inventory",files]);
  assert.ok(inspected && "files" in inspected && inspected.files[1].issues[0].section===11);
  const later=await main(["route",files,"A","C","42","120","GUEST","step-free"]);
  assert.ok(later && "arrive" in later && later.arrive===55);
  const audit=await main(["audit",files,output]);
  assert.ok(audit && "ok" in audit && !audit.ok);
  console.log(JSON.stringify({old:before.title,renamed:after.title,arrival:full.arrive,
    portable:portable.ok,lossAt:inspected.files[1].issues[0].section,arrivalAfterLoss:later.arrive,originsStillVerifiable:audit.ok}));
} finally {
  await rm(dir,{recursive:true,force:true});
}
