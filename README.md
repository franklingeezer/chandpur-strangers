# Chandpur Strangers

Anonymous, text-only random chat for Chandpur district (Sadar, Faridganj, Haimchar, Hajiganj, Kachua, Matlab Dakshin, Matlab Uttar, Shahrasti). One shared pool, no signup, Bangla/English UI.

## Run
```bash
npm install
npm start          # http://localhost:3000
npm test           # smoke test: matching, 18+ gate, filters, reports
```
Set `IP_SALT` to a long random string in production (`IP_SALT=... npm start`).

## How it works
- `server.js`: Socket.IO matching queue, private rooms, rate limiting, link/phone filtering, reports, temporary bans.
- `public/index.html`: the whole mobile-first UI (landing, chat, report dialog, language toggle).
- Chats live only in memory. Only reported chats (last 50 messages) are appended to `data/reports.jsonl`.
- Each browser keeps a random anonymous ID (localStorage). Bans use a salted hash of that ID (3 distinct reporters in 24h) and, much more strictly, of the IP (8 distinct reporters), because many phones can share one mobile-network IP. Raw IPs and IDs are never stored.
- To test two users on one computer, use a normal window and an incognito window: tabs of the same browser share one ID.

## Message filter
`filter.js` screens the first 15 messages of each chat for links, phone numbers (7+ digits, in English or Bangla digits, spaced out, spelled in words, or split over several messages), app names and IDs (WhatsApp, imo, Facebook, ...), addresses, and money requests, in English, Bangla and Banglish. Edit the word lists at the top of the file to tune it, then run `npm test`: `test/filter.test.mjs` has a list of messages that must be blocked and a list of normal ones that must pass, so add real examples there. Blocked messages log only the reason, never the text.

## Database
Set `DATABASE_URL` (Supabase Postgres) and reports and bans are stored there: bans survive restarts and reports are deleted after `REPORT_RETENTION_DAYS` (default 30). Without it the app still runs, using a local `data/reports.jsonl` and in-memory bans. See `DEPLOY.md`.

## Admin page
Set `ADMIN_PASSWORD` (12+ characters) and open `/admin` to read reports, ban or unban browsers and IPs, and delete reports. It needs `DATABASE_URL` to list reports. Without `ADMIN_PASSWORD` the page does not exist. The page is served with a strict Content-Security-Policy, the login cookie is HttpOnly and SameSite=Strict, and login attempts are rate limited.

## Deploy
See `DEPLOY.md` (Render blueprint included in `render.yaml`).

## Before launch
- Edit `CONTACT` at the bottom of `public/legal.html` with your real email.
- Decide how long you keep reported chats in `data/reports.jsonl` and delete old ones (nothing deletes them automatically).
- Have someone you trust read the privacy and terms pages. They describe what the code does today, but they are not legal advice.

## Known limits of this first version
- Single server process: the queue and rooms are in memory. To run several instances, move the queue and rooms to Redis and use the Socket.IO Redis adapter.
- Bans reset when the server restarts.
- Location is not verified. "Chandpur" describes who the site is for, not a guarantee.
- Run behind HTTPS (Render, Railway, Fly.io). It forwards `x-forwarded-for`, so make sure your host sets it.
- Before a public launch: a human moderator reading `data/reports.jsonl`, a contact for abuse reports, and a privacy/terms page.