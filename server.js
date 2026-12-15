/**
 * RAN Online Paladin — EP site BFF for Render + launcher auth proxy.
 *
 * Env:
 *   PORT                 — Render sets this
 *   LAUNCHER_API_BASE    — Paladin launcher API, e.g. http://13.140.71.91:3080
 *   GAME_API_BASE        — optional HMAC game-api for EP packages/orders
 *   RAN_KEY_ID / RAN_KEY_SECRET — HMAC credentials for game-api
 *   PUBLIC_SITE_NAME     — display name (default RAN Online Paladin)
 *
 * Launcher (GameLauncher.exe) calls HTTPS /api/launcher/* on this host.
 * Those routes proxy to LAUNCHER_API_BASE on the Paladin Contabo box.
 */
const express = require("express");
const crypto = require("crypto");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 3000;
const SITE = process.env.PUBLIC_SITE_NAME || "RAN Online Paladin";
const API_BASE = (process.env.GAME_API_BASE || "").replace(/\/$/, "");
const LAUNCHER_BASE = (process.env.LAUNCHER_API_BASE || "").replace(/\/$/, "");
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

async function launcherProxy(method, apiPath, bodyObj) {
  if (!LAUNCHER_BASE) {
    const err = new Error("LAUNCHER_API_BASE not configured");
    err.status = 503;
    throw err;
  }
  const bodyRaw = bodyObj !== undefined ? JSON.stringify(bodyObj) : undefined;
  const res = await fetch(LAUNCHER_BASE + apiPath, {
    method,
    headers: bodyRaw ? { "content-type": "application/json" } : undefined,
    body: bodyRaw,
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text };
  }
  return { status: res.status, json };
}

app.get("/api/health", (_req, res) => {
  res.json({
    ok: true,
    site: SITE,
    gameApiConfigured: Boolean(API_BASE && KEY_ID && KEY_SECRET),
    launcherApiConfigured: Boolean(LAUNCHER_BASE),
  });
});

app.post("/api/launcher/register", async (req, res) => {
  try {
    const { status, json } = await launcherProxy("POST", "/api/launcher/register", req.body || {});
    res.status(status).json(json);
  } catch (e) {
    res.status(e.status || 502).json({ ok: false, error: e.message || "Could not reach the login server." });
  }
});

app.post("/api/launcher/verify", async (req, res) => {
  try {
    const { status, json } = await launcherProxy("POST", "/api/launcher/verify", req.body || {});
    res.status(status).json(json);
  } catch (e) {
    res.status(e.status || 502).json({ ok: false, error: e.message || "Could not reach the login server." });
  }
});

app.get("/api/launcher/bulletin", async (_req, res) => {
  try {
    const { status, json } = await launcherProxy("GET", "/api/launcher/bulletin");
    res.status(status).json(json);
  } catch (e) {
    res.status(200).json({ ok: true, text: "Welcome to RAN Online Paladin." });
  }
});

app.get("/api/launcher/maintenance", async (_req, res) => {
  try {
    const { status, json } = await launcherProxy("GET", "/api/launcher/maintenance");
    res.status(status).json(json);
  } catch (e) {
    res.status(200).json({ ok: true, maintenance: false });
  }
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
