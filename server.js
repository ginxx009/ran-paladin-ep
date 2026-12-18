/**
 * RAN Online Paladin — EP site BFF for Render + launcher auth proxy.
 *
 * Env:
 *   PORT                 — Render sets this
 *   LAUNCHER_API_BASE    — Paladin launcher API, e.g. http://13.140.71.91:3080
 *   GAME_API_BASE        — optional HMAC game-api for EP packages/orders
 *   RAN_KEY_ID / RAN_KEY_SECRET — HMAC credentials for game-api
 *   GM_SESSION_SECRET    — HMAC secret for GM session tokens (required for site login)
 *   PUBLIC_SITE_NAME     — display name (default RAN Online Paladin)
 *   DOWNLOAD_BASE        — PC installer folder (default https://dl.ranpaladin.site/download)
 *   SETUP_URL / ARCHIVE_URL — optional full overrides for Setup.exe / .7z
 *
 * Launcher (GameLauncher.exe) calls HTTPS /api/launcher/* on this host.
 * Browser EP console requires GM login (UserType >= 20) via /api/gm/login.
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
const GM_SECRET = process.env.GM_SESSION_SECRET || process.env.RAN_KEY_SECRET || "paladin-gm-dev-only";
const GM_TTL_SEC = 12 * 60 * 60;

/**
 * Two surfaces, one service:
 *   ranpaladin.site / www       — public site (downloads, server status, launcher API)
 *   credential.ranpaladin.site  — GM console (login + E-Points). GM routes answer 404 on every other host.
 */
const GM_HOSTS = (process.env.GM_HOSTS || "credential.ranpaladin.site,credential.paladin.site,gm.localhost")
  .split(",")
  .map((h) => h.trim().toLowerCase())
  .filter(Boolean);

function isGmHost(req) {
  const host = String(req.headers.host || "").toLowerCase().replace(/:\d+$/, "");
  return GM_HOSTS.includes(host);
}

app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "same-origin");
  if (isGmHost(req)) {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("X-Robots-Tag", "noindex, nofollow");
  }
  next();
});

app.use(["/api/gm", "/api/packages", "/api/orders"], (req, res, next) => {
  if (isGmHost(req)) return next();
  res.status(404).json({ ok: false, error: "Not found." });
});

app.use(express.json({ limit: "64kb" }));
app.use(express.static(path.join(__dirname, "public"), { index: false }));

function sign(method, pathWithQuery, bodyRaw, ts, nonce) {
  const payload = [method.toUpperCase(), pathWithQuery, String(ts), nonce, bodyRaw || ""].join("\n");
  return crypto.createHmac("sha256", KEY_SECRET).update(payload).digest("hex");
}

function b64url(buf) {
  return Buffer.from(buf)
    .toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

function issueGmSession({ userNum, userType, username, vt }) {
  const body = {
    userNum,
    userType,
    username,
    vt: vt || "",
    exp: Math.floor(Date.now() / 1000) + GM_TTL_SEC,
  };
  const payload = b64url(JSON.stringify(body));
  const sig = crypto.createHmac("sha256", GM_SECRET).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

function readGmSession(token) {
  if (!token || typeof token !== "string" || !token.includes(".")) return null;
  const [payload, sig] = token.split(".");
  if (!payload || !sig) return null;
  const expect = crypto.createHmac("sha256", GM_SECRET).update(payload).digest("base64url");
  const a = Buffer.from(sig);
  const b = Buffer.from(expect);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const json = JSON.parse(Buffer.from(payload.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8"));
    if (!json || typeof json.exp !== "number" || json.exp < Math.floor(Date.now() / 1000)) return null;
    if (!json.userNum || (json.userType | 0) < 20) return null;
    return json;
  } catch {
    return null;
  }
}

function gmFromReq(req) {
  const hdr = req.headers.authorization || "";
  const bearer = hdr.startsWith("Bearer ") ? hdr.slice(7).trim() : "";
  const token = bearer || req.headers["x-gm-session"] || "";
  return readGmSession(token);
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

async function launcherProxy(method, apiPath, bodyObj, bearer) {
  if (!LAUNCHER_BASE) {
    const err = new Error("LAUNCHER_API_BASE not configured");
    err.status = 503;
    throw err;
  }
  const bodyRaw = bodyObj !== undefined ? JSON.stringify(bodyObj) : undefined;
  const headers = {};
  if (bodyRaw) headers["content-type"] = "application/json";
  if (bearer) headers.authorization = "Bearer " + bearer;
  const res = await fetch(LAUNCHER_BASE + apiPath, {
    method,
    headers,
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
    gmGate: true,
  });
});

/** Server status (Login/Session/Agent/Game World). The player count is GM-only: see /api/gm/status. */
async function fetchStatus(includePlayers) {
  const empty = {
    state: "offline",
    online: false,
    servers: [],
    checkedAt: new Date().toISOString(),
    maintenance: null,
  };
  if (includePlayers) empty.playersOnline = 0;
  try {
    if (!LAUNCHER_BASE) return empty;
    const { status, json } = await launcherProxy("GET", "/api/status");
    if (status >= 200 && status < 300 && json && typeof json === "object") {
      const out = {
        state: json.state || "offline",
        online: Boolean(json.online),
        servers: Array.isArray(json.servers) ? json.servers : [],
        checkedAt: json.checkedAt || new Date().toISOString(),
        maintenance: json.maintenance || null,
      };
      if (includePlayers) out.playersOnline = Number(json.playersOnline) || 0;
      return out;
    }
  } catch {
    /* fall through */
  }
  return empty;
}

app.get("/api/status", async (_req, res) => {
  res.status(200).json(await fetchStatus(false));
});

app.get("/api/gm/status", async (req, res) => {
  if (!gmFromReq(req)) {
    res.status(401).json({ ok: false, error: "GM login required." });
    return;
  }
  res.status(200).json(await fetchStatus(true));
});

/** Public PC installer links (hosted on the Paladin Contabo IIS /download/ folder). */
const DOWNLOAD_BASE = (process.env.DOWNLOAD_BASE || "https://dl.ranpaladin.site/download").replace(/\/$/, "");
const SETUP_FILE = "RAN-Online-Paladin-Setup.exe";
const ARCHIVE_FILE = "RAN-Online-Paladin-Client.7z";
const SETUP_URL = process.env.SETUP_URL || `${DOWNLOAD_BASE}/${SETUP_FILE}`;
const ARCHIVE_URL = process.env.ARCHIVE_URL || `${DOWNLOAD_BASE}/${ARCHIVE_FILE}`;
const DL_TTL_MS = 60 * 1000;
let dlCache = { at: 0, body: null };

async function headInfo(url, name) {
  const info = { name, url, available: false, bytes: 0, modified: null };
  try {
    const ctl = new AbortController();
    // Contabo/Cloudflare HEAD for the multi-GB Setup can exceed 5s from Render.
    const t = setTimeout(() => ctl.abort(), 20000);
    const r = await fetch(url, { method: "HEAD", signal: ctl.signal });
    clearTimeout(t);
    if (r.ok) {
      info.available = true;
      info.bytes = Number(r.headers.get("content-length")) || 0;
      info.modified = r.headers.get("last-modified") || null;
    }
  } catch {
    /* leave unavailable */
  }
  return info;
}

app.get("/api/download", async (_req, res) => {
  const now = Date.now();
  if (!dlCache.body || now - dlCache.at > DL_TTL_MS) {
    const [setup, archive, android] = await Promise.all([
      headInfo(SETUP_URL, SETUP_FILE),
      headInfo(ARCHIVE_URL, ARCHIVE_FILE),
      androidInfo(),
    ]);
    dlCache = { at: now, body: { ok: true, setup, archive, android, checkedAt: new Date().toISOString() } };
  }
  res.json(dlCache.body);
});

/** Android APK: the published build is described by patch\www\mobile\app-version.json on the Contabo patch host. */
const MOBILE_BASE = (process.env.MOBILE_BASE || "https://patch.ranpaladin.site/patch/mobile").replace(/\/$/, "");
async function androidInfo() {
  const info = { available: false, build: 0, bytes: 0, url: "", name: "" };
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 5000);
    const r = await fetch(MOBILE_BASE + "/app-version.json", { signal: ctl.signal, cache: "no-store" });
    clearTimeout(t);
    if (!r.ok) return info;
    const a = (await r.json()).android || {};
    const file = String(a.apk || "").split("/").pop();
    if (!/^RAN-Online-Paladin-b\d+\.apk$/.test(file)) return info;
    info.build = Number(a.build) || 0;
    info.name = file;
    info.url = `${MOBILE_BASE}/app/${file}`;
    info.bytes = Number(a.size) || 0;
    info.available = true;
  } catch {
    /* leave unavailable */
  }
  return info;
}

app.get("/download/setup", (_req, res) => res.redirect(302, SETUP_URL));
app.get("/download/client", (_req, res) => res.redirect(302, ARCHIVE_URL));
app.get("/download/android", async (_req, res) => {
  const a = await androidInfo();
  if (!a.available) {
    res.status(503).type("text").send("The Android build is temporarily unavailable. Please try again shortly.");
    return;
  }
  res.redirect(302, a.url);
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

app.post("/api/gm/login", async (req, res) => {
  try {
    const username = String((req.body && req.body.username) || "").trim();
    const password = String((req.body && req.body.password) || "");
    if (!username || !password) {
      res.status(400).json({ ok: false, error: "Username and password required." });
      return;
    }
    const { status, json } = await launcherProxy("POST", "/api/gm/login", { username, password });
    if (!json || !json.ok) {
      res.status(status || 401).json(json || { ok: false, error: "Login failed." });
      return;
    }
    if ((json.userType | 0) < 20) {
      res.status(403).json({ ok: false, error: "GM accounts only." });
      return;
    }
    const token = issueGmSession({
      userNum: json.userNum,
      userType: json.userType,
      username,
      vt: json.gmToken || "",
    });
    res.status(200).json({
      ok: true,
      userNum: json.userNum,
      userType: json.userType,
      username,
      token,
      expiresIn: GM_TTL_SEC,
    });
  } catch (e) {
    res.status(e.status || 502).json({ ok: false, error: e.message || "Could not reach the login server." });
  }
});

app.get("/api/gm/me", (req, res) => {
  const session = gmFromReq(req);
  if (!session) {
    res.status(401).json({ ok: false, error: "GM login required." });
    return;
  }
  res.json({ ok: true, userNum: session.userNum, userType: session.userType, username: session.username });
});

/** GM E-Point grants: forwarded to the Paladin launcher API with the VPS-signed GM token. */
async function gmEp(req, res, method, apiPath, body) {
  const session = gmFromReq(req);
  if (!session) {
    res.status(401).json({ ok: false, error: "GM login required." });
    return;
  }
  if (!session.vt) {
    res.status(401).json({ ok: false, error: "Please sign out and sign in again." });
    return;
  }
  try {
    const { status, json } = await launcherProxy(method, apiPath, body, session.vt);
    if (status === 401) {
      res.status(401).json({ ok: false, error: "Session expired. Please sign in again." });
      return;
    }
    res.status(status).json(json);
  } catch (e) {
    res.status(e.status || 502).json({ ok: false, error: e.message || "Could not reach the game server." });
  }
}

app.get("/api/gm/ep/lookup", (req, res) =>
  gmEp(req, res, "GET", "/api/gm/ep/lookup?q=" + encodeURIComponent(String(req.query.q || "")))
);

app.get("/api/gm/ep/history", (req, res) =>
  gmEp(
    req,
    res,
    "GET",
    "/api/gm/ep/history?limit=" + encodeURIComponent(String(req.query.limit || "100")) +
      "&q=" + encodeURIComponent(String(req.query.q || ""))
  )
);

app.post("/api/gm/ep/add", (req, res) => {
  const b = req.body || {};
  const fwd = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
  gmEp(req, res, "POST", "/api/gm/ep/add", {
    chaNum: b.chaNum,
    amount: b.amount,
    note: String(b.note || "").slice(0, 200),
    clientIp: fwd || req.ip || "",
  });
});

app.get("/api/gm/mobile/version", (req, res) => gmEp(req, res, "GET", "/api/gm/mobile/version"));

app.post("/api/gm/mobile/version", (req, res) => {
  const b = req.body || {};
  gmEp(req, res, "POST", "/api/gm/mobile/version", {
    minBuild: b.minBuild,
    enforcement: b.enforcement,
    notes: b.notes,
  });
});

app.get("/api/gm/ipban", (req, res) => gmEp(req, res, "GET", "/api/gm/ipban"));

app.post("/api/gm/ipban", (req, res) => {
  const b = req.body || {};
  gmEp(req, res, "POST", "/api/gm/ipban", {
    action: b.action,
    ip: b.ip,
    reason: String(b.reason || "").slice(0, 200),
  });
});

app.get("/api/gm/player/lookup", (req, res) =>
  gmEp(req, res, "GET", "/api/gm/player/lookup?q=" + encodeURIComponent(String(req.query.q || "")))
);

app.get("/api/gm/player/list", (req, res) =>
  gmEp(
    req,
    res,
    "GET",
    "/api/gm/player/list?page=" + encodeURIComponent(String(req.query.page || "1")) +
      "&pageSize=" + encodeURIComponent(String(req.query.pageSize || "25")) +
      "&q=" + encodeURIComponent(String(req.query.q || ""))
  )
);

app.get("/api/packages", async (req, res) => {
  const session = gmFromReq(req);
  if (!session) {
    res.status(401).json({ error: "GM login required." });
    return;
  }
  try {
    const data = await gameApi("GET", "/v1/packages?live=0&userNum=0");
    res.json(data);
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message, detail: e.body });
  }
});

app.post("/api/orders", async (req, res) => {
  const session = gmFromReq(req);
  if (!session) {
    res.status(401).json({ error: "GM login required." });
    return;
  }
  try {
    const data = await gameApi("POST", "/v1/orders", req.body || {});
    res.json(data);
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message, detail: e.body });
  }
});

app.get("*", (req, res) => {
  if (isGmHost(req)) {
    res.sendFile(path.join(__dirname, "private", "gm.html"));
    return;
  }
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

app.listen(PORT, () => {
  console.log(`${SITE} EP site listening on :${PORT}`);
});
