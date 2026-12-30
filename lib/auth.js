"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { DatabaseSync } = require("node:sqlite");

const SESSION_FILE = path.join(__dirname, "..", "data", "session.json");
const SAFE_STORAGE_PREFIX = "cursor-safe-storage:v1:";
// Hosted Apps cannot bind names that start with CURSOR_. The live cookie is
// supplied as WORKOS_CURSOR_SESSION_TOKEN. CURSOR_SESSION_COOKIE is still read
// when a local or non-Apps runtime provides it.
const ENV_COOKIE_KEYS = [
  "WORKOS_CURSOR_SESSION_TOKEN",
  "CURSOR_SESSION_COOKIE",
];

function isHostedRuntime() {
  const flag = String(process.env.HOSTED || "").trim();
  if (flag === "1") return true;
  if (flag === "0") return false;
  return Boolean(process.env.PORT);
}

function cursorAppDir() {
  const appData = process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
  return path.join(appData, "Cursor");
}

function stateDbPath() {
  return path.join(cursorAppDir(), "User", "globalStorage", "state.vscdb");
}

function localStatePath() {
  return path.join(cursorAppDir(), "Local State");
}

function readSqliteValue(dbPath, key) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const row = db.prepare("SELECT value FROM ItemTable WHERE key = ?").get(key);
    if (!row || row.value == null) return null;
    return String(row.value);
  } finally {
    db.close();
  }
}

function dpapiUnprotect(encryptedBytes) {
  const input = Buffer.from(encryptedBytes).toString("base64");
  const script = [
    "Add-Type -AssemblyName System.Security",
    "$b64 = [Console]::In.ReadToEnd().Trim()",
    "$bytes = [Convert]::FromBase64String($b64)",
    "$plain = [System.Security.Cryptography.ProtectedData]::Unprotect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)",
    "[Convert]::ToBase64String($plain)",
  ].join("; ");

  const result = spawnSync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", script],
    {
      input,
      encoding: "utf8",
      windowsHide: true,
      timeout: 15000,
    }
  );

  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || "DPAPI decrypt failed").trim();
    throw new Error(detail);
  }

  const out = String(result.stdout || "").trim();
  if (!out) throw new Error("DPAPI decrypt returned empty output");
  return Buffer.from(out, "base64");
}

function readOsCryptKey() {
  const raw = fs.readFileSync(localStatePath(), "utf8");
  const parsed = JSON.parse(raw);
  const wrapped = parsed?.os_crypt?.encrypted_key;
  if (!wrapped) throw new Error("Cursor Local State 中没有 os_crypt.encrypted_key");
  const buf = Buffer.from(wrapped, "base64");
  if (buf.slice(0, 5).toString("utf8") !== "DPAPI") {
    throw new Error("Cursor 加密密钥格式无法识别");
  }
  return dpapiUnprotect(buf.slice(5));
}

function decryptSafeStorage(value) {
  if (!value.startsWith(SAFE_STORAGE_PREFIX)) {
    throw new Error("不是 cursor-safe-storage 密文");
  }
  const blob = Buffer.from(value.slice(SAFE_STORAGE_PREFIX.length), "base64");
  if (blob.slice(0, 3).toString("utf8") !== "v10") {
    throw new Error("Cursor 密文版本无法识别");
  }
  const nonce = blob.slice(3, 15);
  const tag = blob.slice(blob.length - 16);
  const ciphertext = blob.slice(15, blob.length - 16);
  const key = readOsCryptKey();
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, nonce);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
}

function decodeJwtPayload(jwt) {
  const parts = String(jwt).split(".");
  if (parts.length !== 3) return null;
  try {
    return JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
  } catch {
    return null;
  }
}

function normalizeCursorSubject(sub) {
  const value = String(sub || "").trim();
  if (!value) return "";
  if (value.startsWith("auth0|")) return value.slice("auth0|".length);
  return value;
}

function userIdFromJwt(jwt) {
  const payload = decodeJwtPayload(jwt);
  return normalizeCursorSubject(payload?.sub || "");
}

function looksLikeJwt(value) {
  return /^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(String(value || "").trim());
}

function buildCookie(userId, jwt) {
  return `WorkosCursorSessionToken=${encodeURIComponent(`${userId}::${jwt}`)}`;
}

function parseCookieInput(raw) {
  const text = String(raw || "").trim();
  if (!text) throw new Error("Cookie 不能为空");

  let token = text;
  const cookieMatch = text.match(/(?:^|;\s*)WorkosCursorSessionToken=([^;]+)/i);
  if (cookieMatch) token = cookieMatch[1].trim();
  token = token.replace(/^["']|["']$/g, "");

  let decoded = token;
  try {
    decoded = decodeURIComponent(token);
  } catch {
    decoded = token;
  }

  if (looksLikeJwt(decoded)) {
    const userId = userIdFromJwt(decoded);
    if (!userId) throw new Error("无法从 token 解析用户 ID");
    return {
      cookie: buildCookie(userId, decoded),
      userId,
      source: "manual",
    };
  }

  const pair = decoded.split("::");
  if (pair.length >= 2 && looksLikeJwt(pair.slice(1).join("::"))) {
    const userId = pair[0];
    const jwt = pair.slice(1).join("::");
    return {
      cookie: buildCookie(userId, jwt),
      userId,
      source: "manual",
    };
  }

  if (decoded.includes("::") || looksLikeJwt(decoded)) {
    return {
      cookie: `WorkosCursorSessionToken=${token}`,
      userId: pair[0] || "",
      source: "manual",
    };
  }

  throw new Error("无法识别 Cookie。请粘贴 WorkosCursorSessionToken 的完整值");
}

function readLocalCursorSession() {
  const dbPath = stateDbPath();
  if (!fs.existsSync(dbPath)) {
    throw new Error("未找到本机 Cursor 登录库");
  }

  let token = readSqliteValue(dbPath, "cursorAuth/accessToken");
  if (!token) throw new Error("本机 Cursor 尚未登录");

  if (token.startsWith(SAFE_STORAGE_PREFIX)) {
    if (process.platform !== "win32") {
      throw new Error("当前系统暂不支持自动解密 Cursor 登录态，请改用手动粘贴 Cookie");
    }
    token = decryptSafeStorage(token);
  }

  token = token.trim();
  if (!looksLikeJwt(token)) {
    throw new Error("本机 Cursor token 无法识别，请改用手动粘贴 Cookie");
  }

  const userId = userIdFromJwt(token);
  if (!userId) throw new Error("无法从本机 Cursor token 解析用户 ID");

  return {
    cookie: buildCookie(userId, token),
    userId,
    source: "local",
  };
}

function ensureDataDir() {
  fs.mkdirSync(path.dirname(SESSION_FILE), { recursive: true });
}

function saveSession(session) {
  ensureDataDir();
  const payload = {
    cookie: session.cookie,
    userId: session.userId || "",
    source: session.source || "manual",
    savedAt: new Date().toISOString(),
  };
  fs.writeFileSync(SESSION_FILE, JSON.stringify(payload, null, 2), "utf8");
  return payload;
}

function loadSavedSession() {
  try {
    const parsed = JSON.parse(fs.readFileSync(SESSION_FILE, "utf8"));
    if (!parsed?.cookie) return null;
    return parsed;
  } catch {
    return null;
  }
}

function clearSavedSession() {
  try {
    fs.unlinkSync(SESSION_FILE);
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
  }
}

function readEnvSession() {
  for (const key of ENV_COOKIE_KEYS) {
    const raw = String(process.env[key] || "").trim();
    if (!raw) continue;
    const parsed = parseCookieInput(raw);
    return {
      cookie: parsed.cookie,
      userId: parsed.userId || "",
      source: "secret",
    };
  }
  return null;
}

function hostedAuthError() {
  const error = new Error("线上环境未配置 Cursor 会话密钥，请在 Apps 面板添加 WORKOS_CURSOR_SESSION_TOKEN");
  error.code = "AUTH_REQUIRED";
  return error;
}

function resolveSession({ preferSaved = true } = {}) {
  const envSession = readEnvSession();
  if (envSession?.cookie) return envSession;

  if (isHostedRuntime()) {
    throw hostedAuthError();
  }

  if (preferSaved) {
    const saved = loadSavedSession();
    if (saved?.cookie) return saved;
  }

  try {
    const local = readLocalCursorSession();
    saveSession(local);
    return local;
  } catch (err) {
    const saved = loadSavedSession();
    if (saved?.cookie) return saved;
    const error = new Error(err.message || "无法读取本机 Cursor 会话");
    error.code = "AUTH_REQUIRED";
    throw error;
  }
}

module.exports = {
  SESSION_FILE,
  isHostedRuntime,
  parseCookieInput,
  readEnvSession,
  readLocalCursorSession,
  resolveSession,
  saveSession,
  loadSavedSession,
  clearSavedSession,
};
