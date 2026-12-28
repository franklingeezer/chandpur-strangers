import crypto from "node:crypto";
import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SESSION_MS = 8 * 60 * 60 * 1000;     // a login lasts 8 hours
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const MAX_LOGIN_FAILS = 5;                 // per IP per window
const COOKIE = "cs_admin";
const KEY_RE = /^[0-9a-f]{16}$/;

const sha = (s) => crypto.createHash("sha256").update(s).digest();

// Admin page + API. Disabled unless ADMIN_PASSWORD (12+ characters) is set.
export function registerAdmin(app, ctx) {
  const password = process.env.ADMIN_PASSWORD;
  if (!password) { console.log("Admin page disabled (set ADMIN_PASSWORD to enable it)."); return; }
  if (password.length < 12) { console.error("ADMIN_PASSWORD must be at least 12 characters. Admin page disabled."); return; }

  const secure = process.env.NODE_ENV === "production";
  const secret = sha("admin-session:" + ctx.salt + password); // changing the password logs everyone out
  const attempts = new Map(); // ip -> { count, first }

  const mac = (payload) => crypto.createHmac("sha256", secret).update(payload).digest("base64url");
  const makeToken = (exp) => `${exp}.${mac(String(exp))}`;
  function validToken(token) {
    if (typeof token !== "string") return false;
    const [p, sig] = token.split(".");
    const exp = Number(p);
    if (!p || !sig || !Number.isFinite(exp) || exp < Date.now()) return false;
    const a = Buffer.from(sig), b = Buffer.from(mac(p));
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }
  function cookiesOf(req) {
    const out = {};
    for (const part of (req.headers.cookie || "").split(";")) {
      const i = part.indexOf("=");
      if (i > 0) { try { out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); } catch {} }
    }
    return out;
  }

  // ---- security headers for everything under /admin ----
  app.use("/admin", (_req, res, next) => {
    res.set({
      "Cache-Control": "no-store",
      "X-Frame-Options": "DENY",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
      "X-Robots-Tag": "noindex, nofollow",
      "Content-Security-Policy":
        "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
    });
    next();
  });

  // ---- static admin files (the page itself holds no data) ----
  const file = (name) => (_req, res) => res.sendFile(path.join(__dirname, "admin", name));
  app.get("/admin", file("index.html"));
  app.get("/admin/app.js", file("app.js"));
  app.get("/admin/app.css", file("app.css"));

  // ---- API ----
  const api = express.Router();
  api.use(express.json({ limit: "2kb" }));

  api.post("/login", (req, res) => {
    const ip = ctx.ipOfReq(req);
    const now = Date.now();
    if (attempts.size > 1000) for (const [k, v] of attempts) if (now - v.first > LOGIN_WINDOW_MS) attempts.delete(k);
    const rec = attempts.get(ip);
    if (rec && now - rec.first < LOGIN_WINDOW_MS && rec.count >= MAX_LOGIN_FAILS) {
      return res.status(429).json({ error: "too_many_attempts" });
    }
    const given = typeof req.body?.password === "string" ? req.body.password : "";
    if (!crypto.timingSafeEqual(sha(given), sha(password))) {
      const fresh = !rec || now - rec.first >= LOGIN_WINDOW_MS;
      attempts.set(ip, fresh ? { count: 1, first: now } : { count: rec.count + 1, first: rec.first });
      return res.status(401).json({ error: "wrong_password" });
    }
    attempts.delete(ip);
    res.cookie(COOKIE, makeToken(now + SESSION_MS), {
      httpOnly: true, sameSite: "strict", secure, path: "/admin", maxAge: SESSION_MS,
    });
    res.json({ ok: true });
  });

  api.post("/logout", (_req, res) => { res.clearCookie(COOKIE, { path: "/admin" }); res.json({ ok: true }); });

  // everything below needs a valid session; changes also need our custom header (extra CSRF defence)
  api.use((req, res, next) => {
    if (!validToken(cookiesOf(req)[COOKIE])) return res.status(401).json({ error: "unauthorized" });
    if (req.method !== "GET" && req.get("x-admin-request") !== "1") return res.status(403).json({ error: "bad_request" });
    next();
  });

  const guard = (fn) => async (req, res) => {
    try { await fn(req, res); }
    catch (e) { console.error("admin error:", e.message); res.status(500).json({ error: "server_error" }); }
  };

  api.get("/session", (_req, res) => res.json({ ok: true }));
  api.get("/stats", (_req, res) => res.json(ctx.stats()));
  api.get("/bans", (_req, res) => res.json({ bans: ctx.listBans() }));

  api.post("/ban", (req, res) => {
    const { kind, key, hours } = req.body || {};
    const h = Number(hours);
    if (!["id", "ip"].includes(kind) || typeof key !== "string" || !KEY_RE.test(key) || !(h >= 1 && h <= 720)) {
      return res.status(400).json({ error: "invalid" });
    }
    ctx.setBan(kind, key, Date.now() + h * 3600000);
    res.json({ ok: true });
  });

  api.post("/unban", (req, res) => {
    const { kind, key } = req.body || {};
    if (!["id", "ip"].includes(kind) || typeof key !== "string" || !KEY_RE.test(key)) {
      return res.status(400).json({ error: "invalid" });
    }
    ctx.clearBan(kind, key);
    res.json({ ok: true });
  });

  api.get("/reports", guard(async (req, res) => {
    const store = ctx.getStore();
    if (!store) return res.status(503).json({ error: "no_database" });
    const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 20));
    const before = parseInt(req.query.before, 10) || undefined;
    const reports = await store.listReports({ limit, beforeId: before });
    res.json({ reports, nextBefore: reports.length === limit ? reports[reports.length - 1].id : null });
  }));

  api.post("/reports/delete", guard(async (req, res) => {
    const store = ctx.getStore();
    if (!store) return res.status(503).json({ error: "no_database" });
    const id = Number(req.body?.id);
    if (!Number.isInteger(id) || id < 1) return res.status(400).json({ error: "invalid" });
    await store.deleteReport(id);
    res.json({ ok: true });
  }));

  api.use((err, _req, res, _next) => res.status(err.status === 413 ? 413 : 400).json({ error: "bad_request" }));
  app.use("/admin/api", api);

  console.log("Admin page enabled at /admin");
}