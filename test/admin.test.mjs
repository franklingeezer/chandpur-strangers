import { spawn } from "node:child_process";
import assert from "node:assert/strict";

const PW = "correct-horse-battery-1";
const start = async (port, env) => {
  const srv = spawn("node", ["server.js"], { env: { ...process.env, PORT: port, IP_SALT: "test", ...env }, stdio: "pipe" });
  await new Promise((r) => srv.stdout.on("data", (d) => String(d).includes("running") && r()));
  return srv;
};
const call = (port, path, { method = "GET", body, cookie, header = true } = {}) =>
  fetch(`http://localhost:${port}${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}), ...(header ? { "X-Admin-Request": "1" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });

const off = await start(3113, { ADMIN_PASSWORD: "" });
const srv = await start(3112, { ADMIN_PASSWORD: PW });
try {
  assert.equal((await call(3113, "/admin")).status, 404);
  console.log("ok  admin page is off when ADMIN_PASSWORD is not set");

  const page = await call(3112, "/admin");
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-security-policy"), /default-src 'none'/);
  assert.equal(page.headers.get("x-frame-options"), "DENY");
  console.log("ok  admin page served with strict security headers");

  assert.equal((await call(3112, "/admin/api/bans")).status, 401);
  assert.equal((await call(3112, "/admin/api/stats")).status, 401);
  console.log("ok  API needs a login");

  assert.equal((await call(3112, "/admin/api/login", { method: "POST", body: { password: "wrong" } })).status, 401);
  const ok = await call(3112, "/admin/api/login", { method: "POST", body: { password: PW } });
  assert.equal(ok.status, 200);
  const setCookie = ok.headers.get("set-cookie");
  assert.match(setCookie, /HttpOnly/i);
  assert.match(setCookie, /SameSite=Strict/i);
  const cookie = setCookie.split(";")[0];
  console.log("ok  wrong password rejected, right one gives an HttpOnly SameSite=Strict cookie");

  const stats = await (await call(3112, "/admin/api/stats", { cookie })).json();
  assert.equal(typeof stats.online, "number");
  assert.equal((await call(3112, "/admin/api/bans", { cookie: "cs_admin=1.fake" })).status, 401);
  console.log("ok  stats work with the cookie, forged cookie rejected");

  const key = "0123456789abcdef";
  assert.equal((await call(3112, "/admin/api/ban", { method: "POST", cookie, header: false, body: { kind: "id", key, hours: 24 } })).status, 403);
  assert.equal((await call(3112, "/admin/api/ban", { method: "POST", cookie, body: { kind: "id", key: "short", hours: 24 } })).status, 400);
  assert.equal((await call(3112, "/admin/api/ban", { method: "POST", cookie, body: { kind: "id", key, hours: 24 } })).status, 200);
  let bans = (await (await call(3112, "/admin/api/bans", { cookie })).json()).bans;
  assert.equal(bans.length, 1);
  assert.equal(bans[0].key, key);
  assert.equal((await call(3112, "/admin/api/unban", { method: "POST", cookie, body: { kind: "id", key } })).status, 200);
  bans = (await (await call(3112, "/admin/api/bans", { cookie })).json()).bans;
  assert.equal(bans.length, 0);
  console.log("ok  ban and unban work; missing header and bad keys rejected");

  assert.equal((await call(3112, "/admin/api/reports", { cookie })).status, 503);
  console.log("ok  reports say 'no database' when it is not connected");

  let last = 0;
  for (let i = 0; i < 8 && last !== 429; i++) {
    last = (await call(3112, "/admin/api/login", { method: "POST", body: { password: "nope" + i } })).status;
  }
  assert.equal(last, 429);
  assert.equal((await call(3112, "/admin/api/login", { method: "POST", body: { password: PW } })).status, 429);
  console.log("ok  login locks after repeated wrong passwords");

  console.log("\nAll admin tests passed.");
} catch (e) { console.error("FAIL:", e.message); process.exitCode = 1; }
finally { srv.kill(); off.kill(); process.exit(process.exitCode ?? 0); }