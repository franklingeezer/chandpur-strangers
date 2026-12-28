# Deploying Chandpur Strangers (Render)

Render is used as the example because it supports WebSockets and deploys straight from GitHub. Railway and Fly.io work too; the app only needs Node 18+, one web process and the env vars below.

## Steps
1. Put the project on GitHub (without `node_modules` and `data`; `.gitignore` already skips them):
   ```bash
   git init && git add . && git commit -m "Chandpur Strangers v0.1"
   git branch -M main
   git remote add origin https://github.com/<you>/chandpur-strangers.git
   git push -u origin main
   ```
2. On render.com: **New → Blueprint**, pick the repo. Render reads `render.yaml` and creates the service.
3. After the first deploy, open the `https://...onrender.com` address and test (see checklist).
4. Add a custom domain later under **Settings → Custom Domains**.

## Environment variables
| Name | Value | Why |
|---|---|---|
| `NODE_ENV` | `production` | enables the salt warning |
| `IP_SALT` | long random string (Render generates one) | keeps IP hashes unguessable. Never share it or change it casually (changing it clears all ban history) |
| `TRUST_PROXY_HOPS` | `1` | number of proxies in front of the app |
| `DATABASE_URL` | Supabase connection string | where reports and bans are stored. Keep it secret |
| `ADMIN_PASSWORD` | a new password, 12+ characters, letters and numbers | turns on the admin page at `/admin`. Leave it unset to keep the page off. Different from the database password |
| `REPORT_RETENTION_DAYS` | `30` | reported chats are deleted after this many days (the privacy page says 30) |
| `REPORTS_TO_STDOUT` | `0` | `1` also prints reports to the host logs (they keep chat text, so leave it off) |
| `DATA_DIR` | e.g. `/var/data` | only if you attach a persistent disk |

## Important limits
- **Reports and bans need the database.** With `DATABASE_URL` set they live in Supabase and survive restarts and deploys. Without it, reports go to a local file that Render wipes on every deploy, and bans live in memory only.
- **Free plans sleep** when idle, so the first visitor waits and online counts reset. Fine for testing, not for a real launch.
- If the database is unreachable the server keeps running, saves reports to the local file, and also prints them to the logs so nothing is lost. Look for `DATABASE UNAVAILABLE` in the logs.
- Run **one instance only** until Phase 4 (Redis), because the queue is in memory.

## Post-deploy checklist
- [ ] Site loads over `https://` and `/health` returns `{"ok":true}`
- [ ] Two phones on **mobile data** (not the same Wi-Fi) can match and chat
- [ ] Phone numbers and links are blocked early in a chat
- [ ] Report a test chat, then find it in the logs or `reports.jsonl`
- [ ] Ban test: three reports against one device blocks it, and a different device is still fine (proves the IP header is read correctly)
- [ ] `CONTACT` email is set in `public/legal.html`

## Database (Supabase)
1. Create a **new** Supabase project just for this app (not your LifeOS one). Region: Americas if Render is in Oregon.
2. Project **Connect** button, then the **Transaction pooler** connection string. Put your database password in it.
3. Render dashboard, your service, **Environment**, add `DATABASE_URL` with that string. Save and let it redeploy.
4. In the Render **Logs**, look for `Database ready. Reports are kept 30 days`. The server creates the tables and turns on Row Level Security by itself.
5. File a test report, then in Supabase open **Table Editor**, `reports`. The row should be there.

## Admin page
1. In Render, **Environment**, add `ADMIN_PASSWORD` (12+ characters, letters and numbers, not used anywhere else). Save and let it redeploy.
2. Open `https://your-site.onrender.com/admin` and log in. The login lasts 8 hours; five wrong passwords lock that IP out for 15 minutes.
3. **Reports** shows each reported chat with the reason. You can ban the browser ID or the IP for 24 hours, or delete the report. Banning an IP can block innocent people on a shared mobile network, so it asks you to confirm.
4. **Active bans** lists current bans and lets you lift them.
5. Changing `ADMIN_PASSWORD` logs everyone out.
Only you should know this address and password. Never share a screenshot of the reports page, because it shows real chat text.