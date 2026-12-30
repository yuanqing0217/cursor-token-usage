"use strict";

const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { URL } = require("node:url");
const {
  isHostedRuntime,
  parseCookieInput,
  readLocalCursorSession,
  resolveSession,
  saveSession,
  loadSavedSession,
  clearSavedSession,
} = require("./lib/auth");
const {
  fetchCycle,
  fetchUsageRecords,
  fetchFilteredEventRecords,
  fetchPeriodUsage,
  fetchAggregatedUsage,
  fetchSandUsageStatus,
} = require("./lib/cursor-api");
const { aggregateBillingItems } = require("./lib/aggregate");
const { buildTimeline } = require("./lib/timeline");
const { readQuota, allocateQuota } = require("./lib/quota");
const {
  calendarTimeZone,
  startOfDay,
  endOfDay,
  addCalendarDays,
} = require("./lib/calendar");

const HOSTED = isHostedRuntime();
const CALENDAR_TZ = calendarTimeZone();
const HOST = process.env.HOST || (HOSTED ? "0.0.0.0" : "127.0.0.1");
const PORT = Number(process.env.PORT) || 3780;
const PUBLIC_DIR = path.join(__dirname, "public");
const USAGE_CACHE_TTL_MS = 20_000;
const INCREMENTAL_OVERLAP_MS = 5 * 60 * 1000;
const usageCache = new Map();
const usageInflight = new Map();
const recordStore = new Map();

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".webmanifest": "application/manifest+json; charset=utf-8",
};

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(payload);
}

function sendText(res, status, text) {
  res.writeHead(status, { "Content-Type": "text/plain; charset=utf-8" });
  res.end(text);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > 1_000_000) {
        reject(new Error("请求体过大"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function serveStatic(req, res, pathname) {
  const relative = pathname === "/" ? "/index.html" : pathname;
  const filePath = path.normalize(path.join(PUBLIC_DIR, relative));
  if (!filePath.startsWith(PUBLIC_DIR)) {
    sendText(res, 403, "Forbidden");
    return;
  }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      sendText(res, 404, "Not Found");
      return;
    }
    const ext = path.extname(filePath);
    res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream" });
    res.end(data);
  });
}

function sessionPublicView(session) {
  if (!session) {
    return {
      authenticated: false,
      source: null,
      userId: null,
      hosted: HOSTED,
      calendarTimeZone: CALENDAR_TZ,
    };
  }
  return {
    authenticated: true,
    source: session.source || "manual",
    userId: session.userId || null,
    hosted: HOSTED,
    calendarTimeZone: CALENDAR_TZ,
  };
}

function rejectHostedSessionWrite(res) {
  if (!HOSTED) return false;
  sendJson(res, 403, { error: "线上环境只读取 Apps Secrets 中的会话，不能在页面改写" });
  return true;
}

function startOfLocalDay(date) {
  return startOfDay(date, CALENDAR_TZ);
}

function endOfLocalDay(date) {
  return endOfDay(date, CALENDAR_TZ);
}

function parseCustomBound(value, bound) {
  const raw = String(value || "").trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    const [year, month, day] = raw.split("-").map(Number);
    const date = startOfDay(
      CALENDAR_TZ
        ? new Date(Date.UTC(year, month - 1, day, 12, 0, 0))
        : new Date(year, month - 1, day),
      CALENDAR_TZ
    );
    return bound === "end" ? endOfLocalDay(date) : date;
  }
  return new Date(raw);
}

function resolveRange(query, cycle) {
  const preset = String(query.get("range") || "today");
  const now = new Date();
  let start;
  let end = now;

  if (preset === "today") {
    start = startOfLocalDay(now);
  } else if (preset === "7d") {
    start = addCalendarDays(startOfLocalDay(now), -6, CALENDAR_TZ);
  } else if (preset === "30d") {
    start = addCalendarDays(startOfLocalDay(now), -29, CALENDAR_TZ);
  } else if (preset === "custom") {
    start = parseCustomBound(query.get("start"), "start");
    end = parseCustomBound(query.get("end"), "end");
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
      throw new Error("自定义时间范围无效");
    }
    if (end > now) end = now;
    if (end <= start) throw new Error("结束时间必须晚于开始时间");
  } else {
    if (cycle?.start) start = new Date(cycle.start);
    else start = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
    if (cycle?.end) {
      const cycleEnd = new Date(cycle.end);
      if (!Number.isNaN(cycleEnd.getTime()) && cycleEnd < end) end = cycleEnd;
    }
  }

  return {
    preset,
    start: start.toISOString(),
    end: end.toISOString(),
    timeZone: CALENDAR_TZ,
  };
}

function rangeNeedsCycle(query) {
  const preset = String(query.get("range") || "today");
  return !["today", "7d", "30d", "custom"].includes(preset);
}

function usageCacheKey(session, query) {
  return [
    session.userId || "",
    query.get("range") || "today",
    query.get("start") || "",
    query.get("end") || "",
  ].join("|");
}

function readUsageCache(key) {
  const hit = usageCache.get(key);
  if (!hit) return null;
  if (hit.expiresAt <= Date.now()) {
    usageCache.delete(key);
    return null;
  }
  return hit.payload;
}

function writeUsageCache(key, payload) {
  usageCache.set(key, {
    payload,
    expiresAt: Date.now() + USAGE_CACHE_TTL_MS,
  });
}

function publicCycle(cycle) {
  return {
    start: cycle?.start || null,
    end: cycle?.end || null,
    membershipType: cycle?.membershipType || null,
  };
}

function readBotCycle(status) {
  const usedPercent = Number(status?.usagePercent);
  const start = status?.currentPeriodStart ? new Date(status.currentPeriodStart).toISOString() : null;
  const resetAt = status?.nextResetTimestampUtc
    ? new Date(status.nextResetTimestampUtc).toISOString()
    : null;
  if (!Number.isFinite(usedPercent) || !start || !resetAt) {
    throw new Error("Grok Bot 周周期接口没有返回完整用量");
  }
  return {
    start,
    resetAt,
    usedPercent,
    remainingPercent: Math.max(0, 100 - usedPercent),
    hasAvailableUsage: Boolean(status.hasAvailableUsage),
    planLabel: status.grokPlanLabel || "Grok Bot",
    holidayDoubleUsage: Boolean(status.holidayDoubleUsage),
  };
}

function recordTimeMs(item) {
  const raw = item?.eventTime || item?.timestamp || item?.createdAt || item?.time;
  if (raw == null || raw === "") return null;
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return raw < 1e12 ? raw * 1000 : raw;
  }
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : null;
}

function recordId(item) {
  if (item?.billingItemId) return `id:${item.billingItemId}`;
  return [
    "fallback",
    item?.eventTime || "",
    item?.displayExtras?.model || "",
    item?.product || "",
    item?.totalTokens || "",
  ].join("|");
}

function recordsInRange(records, startIso, endIso) {
  const startMs = Date.parse(startIso);
  const endMs = Date.parse(endIso);
  return (records || []).filter((item) => {
    const time = recordTimeMs(item);
    return time != null && time >= startMs && time <= endMs;
  });
}

function mergeRecords(base, delta) {
  const map = new Map();
  for (const item of base || []) map.set(recordId(item), item);
  for (const item of delta || []) map.set(recordId(item), item);
  return [...map.values()];
}

async function loadUsageRecords(session, query, range) {
  const storeKey = usageCacheKey(session, query);
  const previous = recordStore.get(storeKey);
  const rangeStartMs = Date.parse(range.start);

  const save = (fetched) => {
    recordStore.set(storeKey, {
      source: fetched.source,
      records: fetched.records,
      fetchedAt: Date.now(),
      rangeStart: range.start,
      rangeEnd: range.end,
    });
    return fetched;
  };

  if (!previous || previous.source !== "usage-events") {
    try {
      return save(await fetchUsageRecords(session.cookie, range.start, range.end));
    } catch (err) {
      throw err;
    }
  }

  try {
    let records = recordsInRange(previous.records, range.start, range.end);
    const previousStartMs = Date.parse(previous.rangeStart);

    if (Number.isFinite(previousStartMs) && rangeStartMs < previousStartMs - 1000) {
      const prefix = await fetchFilteredEventRecords(
        session.cookie,
        range.start,
        previous.rangeStart
      );
      records = mergeRecords(records, prefix);
    }

    const incrementalStartMs = Math.max(
      rangeStartMs,
      (previous.fetchedAt || rangeStartMs) - INCREMENTAL_OVERLAP_MS
    );
    const delta = await fetchFilteredEventRecords(
      session.cookie,
      new Date(incrementalStartMs).toISOString(),
      range.end
    );
    records = recordsInRange(mergeRecords(records, delta), range.start, range.end);

    return save({
      source: "usage-events",
      records,
      fetchMode: "incremental",
    });
  } catch (err) {
    if (err.code === "AUTH_REQUIRED") throw err;
    return save(await fetchUsageRecords(session.cookie, range.start, range.end));
  }
}

async function loadUsagePayload(session, query) {
  const cyclePromise = fetchCycle(session.cookie);
  const periodPromise = fetchPeriodUsage(session.cookie).then(
    (value) => ({ ok: true, value }),
    (error) => ({ ok: false, error })
  );
  const sandPromise = fetchSandUsageStatus(session.cookie).then(
    (value) => ({ ok: true, value }),
    (error) => ({ ok: false, error })
  );
  let recordsPromise = null;
  let aggregatedPromise = null;
  let botWorkPromise = null;
  cyclePromise.catch(() => {});
  sandPromise.catch(() => {});

  botWorkPromise = sandPromise.then(async (sandResult) => {
    if (!sandResult.ok) {
      if (sandResult.error?.code === "AUTH_REQUIRED") throw sandResult.error;
      return {
        botCycle: { error: sandResult.error?.message || "无法读取 Grok Bot 周周期用量" },
        botUsage: null,
        botTimeline: null,
        botFetchMode: null,
      };
    }
    try {
      const botCycle = readBotCycle(sandResult.value);
      const botRange = {
        preset: "bot-week",
        start: botCycle.start,
        end: new Date().toISOString(),
      };
      const botFetched = await loadUsageRecords(
        session,
        new URLSearchParams({ range: "bot-week" }),
        botRange
      );
      botCycle.range = botRange;
      botCycle.source = botFetched.source;
      return {
        botCycle,
        botUsage: aggregateBillingItems(botFetched.records).grokBot,
        botTimeline: buildTimeline(botFetched.records, botRange, CALENDAR_TZ),
        botFetchMode: botFetched.fetchMode || "full",
      };
    } catch (err) {
      if (err.code === "AUTH_REQUIRED") throw err;
      return {
        botCycle: { error: err.message || "无法读取 Grok Bot 周周期用量" },
        botUsage: null,
        botTimeline: null,
        botFetchMode: null,
      };
    }
  });
  botWorkPromise.catch(() => {});

  try {
    let cycle;
    let range;
    if (rangeNeedsCycle(query)) {
      cycle = await cyclePromise;
      range = resolveRange(query, cycle);
    } else {
      range = resolveRange(query, null);
    }

    recordsPromise = loadUsageRecords(session, query, range);
    recordsPromise.catch(() => {});
    if (!cycle) cycle = await cyclePromise;

    const cycleStart = cycle.start || range.start;
    const cycleEnd = new Date().toISOString();
    aggregatedPromise = fetchAggregatedUsage(session.cookie, cycleStart, cycleEnd).then(
      (value) => ({ ok: true, value }),
      (error) => ({ ok: false, error })
    );
    aggregatedPromise.catch(() => {});
    const [fetched, periodResult, aggregatedResult, botWork] = await Promise.all([
      recordsPromise,
      periodPromise,
      aggregatedPromise,
      botWorkPromise,
    ]);

    if (!periodResult.ok && periodResult.error?.code === "AUTH_REQUIRED") {
      throw periodResult.error;
    }

    const { botCycle, botUsage, botTimeline, botFetchMode } = botWork;

    const usage = aggregateBillingItems(fetched.records);
    const quota = readQuota(
      periodResult.ok ? periodResult.value : null,
      cycle.summary || null
    );
    usage.cursor.models = allocateQuota(
      usage.cursor.models,
      quota,
      aggregatedResult.ok ? aggregatedResult.value.aggregations : []
    );
    const timeline = buildTimeline(fetched.records, range, CALENDAR_TZ);

    return {
      session: sessionPublicView(session),
      cycle: publicCycle(cycle),
      range,
      source: fetched.source,
      fetchMode: fetched.fetchMode || "full",
      quota,
      quotaSource: aggregatedResult.ok ? "aggregated-cost" : "unavailable",
      usage,
      timeline,
      botCycle,
      botUsage,
      botTimeline,
      botFetchMode,
      fetchedAt: new Date().toISOString(),
    };
  } catch (err) {
    await Promise.allSettled([
      cyclePromise,
      periodPromise,
      recordsPromise,
      aggregatedPromise,
      sandPromise,
      botWorkPromise,
    ]);
    throw err;
  }
}

async function handleApi(req, res, url) {
  if (req.method === "GET" && url.pathname === "/api/session") {
    try {
      const session = resolveSession({ preferSaved: true });
      sendJson(res, 200, sessionPublicView(session));
    } catch (err) {
      sendJson(res, 200, {
        authenticated: false,
        source: null,
        userId: null,
        hosted: HOSTED,
        calendarTimeZone: CALENDAR_TZ,
        error: err.message,
      });
    }
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/session") {
    if (rejectHostedSessionWrite(res)) return;
    const raw = await readBody(req);
    let body = {};
    try {
      body = raw ? JSON.parse(raw) : {};
    } catch {
      sendJson(res, 400, { error: "请求格式无效" });
      return;
    }

    try {
      if (body.mode === "local") {
        const session = readLocalCursorSession();
        saveSession(session);
        sendJson(res, 200, sessionPublicView(session));
        return;
      }
      const session = parseCookieInput(body.cookie);
      saveSession(session);
      sendJson(res, 200, sessionPublicView(session));
    } catch (err) {
      sendJson(res, 400, { error: err.message });
    }
    return;
  }

  if (req.method === "DELETE" && url.pathname === "/api/session") {
    if (rejectHostedSessionWrite(res)) return;
    clearSavedSession();
    sendJson(res, 200, { authenticated: false, hosted: HOSTED });
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/usage") {
    let session;
    try {
      session = resolveSession({ preferSaved: true });
    } catch (err) {
      sendJson(res, 401, { error: err.message, code: "AUTH_REQUIRED" });
      return;
    }

    try {
      const cacheKey = usageCacheKey(session, url.searchParams);
      const fresh = url.searchParams.get("fresh") === "1";
      if (!fresh) {
        const cached = readUsageCache(cacheKey);
        if (cached) {
          sendJson(res, 200, cached);
          return;
        }
        const pending = usageInflight.get(cacheKey);
        if (pending) {
          sendJson(res, 200, await pending);
          return;
        }
      }

      const pending = loadUsagePayload(session, url.searchParams)
        .then((payload) => {
          writeUsageCache(cacheKey, payload);
          return payload;
        })
        .finally(() => {
          if (usageInflight.get(cacheKey) === pending) usageInflight.delete(cacheKey);
        });
      usageInflight.set(cacheKey, pending);
      sendJson(res, 200, await pending);
    } catch (err) {
      if (err.code === "AUTH_REQUIRED") {
        if (HOSTED) {
          sendJson(res, 401, {
            error: err.message,
            code: "AUTH_REQUIRED",
          });
          return;
        }
        try {
          const local = readLocalCursorSession();
          saveSession(local);
          const payload = await loadUsagePayload(local, url.searchParams);
          writeUsageCache(usageCacheKey(local, url.searchParams), payload);
          sendJson(res, 200, payload);
          return;
        } catch (refreshErr) {
          sendJson(res, 401, {
            error: refreshErr.message || err.message,
            code: "AUTH_REQUIRED",
          });
          return;
        }
      }
      const status = err.code === "AUTH_REQUIRED" ? 401 : 502;
      sendJson(res, status, { error: err.message, code: err.code || "FETCH_FAILED" });
    }
    return;
  }

  sendJson(res, 404, { error: "Not Found" });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${HOST}:${PORT}`);
    if (url.pathname.startsWith("/api/")) {
      await handleApi(req, res, url);
      return;
    }
    serveStatic(req, res, url.pathname);
  } catch (err) {
    sendJson(res, 500, { error: err.message || "服务器错误" });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Cursor token usage dashboard: http://${HOST}:${PORT}`);
  if (HOSTED) {
    try {
      const session = resolveSession();
      console.log(`Hosted session source: ${session.source}`);
    } catch {
      console.log("Hosted session secret is not configured");
    }
    return;
  }
  const saved = loadSavedSession();
  console.log(saved ? `Saved session source: ${saved.source}` : "No saved session yet");
});
