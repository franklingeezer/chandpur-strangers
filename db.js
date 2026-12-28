import pg from "pg";

// Tables for reports and bans. Row Level Security is switched on with no policies,
// so Supabase's public API can never read them; only this server (the database owner) can.
const SCHEMA = [
  `create table if not exists reports (
     id bigserial primary key,
     created_at timestamptz not null default now(),
     reason text not null,
     reported_id text not null,
     reported_ip text not null,
     chat jsonb not null
   )`,
  `create index if not exists reports_created_idx on reports (created_at)`,
  `create table if not exists bans (
     kind text not null,
     key text not null,
     until timestamptz not null,
     primary key (kind, key)
   )`,
];
const RLS = [
  "alter table reports enable row level security",
  "alter table bans enable row level security",
];

const DAY_MS = 24 * 60 * 60 * 1000;

// Returns null when there is no database configured (the server then uses a local file).
// `pool` can be passed in for tests.
export function createStore({ url, pool } = {}) {
  if (!pool) {
    if (!url) return null;
    let conn = url;
    try { const u = new URL(url); u.searchParams.delete("sslmode"); conn = u.toString(); } catch {}
    // Supabase requires TLS; its pooler certificate chain is not in Node's default store.
    pool = new pg.Pool({ connectionString: conn, ssl: { rejectUnauthorized: false }, max: 5 });
  }
  pool.on?.("error", (e) => console.error("database pool error:", e.message));

  return {
    async init() {
      for (const sql of SCHEMA) await pool.query(sql);
      for (const sql of RLS) {
        try { await pool.query(sql); }
        catch (e) { console.error("WARNING: could not enable Row Level Security:", e.message); }
      }
    },

    async saveReport(entry) {
      await pool.query(
        "insert into reports (reason, reported_id, reported_ip, chat) values ($1, $2, $3, $4)",
        [entry.reason, entry.reportedId, entry.reportedIp, JSON.stringify(entry.chat)]
      );
    },

    async listReports({ limit = 20, beforeId } = {}) {
      const params = [];
      let where = "";
      if (beforeId) { params.push(beforeId); where = "where id < $1"; }
      params.push(limit);
      const { rows } = await pool.query(
        `select id, created_at, reason, reported_id, reported_ip, chat from reports ${where} order by id desc limit $${params.length}`,
        params
      );
      return rows.map((r) => ({
        id: Number(r.id),
        createdAt: new Date(r.created_at).toISOString(),
        reason: r.reason,
        reportedId: r.reported_id,
        reportedIp: r.reported_ip,
        chat: typeof r.chat === "string" ? JSON.parse(r.chat) : r.chat,
      }));
    },

    async deleteReport(id) {
      const r = await pool.query("delete from reports where id = $1", [id]);
      return r.rowCount ?? 0;
    },

    async deleteBan(kind, key) {
      await pool.query("delete from bans where kind = $1 and key = $2", [kind, key]);
    },

    async saveBan(kind, key, untilMs) {
      await pool.query(
        `insert into bans (kind, key, until) values ($1, $2, $3)
         on conflict (kind, key) do update set until = excluded.until`,
        [kind, key, new Date(untilMs)]
      );
    },

    async loadBans(now = Date.now()) {
      const { rows } = await pool.query("select kind, key, until from bans where until > $1", [new Date(now)]);
      return rows.map((r) => ({ kind: r.kind, key: r.key, until: new Date(r.until).getTime() }));
    },

    // Deletes reports older than the retention period and expired bans.
    async cleanup(retentionDays, now = Date.now()) {
      const cutoff = new Date(now - retentionDays * DAY_MS);
      const r = await pool.query("delete from reports where created_at < $1", [cutoff]);
      const b = await pool.query("delete from bans where until < $1", [new Date(now)]);
      return { reports: r.rowCount ?? 0, bans: b.rowCount ?? 0 };
    },

    async close() { await pool.end?.(); },
  };
}