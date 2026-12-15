/**
 * RAN Online Paladin — minimal EP site BFF for Render.
 *
 * Env:
 *   PORT                 — Render sets this
 *   GAME_API_BASE        — e.g. https://YOUR_PALADIN_API_HOST (HMAC game-api)
 *   RAN_KEY_ID / RAN_KEY_SECRET — HMAC credentials for game-api
 *   PUBLIC_SITE_NAME     — display name (default RAN Online Paladin)
 *
 * Until GAME_API_BASE is set, /api/* returns 503 and the HTML page still serves.
 */
const express = require("express");
const crypto = require("crypto");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 3000;
const SITE = process.env.PUBLIC_SITE_NAME || "RAN Online Paladin";
const API_BASE = (process.env.GAME_API_BASE || "").replace(/\/$/, "");
const KEY_ID = process.env.RAN_KEY_ID || "";
const KEY_SECRET = process.env.RAN_KEY_SECRET || "";

app.use(express.json({ limit: "64kb" }));
app.use(express.static(path.join(__dirname, "public")));

function sign(method, pathWithQuery, bodyRaw, ts, nonce) {
  const payload = [method.toUpperCase(), pathWithQuery, String(ts), nonce, bodyRaw || ""].join("\n");
  return crypto.createHmac("sha256", KEY_SECRET).update(payload).digest("hex");
}

async function gameApi(method, apiPath, bodyObj) {
  if (!API_BASE || !KEY_ID || !KEY_SECRET) {
    const err = new Error("GAME_API_BASE / RAN_KEY_ID / RAN_KEY_SECRET not configured");
    err.status = 503;
    throw err;
  }
  const bodyRaw = bodyObj ? JSON.stringify(bodyObj) : "";
  const ts = Math.floor(Date.now() / 1000);
  const nonce = crypto.randomBytes(12).toString("hex");
  const sig = sign(method, apiPath, bodyRaw, ts, nonce);
  const res = await fetch(API_BASE + apiPath, {
    method,
    headers: {
      "content-type": "application/json",
      "x-ran-key-id": KEY_ID,
      "x-ran-timestamp": String(ts),
      "x-ran-nonce": nonce,
      "x-ran-signature": sig,
    },
    body: bodyRaw || undefined,
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text };
  }
  if (!res.ok) {
    const err = new Error(json.error || json.message || res.statusText);
    err.status = res.status;
    err.body = json;
    throw err;
  }
  return json;
}

app.get("/api/health", (_req, res) => {
  res.json({
    ok: true,
    site: SITE,
    gameApiConfigured: Boolean(API_BASE && KEY_ID && KEY_SECRET),
  });
});

app.get("/api/packages", async (_req, res) => {
  try {
    const data = await gameApi("GET", "/v1/packages?live=0&userNum=0");
    res.json(data);
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message, detail: e.body });
  }
});

app.post("/api/orders", async (req, res) => {
  try {
    const data = await gameApi("POST", "/v1/orders", req.body || {});
    res.json(data);
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message, detail: e.body });
  }
});

app.get("*", (_req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

app.listen(PORT, () => {
  console.log(`${SITE} EP site listening on :${PORT}`);
});
