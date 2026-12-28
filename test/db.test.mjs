import { newDb } from "pg-mem";
import assert from "node:assert/strict";
import { createStore } from "../db.js";

const { Pool } = newDb().adapters.createPg();
const store = createStore({ pool: new Pool() });
const DAY = 24 * 60 * 60 * 1000;

await store.init();
console.log("ok  tables created");

await store.saveReport({ reason: "scam", reportedId: "id1", reportedIp: "ip1", chat: [{ from: "reported", text: "hi", t: 1 }] });
console.log("ok  report saved");

await store.saveReport({ reason: "other", reportedId: "id2", reportedIp: "ip2", chat: [] });
let list = await store.listReports({ limit: 10 });
assert.equal(list.length, 2);
assert.equal(list[0].reportedId, "id2"); // newest first
assert.ok(Array.isArray(list[1].chat) && list[1].chat[0].text === "hi");
assert.equal((await store.listReports({ limit: 10, beforeId: list[0].id })).length, 1);
assert.equal(await store.deleteReport(list[0].id), 1);
assert.equal((await store.listReports({ limit: 10 })).length, 1);
console.log("ok  reports listed (newest first, paged) and deleted");

const until = Date.now() + DAY;
await store.saveBan("id", "id1", until);
await store.saveBan("id", "id1", until + 1000); // upsert, not a duplicate
await store.saveBan("ip", "ip1", Date.now() - 1000); // already expired
const bans = await store.loadBans();
assert.equal(bans.length, 1);
assert.equal(bans[0].kind, "id");
assert.equal(bans[0].until, until + 1000);
console.log("ok  bans saved, updated and reloaded (expired ones skipped)");

await store.saveBan("id", "temp", until);
await store.deleteBan("id", "temp");
assert.equal((await store.loadBans()).length, 1);
console.log("ok  a ban can be removed");

let removed = await store.cleanup(30);
assert.equal(removed.reports, 0);
assert.equal(removed.bans, 1); // the already-expired IP ban
removed = await store.cleanup(30, Date.now() + 31 * DAY);
assert.equal(removed.reports, 1);
assert.equal(removed.bans, 1); // the ID ban has expired by then too
console.log("ok  reports older than 30 days and expired bans are deleted");

console.log("\nAll database tests passed.");