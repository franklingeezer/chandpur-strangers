import express from "express";
import http from "node:http";
import { Server } from "socket.io";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 3000;
const IP_SALT = process.env.IP_SALT || "dev-only-change-me"; // set a long random value in production
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, "data");

const MAX_LEN = 500;               // max characters per message
const EARLY_MESSAGES = 15;         // links/phone numbers blocked in a user's first N messages of a chat
const REPORTS_FOR_BAN = 3;         // reports within BAN_MS that trigger a ban
const BAN_MS = 24 * 60 * 60 * 1000;
const REMATCH_COOLDOWN_MS = 60 * 1000;
const REPORT_REASONS = ["harassment", "scam", "sexual", "underage", "other"];

if (process.env.NODE_ENV === "production" && IP_SALT === "dev-only-change-me") {
  console.error("WARNING: set IP_SALT to a long random value in production.");
}
fs.mkdirSync(DATA_DIR, { recursive: true });
const REPORTS_FILE = path.join(DATA_DIR, "reports.jsonl");
const REPORTS_TO_STDOUT = process.env.REPORTS_TO_STDOUT === "1";

const app = express();
app.use(express.static(path.join(__dirname, "public")));
app.get("/health", (_req, res) => res.json({ ok: true }));

const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 2e4 });

// ---- In-memory state (chats are never written to disk unless reported) ----
const queue = [];           // socket ids waiting for a partner
const rooms = new Map();    // roomId -> { id, a, b, hashes, log }
const bans = new Map();     // ipHash -> unix ms until
const strikes = new Map();  // ipHash -> [report timestamps]

// ---- Helpers ----
const toAscii = (s) => s.replace(/[০-৯]/g, (d) => String("০১২৩৪৫৬৭৮৯".indexOf(d)));

const URL_RE = /(https?:\/\/|www\.|\b[a-z0-9-]+\.(com|net|org|xyz|me|io|bd|link|info|co)\b|t\.me|wa\.me|facebook|instagram|telegram|whatsapp|\bimo\b)/i;
const MONEY_RE = /\b(bkash|nagad|rocket|crypto|usdt|invest(ment)?)\b|বিকাশ|নগদ/i;

function isRisky(text) {
  if (URL_RE.test(text) || MONEY_RE.test(text)) return true;
  const digits = toAscii(text).replace(/[\s\-().+]/g, "");
  return /\d{9,}/.test(digits); // phone-number-like runs
}

const PROXY_HOPS = Number(process.env.TRUST_PROXY_HOPS ?? 1); // proxies in front of the app (Render/Railway/Fly = 1)

function ipHashOf(socket) {
  // A client can fake the left side of x-forwarded-for; the entry added by our own proxy is counted from the right.
  const xf = socket.handshake.headers["x-forwarded-for"];
  const parts = xf ? String(xf).split(",").map((p) => p.trim()).filter(Boolean) : [];
  const ip = parts.length ? parts[Math.max(0, parts.length - PROXY_HOPS)] : socket.handshake.address;
  return crypto.createHash("sha256").update(IP_SALT + ip).digest("hex").slice(0, 16);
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
    hashes: { [a.id]: a.data.ipHash, [b.id]: b.data.ipHash },
    log: [],
  });
  for (const s of [a, b]) {
    s.data.room = id;
    s.data.sent = 0;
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

  // Keep a short snapshot so a report can still be filed right after the chat ends.
  socket.data.lastRoom = { at: Date.now(), partnerHash: room.hashes[otherId], log: room.log.slice(-50), reported: false };
  socket.data.lastPartner = otherId;
  socket.data.lastPartnerUntil = until;

  if (other) {
    other.data.room = null;
    other.leave(id);
    other.data.lastRoom = { at: Date.now(), partnerHash: room.hashes[socket.id], log: room.log.slice(-50), reported: false };
    other.data.lastPartner = socket.id;
    other.data.lastPartnerUntil = until;
    other.emit("partner_left");
  }
}

// ---- Socket events ----
io.on("connection", (socket) => {
  socket.data = {
    ipHash: ipHashOf(socket),
    room: null, sent: 0,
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

    const until = bans.get(socket.data.ipHash);
    if (until && until > now) return socket.emit("banned", until);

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
    if (socket.data.sent < EARLY_MESSAGES && isRisky(text)) { socket.emit("notice", "blocked"); return done(false); }

    socket.data.sent++;
    room.log.push({ h: socket.data.ipHash, text, t: Date.now() });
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
      ctx = { partnerHash: room.hashes[otherId], log: room.log.slice(-50) };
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
      reportedHash: ctx.partnerHash,
      chat: ctx.log.map((e) => ({ from: e.h === ctx.partnerHash ? "reported" : "reporter", text: e.text, t: e.t })),
    };
    if (REPORTS_TO_STDOUT) console.log("REPORT " + JSON.stringify(entry));
    fs.appendFile(REPORTS_FILE, JSON.stringify(entry) + "\n", (err) => {
      if (err) { console.error("report write failed:", err.message); return socket.emit("notice", "report_failed"); }
      socket.emit("report_ok");
    });

    const now = Date.now();
    const list = (strikes.get(ctx.partnerHash) || []).filter((t) => now - t < BAN_MS);
    list.push(now);
    strikes.set(ctx.partnerHash, list);
    if (list.length >= REPORTS_FOR_BAN) bans.set(ctx.partnerHash, now + BAN_MS);
  });

  socket.on("disconnect", () => {
    removeFromQueue(socket.id);
    endChat(socket);
    io.emit("online", io.engine.clientsCount);
  });
});

setInterval(() => io.emit("online", io.engine.clientsCount), 5000);

server.listen(PORT, () => console.log(`Chandpur Strangers running on http://localhost:${PORT}`));
