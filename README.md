# RAN Online Paladin — EP website

Minimal Express BFF + static landing for **Render** free tier.

## Deploy

1. Create a Render Web Service from this folder (`ep-website/`).
2. Build: `npm install` — Start: `npm start`
3. Set env:
   - `GAME_API_BASE` — Paladin game-api HTTPS base (no trailing slash)
   - `RAN_KEY_ID` / `RAN_KEY_SECRET` — HMAC key for that API
   - optional `PUBLIC_SITE_NAME`
4. Point launcher `kApiHost` / `kSite` at the Render URL (already set to `ran-paladin-ep.onrender.com` placeholder).

## Local

```bash
cd ep-website && npm install && npm start
```

Open http://localhost:3000
