# RAN Online Paladin — EP website

Minimal Express BFF + GM-gated console for **Render** free tier.

## Deploy

1. Create a Render Web Service from this folder (`ep-website/`).
2. Build: `npm install` — Start: `npm start`
3. Set env:
   - `LAUNCHER_API_BASE` — Paladin launcher API (`http://13.140.71.91:3080`) for `/api/launcher/*` and `/api/gm/login`
   - `GM_SESSION_SECRET` — HMAC secret for browser GM sessions
   - optional `GAME_API_BASE` / `RAN_KEY_ID` / `RAN_KEY_SECRET` — HMAC game-api for EP packages/orders
   - optional `PUBLIC_SITE_NAME`
4. Browser UI requires GM accounts (`UserType >= 20`). Launcher player register/verify stay open on `/api/launcher/*`.
5. Launcher API hosts are `www.ranpaladin.site` (HTTPS), falling back to `ran-paladin-ep.onrender.com`; `kSite` is `https://www.ranpaladin.site`. Registration is **not** game `:5101` and must not use Catalyst.

## Local

```bash
cd ep-website && npm install && npm start
```

Open http://localhost:3000
