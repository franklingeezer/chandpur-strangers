const $ = (id) => document.getElementById(id);

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text; // textContent only: report text is untrusted
  return e;
}

async function api(path, { method = "GET", body } = {}) {
  const res = await fetch("/admin/api" + path, {
    method,
    headers: { "Content-Type": "application/json", "X-Admin-Request": "1" },
    body: body ? JSON.stringify(body) : undefined,
    credentials: "same-origin",
  });
  let data = null;
  try { data = await res.json(); } catch {}
  if (res.status === 401 && path !== "/login") { showLogin(); throw new Error("unauthorized"); }
  if (!res.ok) { const err = new Error((data && data.error) || "http_" + res.status); err.status = res.status; throw err; }
  return data;
}

let reports = [];      // reports loaded so far
let nextBefore = null; // paging cursor
let bans = [];

function showLogin() { $("dash").hidden = true; $("login").hidden = false; $("pw").value = ""; }
function showDash() { $("login").hidden = true; $("dash").hidden = false; refreshAll(); }

$("loginForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("loginMsg").textContent = "";
  try {
    await api("/login", { method: "POST", body: { password: $("pw").value } });
    showDash();
  } catch (err) {
    $("loginMsg").textContent = err.status === 429 ? "Too many attempts. Try again in 15 minutes." : "Wrong password.";
  }
});
$("logoutBtn").addEventListener("click", async () => { try { await api("/logout", { method: "POST" }); } catch {} showLogin(); });

$("tabReports").addEventListener("click", () => tab("reports"));
$("tabBans").addEventListener("click", () => tab("bans"));
function tab(name) {
  $("reportsPane").hidden = name !== "reports";
  $("bansPane").hidden = name !== "bans";
  $("tabReports").classList.toggle("active", name === "reports");
  $("tabBans").classList.toggle("active", name === "bans");
}

async function loadStats() {
  const s = await api("/stats");
  $("stats").textContent = `${s.online} connected · ${s.waiting} waiting · ${s.chats} chats · bans: ${s.bansId} browsers, ${s.bansIp} IPs`;
}

async function loadBans() {
  bans = (await api("/bans")).bans;
  renderBans();
  renderReports();
}

async function loadReports(reset) {
  if (reset) { reports = []; nextBefore = null; }
  $("reportsMsg").textContent = "";
  try {
    const q = nextBefore ? `?before=${nextBefore}` : "";
    const data = await api("/reports" + q);
    reports = reports.concat(data.reports);
    nextBefore = data.nextBefore;
    if (!reports.length) $("reportsMsg").textContent = "No reports.";
  } catch (err) {
    if (err.message === "no_database") $("reportsMsg").textContent = "The database is not connected, so reports are not listed here. Check the server logs.";
    else if (err.message !== "unauthorized") $("reportsMsg").textContent = "Could not load reports.";
  }
  renderReports();
}
$("moreBtn").addEventListener("click", () => loadReports(false));

async function refreshAll() {
  try { await Promise.all([loadStats(), loadBans()]); await loadReports(true); } catch {}
}

const isBanned = (kind, key) => bans.some((b) => b.kind === kind && b.key === key);
const short = (s) => s.slice(0, 8);

function renderReports() {
  const list = $("reportList");
  list.replaceChildren();
  for (const r of reports) {
    const card = el("article", "report");

    const head = el("div", "row");
    head.append(el("strong", "", new Date(r.createdAt).toLocaleString()), el("span", "badge", r.reason));
    card.append(head);

    const ids = el("p", "muted mono");
    ids.append(`Browser ${short(r.reportedId)}`);
    if (isBanned("id", r.reportedId)) ids.append(el("span", "tag", "banned"));
    ids.append(`  ·  IP ${short(r.reportedIp)}`);
    if (isBanned("ip", r.reportedIp)) ids.append(el("span", "tag", "banned"));
    card.append(ids);

    const det = el("details");
    det.append(el("summary", "", `Chat (${r.chat.length} messages)`));
    const chat = el("div", "chat");
    for (const m of r.chat) {
      const bubble = el("div", "m " + (m.from === "reported" ? "reported" : "reporter"));
      bubble.append(el("small", "", m.from), document.createTextNode(m.text));
      chat.append(bubble);
    }
    det.append(chat);
    card.append(det);

    const actions = el("div", "actions");
    const banId = el("button", "btn danger", "Ban browser 24h");
    banId.type = "button"; banId.disabled = isBanned("id", r.reportedId);
    banId.addEventListener("click", () => ban("id", r.reportedId, 24));
    const banIp = el("button", "btn danger", "Ban IP 24h");
    banIp.type = "button"; banIp.disabled = isBanned("ip", r.reportedIp);
    banIp.addEventListener("click", () => {
      if (confirm("Many phones can share one mobile-network IP, so this can block innocent people. Ban this IP for 24 hours?")) ban("ip", r.reportedIp, 24);
    });
    const del = el("button", "btn", "Delete report");
    del.type = "button";
    del.addEventListener("click", () => removeReport(r.id));
    actions.append(banId, banIp, del);
    card.append(actions);

    list.append(card);
  }
  $("moreBtn").hidden = !nextBefore;
}

function renderBans() {
  const list = $("banList");
  list.replaceChildren();
  $("bansMsg").textContent = bans.length ? "" : "No active bans.";
  for (const b of bans) {
    const row = el("div", "ban row");
    const info = el("div");
    info.append(el("strong", "", b.kind === "id" ? "Browser " : "IP "), el("span", "mono", short(b.key)),
      el("div", "muted", "until " + new Date(b.until).toLocaleString()));
    const un = el("button", "btn", "Unban");
    un.type = "button";
    un.addEventListener("click", async () => {
      await api("/unban", { method: "POST", body: { kind: b.kind, key: b.key } });
      await loadBans(); loadStats();
    });
    row.append(info, un);
    list.append(row);
  }
}

async function ban(kind, key, hours) {
  await api("/ban", { method: "POST", body: { kind, key, hours } });
  await loadBans(); loadStats();
}

async function removeReport(id) {
  if (!confirm("Delete this report permanently?")) return;
  await api("/reports/delete", { method: "POST", body: { id } });
  reports = reports.filter((r) => r.id !== id);
  renderReports();
  if (!reports.length) $("reportsMsg").textContent = "No reports.";
}

(async () => {
  try { await api("/session"); showDash(); } catch { showLogin(); }
})();