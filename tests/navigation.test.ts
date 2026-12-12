import assert from "node:assert/strict";
import test from "node:test";
import { Directory, sources } from "../src/directory/index.js";
import { aliases, namingWindow, overlaps, unconnected } from "../src/directory/audit.js";
import { locationBrief, retiringNames, transitionBrief } from "../src/directory/readiness.js";
import { intake } from "../src/package/intake.js";
import { pack } from "../src/package/archive.js";
import { journey } from "../src/navigation/journeys.js";
import { advisories, arrivals, compared, lookup } from "../src/navigation/frontdesk.js";
import { availability, connectionBrief, departures } from "../src/navigation/timetable.js";
import { buildings, bulletins, directories, foot, routes, shuttle, step, synthetic, titles } from "../examples/synthetic.js";

function withBundles(dir=directories(), route=routes()) {
  return new Directory(intake([{id:"DIRECTORY",bytes:dir},{id:"ROUTES",bytes:route}]).items);
}

test("an effective rename is half-open and past times remain retrievable", () => {
  const dir=withBundles();
  const old=dir.names("A","GUEST",79);
  const replacement=dir.names("A","GUEST",80);
  const shutdown=dir.names("A","GUEST",200);
  assert.equal(old.known && old.title,"Old Hall");
  assert.equal(replacement.known && replacement.title,"Elm Hall");
  assert.equal(shutdown.known,false);
  assert.deepEqual(shutdown.sources,[]);
  const window=namingWindow(dir,"A","GUEST",60,90);
  assert.deepEqual(window.windows.map(x=>[x.start,x.end,x.title]),[[60,80,"Old Hall"],[80,90,"Elm Hall"]]);
  assert.equal(window.windows[0].proof.length,2);
});

test("ambiguous names are distinguished from absent places and channel names", () => {
  const collision={...titles[1],id:"CLASH",from:75,to:85,title:"Elder Hall"};
  const dir=withBundles(directories({names:[...titles,collision]}));
  assert.deepEqual(dir.names("A","GUEST",76).options,["Elder Hall","Old Hall"]);
  assert.equal(dir.names("A","STAFF",76).known,false);
  assert.equal(namingWindow(dir,"Z","GUEST",75,91).exists,false);
  const issues=overlaps(dir,"GUEST",74,89);
  assert.deepEqual(issues.map(row=>[row.place,row.start,row.end]),[["A",75,80],["A",80,85]]);
  assert.ok(issues.every(row=>row.title===null));
  assert.equal(dir.names("A","GUEST",85).known,true);
});

test("unconnected facts and identifier collisions retain traceable ranges", () => {
  const f=synthetic();
  const extra=pack([{id:1,kind:"place",zipped:false,records:[{...buildings[1],floor:9}]}],1);
  const dir=new Directory(intake([...f,{id:"NEW",bytes:extra}]).items);
  assert.equal(dir.collisions.length,1);
  assert.equal(dir.collisions[0].id,"B");
  assert.equal(dir.collisions[0].proof.length,2);
  const rows=unconnected(dir,2);
  assert.equal(rows.count,4);
  assert.equal(rows.omitted,2);
  assert.ok(rows.shown.every(row=>row.required==="B" && row.evidence.length===1));
  assert.equal(dir.place("B",40),null);
});

test("step-free route gives exact departure, arrival, notices and unique proof", () => {
  const dir=withBundles();
  const a=journey(dir,step);
  const b=journey(dir,{...step,kind:"all"});
  assert.ok(a.found && b.found);
  assert.equal(a.arrive,55);
  assert.equal(b.arrive,53);
  assert.deepEqual(a.legs.map(x=>[x.connection,x.depart,x.arrive]),[["WALK",42,50],["ELM",50,55]]);
  assert.deepEqual(a.nodes.map(x=>x.title),["Old Hall","Interchange","East Gate"]);
  assert.deepEqual(a.legs[1].notices,["Have local passes ready.","Use the temporary platform."]);
  assert.deepEqual(a.proof,sources(a.proof));
  assert.equal(a.proof.length,5);
});

test("a later arrival may wait for a displayable name without passing departure closure", () => {
  const updated=titles.map(row=>row.place==="B" ? {...row,from:60} : row);
  const delayed=withBundles(directories({names:updated}));
  const result=journey(delayed,step);
  assert.ok(result.found);
  assert.equal(result.legs[0].depart,52);
  assert.equal(result.legs[0].arrive,60);
  assert.equal(result.arrive,65);
  const closed=withBundles(directories({names:updated,places:buildings.map(row=>row.id==="A" ? {...row,closes:49} : row)}));
  assert.equal(journey(closed,step).found,false);
});

test("arrival deadline is inclusive while closing time is exclusive", () => {
  const dir=withBundles();
  const before=journey(dir,{...step,deadline:54});
  assert.equal(before.found,false);
  assert.equal(journey(dir,{...step,deadline:55}).found,true);
  const closing=buildings.map(row=>row.id==="C" ? {...row,closes:55} : row);
  assert.equal(journey(withBundles(directories({places:closing})),step).found,false);
  assert.throws(()=>journey(dir,{...step,deadline:step.at}),/arrival deadline/);
  assert.throws(()=>journey(dir,{...step,deadline:step.at+1441}),/arrival deadline/);
});

test("the same stop may be revisited without suggesting travel to a different location", () => {
  const found=journey(withBundles(),{...step,to:"A"});
  assert.ok(found.found);
  assert.equal(found.arrive,step.at);
  assert.deepEqual(found.legs,[]);
  assert.equal(found.nodes.length,1);
  assert.equal(found.proof.length,2);
});

test("shuttle direction is preserved and the planner refuses missing interchanges", () => {
  const dir=withBundles();
  assert.equal(journey(dir,{...step,from:"C",to:"A"}).found,false);
  assert.equal(journey(dir,{...step,from:"C",to:"A",kind:"all"}).found,true);
  const alternate={...shuttle[0],a:"MISSING"};
  const sparse=withBundles(directories(),routes({shuttles:[alternate]}));
  const diagnostic=unconnected(sparse,100);
  assert.deepEqual(diagnostic.shown.map(row=>[row.record,row.required]),[["ELM","MISSING"]]);
  assert.equal(journey(sparse,step).found,false);
});

test("public label lookup does not route ambiguous or future display names", () => {
  const dir=withBundles();
  const current=lookup(dir,{origin:"Old Hall",destination:"East Gate"},step);
  assert.ok(current.resolved && current.result.found);
  assert.equal(current.result.arrive,55);
  assert.equal(lookup(dir,{origin:"Elm Hall",destination:"East Gate"},step).resolved,false);
  const duplicate=[...titles,{...titles[0],id:"SAME",place:"B"}];
  const conflict=withBundles(directories({names:duplicate}));
  const matches=aliases(conflict,"Old Hall","GUEST",42);
  assert.equal(matches.ambiguous,true);
  assert.deepEqual(matches.choices.map(x=>x.place),["A","B"]);
  assert.equal(lookup(conflict,{origin:"Old Hall",destination:"East Gate"},step).resolved,false);
});

test("route comparisons and destination summaries track continued service through a rename", () => {
  const dir=withBundles();
  const delta=compared(dir,step,45);
  assert.ok(delta.first.found && delta.second.found);
  assert.equal(delta.second.arrive,105);
  assert.deepEqual(delta.removed,[]);
  assert.deepEqual(delta.changedNames,[{stop:"A",old:"Old Hall",current:"Elm Hall"}]);
  const reachable=arrivals(dir,"A","GUEST",42,80,1);
  assert.equal(reachable.active,true);
  if (reachable.active) {
    assert.equal(reachable.reachableCount,2);
    assert.equal(reachable.unreachableCount,0);
    assert.deepEqual(reachable.founds.map(x=>x.stop),["C"]);
  }
  assert.equal(arrivals(dir,"A","GUEST",1,50,1).active,false);
});

test("place and transition briefs retain closure notices, actual approaches and exact proof budget", () => {
  const dir=withBundles();
  const info=locationBrief(dir,"C","GUEST",45);
  assert.ok(info.found);
  assert.equal(info.name,"East Gate");
  assert.equal(info.advisories[0].id,"GUESTS");
  assert.equal(info.approaches[0].id,"STAIRS");
  assert.equal(info.approaches[0].accessible,false);
  const full=transitionBrief(dir,"GUEST",30,110,10000);
  assert.equal(full.result.length,4);
  assert.deepEqual(full.issues,[]);
  assert.equal(full.used,full.result.reduce((total,row)=>total+row.extraBytes,0));
  const capped=transitionBrief(dir,"GUEST",30,110,full.used-1);
  assert.equal(capped.result.length,0);
  assert.equal(capped.issues.length,4);
  assert.deepEqual(retiringNames(dir,"GUEST",30,110,5).transitions.map(row=>[row.id,row.changeAt,row.from,row.to]),
    [["A",80,"Old Hall","Elm Hall"]]);
});

test("departure inventory ties public timetable to names at arrival and displays per-link advisories", () => {
  const dir=withBundles();
  const early=departures(dir,"B","GUEST",42,73,2);
  assert.ok(early.exists);
  assert.equal(early.total,3);
  assert.equal(early.excludedCount,0);
  assert.deepEqual(early.departures.map(row=>[row.at,row.arrive,row.title]),[[50,55,"East Gate"],[60,65,"East Gate"]]);
  const unavailable=withBundles(directories({names:titles.map(row=>row.place==="C" ? {...row,from:65} : row)}));
  const due=departures(unavailable,"B","GUEST",42,73,5);
  assert.ok(due.exists);
  assert.equal(due.excludedCount,1);
  assert.equal(due.excluded[0].time,50);
  assert.ok(advisories(dir,"C","GUEST",35,151).found);
  const link=connectionBrief(dir,"ELM","GUEST",51);
  assert.ok(link.found);
  assert.deepEqual(link.legs.map(row=>row.at),[60]);
  assert.deepEqual(link.notices,[bulletins[0].message]);
});

test("batch availability handles samples after scheduled connections disappear", () => {
  const dir=withBundles();
  const report=availability(dir,{...step,earliest:42,latest:97,frequency:10},3);
  assert.equal(report.evaluated,6);
  assert.equal(report.available,5);
  assert.equal(report.stepFree,5);
  assert.deepEqual(report.periods.map(row=>row.depart),[42,52,62]);
  assert.equal(report.hidden,3);
  assert.throws(()=>availability(dir,{...step,earliest:42,latest:300,frequency:1},4),/too many transfer windows/);
});
