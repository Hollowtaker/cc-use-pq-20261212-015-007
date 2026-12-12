import assert from "node:assert/strict";
import { digest } from "../src/package/archive.js";
import { intake, type Input, type Origin } from "../src/package/intake.js";
import { Directory } from "../src/directory/index.js";
import { journey, type Query } from "../src/navigation/journeys.js";
import { exportRoute, importRoute } from "../src/field/edition.js";
import { distribute, receive } from "../src/field/catalog.js";
import { reviewSet } from "../src/field/receipts.js";
import { directories, foot, memory, routes, shuttle, synthetic } from "./synthetic.js";

// Two service terminals: EAST rides to gate C, WEST rides to gate D.
const east: Query = { from:"A", to:"C", at:42, deadline:100, channel:"GUEST", kind:"step-free" };
const west: Query = { from:"A", to:"D", at:42, deadline:100, channel:"GUEST", kind:"step-free" };

// Guidance material each terminal verified last time (kept as portable receipts).
const previous = synthetic();
const previousDesk = new Directory(intake(previous).items);
const oldEast = await exportRoute(previousDesk, east, 1_000_000, memory(previous));
const oldWest = await exportRoute(previousDesk, west, 1_000_000, memory(previous));
assert.ok(oldEast.delivered && oldWest.delivered);
assert.ok(importRoute(oldEast.delivery).ok && importRoute(oldWest.delivery).ok);

// The desk's currently held, fully valid material: same directory bundle, revised route bundle
// (ELM ride 5 -> 8 minutes, WEST walk 20 -> 14 minutes). No remote originals are reachable.
const held: Input[] = [
  { id:"DIRECTORY", bytes:directories() },
  { id:"ROUTES", bytes:routes({
    foot:foot.map(row => row.id==="WEST" ? { ...row, minutes:14 } : row),
    shuttles:shuttle.map(row => row.id==="ELM" ? { ...row, ride:8 } : row),
  }) },
];
const heldState = intake(held);
assert.ok(heldState.files.every(file => file.issues.length===0));
const desk = new Directory(heldState.items);
const readHeld = memory(held);

// The desk retains old and new bundles, so past origin ranges stay auditable later.
const retained = new Map<string, Buffer[]>();
for (const item of [...previous, ...held]) {
  const list = retained.get(item.id) ?? [];
  if (!list.some(bytes => bytes.equals(item.bytes))) list.push(item.bytes);
  retained.set(item.id, list);
}
const readRetained = async (at: Origin) => {
  for (const bytes of retained.get(at.bundle) ?? []) {
    if (at.end<=bytes.length) {
      const slice = bytes.subarray(at.start, at.end);
      if (digest(slice)===at.hash) return slice;
    }
  }
  return null;
};

// Updated true routes: one identical segment (WALK), one differing segment per terminal.
const truthEast = journey(desk, east);
const truthWest = journey(desk, west);
assert.ok(truthEast.found && truthWest.found);
const legsEast = truthEast.legs.map(row => row.connection);
const legsWest = truthWest.legs.map(row => row.connection);
assert.deepEqual(legsEast, ["WALK","ELM"]);
assert.deepEqual(legsWest, ["WALK","WEST"]);
assert.equal(legsEast[0], legsWest[0]);
assert.notEqual(legsEast[1], legsWest[1]);

// Minimal independently re-verifiable updates, prepared separately from held material only.
const updateEast = await exportRoute(desk, east, 4*1024*1024, readHeld);
const updateWest = await exportRoute(desk, west, 4*1024*1024, readHeld);
assert.ok(updateEast.delivered && updateWest.delivered);
assert.ok(importRoute(updateEast.delivery).ok && importRoute(updateWest.delivery).ok);
assert.ok(updateEast.bytes<updateEast.sourceBytes && updateWest.bytes<updateWest.sourceBytes);

// Incomplete packages are never staged: one byte short already refuses the export.
const short = await exportRoute(desk, west, updateWest.bytes-1, readHeld);
assert.ok(!short.delivered && "required" in short && short.required===updateWest.bytes);

// Two allowances exactly one byte apart: the exact total, and one less.
const total = updateEast.bytes+updateWest.bytes;
const requests = [{ device:"EAST", ...east }, { device:"WEST", ...west }];
const full = await distribute(desk, requests, total, readHeld);
const tight = await distribute(desk, requests, total-1, readHeld);
assert.equal(full.spent, total);
assert.equal(full.deliveries.length, 2);
assert.deepEqual(full.pending, []);
assert.equal(tight.spent, updateEast.bytes);
assert.deepEqual(tight.deliveries.map(row => row.device), ["EAST"]);
assert.equal(tight.pending.length, 1);
const missing = tight.pending[0];
assert.equal(missing.device, "WEST");
assert.equal(missing.reason, "independent edition exceeds transfer allowance");
assert.equal(missing.required, updateWest.bytes);

// Byte accounting is checkable at the receiver; every successful terminal independently
// restores the true route from its package alone, with no access to the originals.
const restoredFullEast = receive(full, "EAST");
const restoredFullWest = receive(full, "WEST");
const restoredTightEast = receive(tight, "EAST");
const restoredTightWest = receive(tight, "WEST");
assert.ok(restoredFullEast.delivered && restoredFullWest.delivered && restoredTightEast.delivered);
assert.ok(!restoredTightWest.delivered);
assert.equal(restoredFullEast.result.route.arrive, truthEast.arrive);
assert.equal(restoredFullWest.result.route.arrive, truthWest.arrive);
assert.equal(restoredTightEast.result.route.arrive, truthEast.arrive);
assert.deepEqual(restoredFullEast.result.route.legs.map(row => row.connection), legsEast);
assert.deepEqual(restoredFullWest.result.route.legs.map(row => row.connection), legsWest);
assert.deepEqual(restoredTightEast.result.route.legs.map(row => row.connection), legsEast);

// Past valid receipts stay viewable: offline at each terminal, and comparable at the desk.
assert.ok(importRoute(oldEast.delivery).ok && importRoute(oldWest.delivery).ok);
const review = await reviewSet(desk, [
  { device:"EAST", edition:oldEast.delivery },
  { device:"WEST", edition:oldWest.delivery },
], readRetained);
assert.equal(review.checked, 2);
assert.equal(review.revised, 2);
const reviewOf = (device: string) => {
  const found = review.receipts.find(row => row.device===device);
  assert.ok(found && found.result.comparable && found.result.status==="updated" && found.result.oldAvailable);
  return found.result;
};
const reviewEast = reviewOf("EAST");
const reviewWest = reviewOf("WEST");

console.log(JSON.stringify({
  heldBundles:heldState.files.map(file => ({ bundle:file.bundle, sections:file.sections, bytes:file.bytes, issues:file.issues.length })),
  updatedRoutes:{
    sharedSegment:legsEast[0],
    EAST:{ legs:legsEast, arrive:truthEast.arrive },
    WEST:{ legs:legsWest, arrive:truthWest.arrive },
  },
  minimalUpdates:{
    EAST:{ bytes:updateEast.bytes, sourceBytes:updateEast.sourceBytes, origins:updateEast.delivery.origins.length },
    WEST:{ bytes:updateWest.bytes, sourceBytes:updateWest.sourceBytes, origins:updateWest.delivery.origins.length },
  },
  incompleteNotStaged:{ attemptedBytes:updateWest.bytes-1, delivered:short.delivered, required:updateWest.bytes },
  allowanceChecks:{
    full:{ allowance:full.allowance, spent:full.spent,
      delivered:full.deliveries.map(row => ({ device:row.device, bytes:row.bytes })), pending:full.pending },
    tight:{ allowance:tight.allowance, spent:tight.spent,
      delivered:tight.deliveries.map(row => ({ device:row.device, bytes:row.bytes })), pending:tight.pending },
  },
  independentRestore:{
    full:{ EAST:restoredFullEast.result.route.arrive, WEST:restoredFullWest.result.route.arrive },
    tight:{ EAST:restoredTightEast.result.route.arrive, WEST:restoredTightWest.delivered ? null : restoredTightWest.reason },
  },
  pastReceipts:{
    viewableWithoutOriginals:{ EAST:importRoute(oldEast.delivery).ok, WEST:importRoute(oldWest.delivery).ok },
    review:{
      checked:review.checked, revised:review.revised,
      EAST:{ previous:reviewEast.previous, current:reviewEast.current, oldAvailable:reviewEast.oldAvailable },
      WEST:{ previous:reviewWest.previous, current:reviewWest.current, oldAvailable:reviewWest.oldAvailable },
    },
  },
}));
