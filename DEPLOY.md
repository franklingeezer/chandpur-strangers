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
| `REPORTS_TO_STDOUT` | `1` | also writes reports to the host logs |
| `DATA_DIR` | e.g. `/var/data` | only if you attach a persistent disk |

## Important limits
- **Reports can be lost.** Without a persistent disk, `data/reports.jsonl` is wiped on every deploy and restart. Either attach a disk and set `DATA_DIR`, or read reports from the logs (`REPORT {...}` lines) and copy them somewhere safe. Phase 3 moves reports into a database.
- **Free plans sleep** when idle, so the first visitor waits and online counts reset. Fine for testing, not for a real launch.
- **Bans reset** whenever the app restarts (they live in memory). Phase 3/4 fixes this.
- Run **one instance only** until Phase 4 (Redis), because the queue is in memory.

## Post-deploy checklist
- [ ] Site loads over `https://` and `/health` returns `{"ok":true}`
- [ ] Two phones on **mobile data** (not the same Wi-Fi) can match and chat
- [ ] Phone numbers and links are blocked early in a chat
- [ ] Report a test chat, then find it in the logs or `reports.jsonl`
- [ ] Ban test: three reports against one device blocks it, and a different device is still fine (proves the IP header is read correctly)
- [ ] `CONTACT` email is set in `public/legal.html`
