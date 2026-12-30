import express from "express";
import http from "node:http";
import { Server } from "socket.io";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createStore } from "./db.js";
import { registerAdmin } from "./admin.js";
import { screenMessage } from "./filter.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 3000;
const IP_SALT = process.env.IP_SALT || "dev-only-change-me"; // set a long random value in production
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, "data");
const PROXY_HOPS = Number(process.env.TRUST_PROXY_HOPS ?? 1); // proxies in front of the app (Render/Railway/Fly = 1)

const MAX_LEN = 500;               // max characters per message
const EARLY_MESSAGES = 15;         // links/phone numbers blocked in a user's first N messages of a chat
const ID_REPORTS_FOR_BAN = 3;      // distinct reporters (within BAN_MS) that ban a browser ID
const IP_REPORTS_FOR_BAN = 8;      // much higher for IPs: many phones can share one mobile-network IP
const BAN_MS = 24 * 60 * 60 * 1000;
const REMATCH_COOLDOWN_MS = 60 * 1000;
const REPORT_REASONS = ["harassment", "scam", "sexual", "underage", "other"];

if (process.env.NODE_ENV === "production" && IP_SALT === "dev-only-change-me") {
  console.error("WARNING: set IP_SALT to a long random value in production.");
}
fs.mkdirSync(DATA_DIR, { recursive: true });
const REPORTS_FILE = path.join(DATA_DIR, "reports.jsonl");
const REPORTS_TO_STDOUT = process.env.REPORTS_TO_STDOUT === "1";
const RETENTION_DAYS = Number(process.env.REPORT_RETENTION_DAYS ?? 30); // reported chats are deleted after this many days
const store = createStore({ url: process.env.DATABASE_URL }); // null when DATABASE_URL is not set
let dbReady = false;

const app = express();
// Artwork rarely changes: let browsers keep it for 7 days so returning visitors on mobile data don't download it again.
// (If you replace an image, give the new file a new name.)
app.use("/img", express.static(path.join(__dirname, "public", "img"), { maxAge: "7d" }));
app.use(express.static(path.join(__dirname, "public")));
app.get("/health", (_req, res) => res.json({ ok: true }));

const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 2e4 });

// ---- In-memory state (chats are never written to disk unless reported) ----
const queue = [];            // socket ids waiting for a partner
const rooms = new Map();     // roomId -> { id, a, b, ids, ips, log }
const idBans = new Map();    // idHash -> unix ms until
const ipBans = new Map();    // ipHash -> unix ms until
const idStrikes = new Map(); // idHash -> [{ t, by }]
const ipStrikes = new Map(); // ipHash -> [{ t, by }]

// ---- Helpers ----
const hashOf = (v) => crypto.createHash("sha256").update(IP_SALT + v).digest("hex").slice(0, 16);

function ipFrom(headers, fallback) {
  // A client can fake the left side of x-forwarded-for; the entry added by our own proxy is counted from the right.
  const xf = headers["x-forwarded-for"];
  const parts = xf ? String(xf).split(",").map((p) => p.trim()).filter(Boolean) : [];
  return parts.length ? parts[Math.max(0, parts.length - PROXY_HOPS)] : fallback;
}
const clientIp = (socket) => ipFrom(socket.handshake.headers, socket.handshake.address);

// A random ID the browser keeps in localStorage. Without a valid one we fall back to an IP-based identity.
const CID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function identityOf(socket) {
  const ip = clientIp(socket);
  const cid = socket.handshake.auth?.cid;
  const idHash = typeof cid === "string" && CID_RE.test(cid) ? hashOf("cid:" + cid) : hashOf("noid:" + ip);
  return { ipHash: hashOf("ip:" + ip), idHash };
}

function banUntil(socket) {
  const now = Date.now();
  const until = Math.max(idBans.get(socket.data.idHash) || 0, ipBans.get(socket.data.ipHash) || 0);
  return until > now ? until : 0;
}

// Counts distinct reporters, so one person reporting repeatedly cannot ban anyone alone.
function addStrike(map, key, by, now) {
  const list = (map.get(key) || []).filter((s) => now - s.t < BAN_MS);
  list.push({ t: now, by });
  map.set(key, list);
  return new Set(list.map((s) => s.by)).size;
}

// Saves a report to the database; falls back to the local file (and the host logs) if the database is unavailable.
async function persistReport(entry) {
  if (REPORTS_TO_STDOUT) console.log("REPORT " + JSON.stringify(entry));
  if (dbReady) {
    try { await store.saveReport(entry); return true; }
    catch (e) { console.error("database report save failed:", e.message); }
  }
  if (store && !REPORTS_TO_STDOUT) console.log("REPORT " + JSON.stringify(entry)); // database expected but down: don't lose it
  return new Promise((resolve) =>
    fs.appendFile(REPORTS_FILE, JSON.stringify(entry) + "\n", (err) => {
      if (err) console.error("report file write failed:", err.message);
      resolve(!err);
    })
  );
}

function setBan(kind, key, untilMs) {
  (kind === "id" ? idBans : ipBans).set(key, untilMs);
  if (dbReady) store.saveBan(kind, key, untilMs).catch((e) => console.error("database ban save failed:", e.message));
}

function clearBan(kind, key) {
  (kind === "id" ? idBans : ipBans).delete(key);
  (kind === "id" ? idStrikes : ipStrikes).delete(key);
  if (dbReady) store.deleteBan(kind, key).catch((e) => console.error("database unban failed:", e.message));
}

function takeToken(socket) {
  const d = socket.data;
  const now = Date.now();
  d.tokens = Math.min(5, d.tokens + (now - d.tokensAt) / 1000); // 1 msg/sec, burst of 5
  d.tokensAt = now;
  if (d.tokens < 1) return false;
  d.tokens -= 1;
  return true;
}

const removeFromQueue = (id) => {
  const i = queue.indexOf(id);
  if (i !== -1) queue.splice(i, 1);
};

const recentlyPaired = (a, b) =>
  a.data.lastPartner === b.id && Date.now() < a.data.lastPartnerUntil;

// ---- Matching ----
function pair(a, b) {
  const id = crypto.randomUUID();
  rooms.set(id, {
    id, a: a.id, b: b.id,
    ids: { [a.id]: a.data.idHash, [b.id]: b.data.idHash },
    ips: { [a.id]: a.data.ipHash, [b.id]: b.data.ipHash },
    log: [],
  });
  for (const s of [a, b]) {
    s.data.room = id;
    s.data.sent = 0;
    s.data.trail = [];
    s.join(id);
  }
  io.to(id).emit("matched");
}

function tryMatch() {
  for (let i = 0; i < queue.length; i++) {
    const a = io.sockets.sockets.get(queue[i]);
    if (!a) { queue.splice(i, 1); i--; continue; }
    for (let j = i + 1; j < queue.length; j++) {
      const b = io.sockets.sockets.get(queue[j]);
      if (!b) { queue.splice(j, 1); j--; continue; }
      if (recentlyPaired(a, b) || recentlyPaired(b, a)) continue;
      queue.splice(j, 1);
      queue.splice(i, 1);
      pair(a, b);
      return tryMatch();
    }
  }
}

function enqueue(socket) {
  if (!queue.includes(socket.id)) queue.push(socket.id);
  socket.emit("searching");
  tryMatch();
}

function endChat(socket) {
  const id = socket.data.room;
  if (!id) return;
  socket.data.room = null;
  socket.leave(id);
  const room = rooms.get(id);
  if (!room) return;
  rooms.delete(id);

  const otherId = room.a === socket.id ? room.b : room.a;
  const other = io.sockets.sockets.get(otherId);
  const until = Date.now() + REMATCH_COOLDOWN_MS;
  const snap = (partner) => ({
    at: Date.now(), partnerId: room.ids[partner], partnerIp: room.ips[partner],
    log: room.log.slice(-50), reported: false,
  });

  // Keep a short snapshot so a report can still be filed right after the chat ends.
  socket.data.lastRoom = snap(otherId);
  socket.data.lastPartner = otherId;
  socket.data.lastPartnerUntil = until;

  if (other) {
    other.data.room = null;
    other.leave(id);
    other.data.lastRoom = snap(socket.id);
    other.data.lastPartner = socket.id;
    other.data.lastPartnerUntil = until;
    other.emit("partner_left");
  }
}

// ---- Admin page (only active when ADMIN_PASSWORD is set) ----
const activeBans = () => {
  const now = Date.now();
  const out = [];
  for (const [kind, map] of [["id", idBans], ["ip", ipBans]]) {
    for (const [key, until] of map) if (until > now) out.push({ kind, key, until });
  }
  return out.sort((a, b) => b.until - a.until);
};
registerAdmin(app, {
  salt: IP_SALT,
  ipOfReq: (req) => ipFrom(req.headers, req.socket.remoteAddress),
  getStore: () => (dbReady ? store : null),
  stats: () => {
    const bans = activeBans();
    return {
      online: io.engine.clientsCount, waiting: queue.length, chats: rooms.size,
      bansId: bans.filter((b) => b.kind === "id").length, bansIp: bans.filter((b) => b.kind === "ip").length,
    };
  },
  listBans: activeBans,
  setBan,
  clearBan,
});

// ---- Socket events ----
io.on("connection", (socket) => {
  socket.data = {
    ...identityOf(socket),
    room: null, sent: 0, trail: [],
    tokens: 5, tokensAt: Date.now(),
    lastJoin: 0, lastPartner: null, lastPartnerUntil: 0,
    lastRoom: null, reportedRoomId: null,
  };
  socket.emit("online", io.engine.clientsCount);

  socket.on("join", (opts) => {
    const now = Date.now();
    if (now - socket.data.lastJoin < 700) return;
    socket.data.lastJoin = now;

    if (!opts || opts.adult !== true) return socket.emit("notice", "adult_required");

    const until = banUntil(socket);
    if (until) return socket.emit("banned", until);

    removeFromQueue(socket.id);
    endChat(socket);
    enqueue(socket);
  });

  socket.on("leave", () => {
    removeFromQueue(socket.id);
    endChat(socket);
    socket.emit("left");
  });

  socket.on("message", (text, ack) => {
    const done = (ok) => { if (typeof ack === "function") ack({ ok }); };
    if (typeof text !== "string") return done(false);
    text = text.trim();
    if (!text || text.length > MAX_LEN) return done(false);
    const room = rooms.get(socket.data.room);
    if (!room) return done(false);
    if (!takeToken(socket)) { socket.emit("notice", "too_fast"); return done(false); }
    if (socket.data.sent < EARLY_MESSAGES) {
      const reason = screenMessage(text, socket.data.trail);
      if (reason) {
        console.log("filter blocked a message:", reason); // the reason only, never the text
        socket.emit("notice", "blocked");
        return done(false);
      }
    }

    socket.data.sent++;
    room.log.push({ h: socket.data.idHash, text, t: Date.now() });
    if (room.log.length > 100) room.log.shift();
    socket.to(room.id).emit("message", text);
    done(true);
  });

  socket.on("typing", (v) => {
    const room = rooms.get(socket.data.room);
    if (room) socket.to(room.id).emit("typing", !!v);
  });

  socket.on("report", (reason) => {
    if (!REPORT_REASONS.includes(reason)) return;

    let ctx = null;
    const room = rooms.get(socket.data.room);
    if (room) {
      if (socket.data.reportedRoomId === room.id) return;
      socket.data.reportedRoomId = room.id;
      const otherId = room.a === socket.id ? room.b : room.a;
      ctx = { partnerId: room.ids[otherId], partnerIp: room.ips[otherId], log: room.log.slice(-50) };
    } else if (socket.data.lastRoom && !socket.data.lastRoom.reported &&
               Date.now() - socket.data.lastRoom.at < 5 * 60 * 1000) {
      ctx = socket.data.lastRoom;
      ctx.reported = true;
    }
    if (!ctx) return;

    // Only reported chats are ever stored.
    const entry = {
      time: new Date().toISOString(),
      reason,
      reportedId: ctx.partnerId,
      reportedIp: ctx.partnerIp,
      chat: ctx.log.map((e) => ({ from: e.h === ctx.partnerId ? "reported" : "reporter", text: e.text, t: e.t })),
    };
    persistReport(entry).then((ok) => {
      if (ok) socket.emit("report_ok");
      else socket.emit("notice", "report_failed");
    });

    // Bans: a browser ID is banned after a few distinct reporters; an IP needs far more (shared mobile IPs).
    if (ctx.partnerId !== socket.data.idHash) {
      const now = Date.now();
      const by = socket.data.idHash;
      if (addStrike(idStrikes, ctx.partnerId, by, now) >= ID_REPORTS_FOR_BAN) setBan("id", ctx.partnerId, now + BAN_MS);
      if (addStrike(ipStrikes, ctx.partnerIp, by, now) >= IP_REPORTS_FOR_BAN) setBan("ip", ctx.partnerIp, now + BAN_MS);
    }
  });

  socket.on("disconnect", () => {
    removeFromQueue(socket.id);
    endChat(socket);
    io.emit("online", io.engine.clientsCount);
  });
});

setInterval(() => io.emit("online", io.engine.clientsCount), 5000);

// Drop expired bans and old strikes so memory doesn't grow forever.
setInterval(() => {
  const now = Date.now();
  for (const m of [idBans, ipBans]) for (const [k, until] of m) if (until <= now) m.delete(k);
  for (const m of [idStrikes, ipStrikes]) {
    for (const [k, list] of m) {
      const fresh = list.filter((s) => now - s.t < BAN_MS);
      if (fresh.length) m.set(k, fresh); else m.delete(k);
    }
  }
}, 10 * 60 * 1000).unref();

async function initStore() {
  if (!store) { console.log("No DATABASE_URL: reports go to a local file and bans are kept in memory only."); return; }
  try {
    await store.init();
    for (const b of await store.loadBans()) (b.kind === "id" ? idBans : ipBans).set(b.key, b.until);
    const removed = await store.cleanup(RETENTION_DAYS);
    dbReady = true;
    console.log(`Database ready. Reports are kept ${RETENTION_DAYS} days (removed ${removed.reports} old).`);
    setInterval(() => store.cleanup(RETENTION_DAYS).catch((e) => console.error("cleanup failed:", e.message)),
      6 * 60 * 60 * 1000).unref();
  } catch (e) {
    console.error("DATABASE UNAVAILABLE, using the local file instead:", e.message);
  }
}

server.listen(PORT, () => {
  console.log(`Chandpur Strangers running on http://localhost:${PORT}`);
  initStore();
});