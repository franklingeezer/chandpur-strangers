import { spawn } from "node:child_process";
import { io } from "socket.io-client";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import crypto from "node:crypto";

const PORT = 3111;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "cs-"));
const srv = spawn("node", ["server.js"], { env: { ...process.env, PORT, DATA_DIR: dataDir, IP_SALT: "test" }, stdio: "pipe" });
await new Promise((r) => srv.stdout.on("data", (d) => String(d).includes("running") && r()));

const connect = (cid) => new Promise((res) => { const s = io(`http://localhost:${PORT}`, { auth: cid ? { cid } : {} }); s.on("connect", () => res(s)); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const once = (s, ev, ms = 2000) => new Promise((res, rej) => { const t = setTimeout(() => rej(new Error("timeout " + ev)), ms); s.once(ev, (v) => { clearTimeout(t); res(v); }); });
const quiet = (s, ev, ms = 400) => new Promise((res, rej) => { const f = () => rej(new Error("unexpected " + ev)); s.once(ev, f); setTimeout(() => { s.off(ev, f); res(); }, ms); });

try {
  for (const p of ["/", "/legal.html"]) assert.equal((await fetch(`http://localhost:${PORT}${p}`)).status, 200);
  console.log("ok  landing and legal pages served");

  const [a, b, c] = [await connect(), await connect(), await connect()];

  c.emit("join", { adult: false });
  assert.equal(await once(c, "notice"), "adult_required");
  console.log("ok  18+ gate enforced");

  const ma = once(a, "matched"), mb = once(b, "matched");
  a.emit("join", { adult: true }); b.emit("join", { adult: true });
  await Promise.all([ma, mb]);
  console.log("ok  two users matched");

  const got = once(b, "message");
  a.emit("message", "hello from Matlab");
  assert.equal(await got, "hello from Matlab");
  console.log("ok  message delivered");

  const blocked = once(a, "notice"), none = quiet(b, "message");
  const ack = await new Promise((r) => a.emit("message", "call me 01712345678", r));
  assert.equal(ack.ok, false);
  assert.equal(await blocked, "blocked"); await none;
  console.log("ok  phone number blocked early in chat");

  const blocked2 = once(a, "notice");
  a.emit("message", "০১৭১২৩৪৫৬৭৮৯");
  assert.equal(await blocked2, "blocked");
  console.log("ok  Bangla-digit phone number blocked");

  const ok = once(b, "report_ok");
  b.emit("report", "scam");
  await ok;
  const lines = fs.readFileSync(path.join(dataDir, "reports.jsonl"), "utf8").trim().split("\n");
  assert.equal(lines.length, 1);
  assert.equal(JSON.parse(lines[0]).reason, "scam");
  console.log("ok  report saved with chat log");

  await new Promise((r) => setTimeout(r, 800)); // join throttle is 700ms
  const left = once(b, "partner_left");
  a.emit("join", { adult: true });
  await left;
  console.log("ok  partner notified when someone presses Next");

  a.close(); b.close(); c.close();

  // Ban flow: 3 distinct reporters ban one browser ID; a different browser on the same IP is not affected.
  const v = await connect(crypto.randomUUID());
  for (let i = 0; i < 3; i++) {
    const r = await connect(crypto.randomUUID());
    const m1 = once(v, "matched"), m2 = once(r, "matched");
    v.emit("join", { adult: true }); r.emit("join", { adult: true });
    await Promise.all([m1, m2]);
    const rep = once(r, "report_ok"); r.emit("report", "harassment"); await rep;
    const gone = once(v, "partner_left"); r.close(); await gone;
    await sleep(800);
  }
  const banned = once(v, "banned"); v.emit("join", { adult: true }); await banned;
  console.log("ok  browser ID banned after 3 distinct reporters");

  const w = await connect(crypto.randomUUID());
  const searching = once(w, "searching"); w.emit("join", { adult: true }); await searching;
  console.log("ok  another browser on the same IP is not banned");
  v.close(); w.close();
  console.log("\nAll smoke tests passed.");
} catch (e) { console.error("FAIL:", e.message); process.exitCode = 1; }
finally { srv.kill(); process.exit(process.exitCode ?? 0); }