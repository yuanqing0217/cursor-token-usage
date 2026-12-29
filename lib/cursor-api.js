"use strict";

const CURSOR_ORIGIN = "https://cursor.com";
const BILLING_URL = `${CURSOR_ORIGIN}/api/dashboard/v2/query-billing-items`;
const USAGE_STATUS_URL = `${CURSOR_ORIGIN}/api/dashboard/v2/usage-status?scope=user`;
const USAGE_SUMMARY_URL = `${CURSOR_ORIGIN}/api/usage-summary`;
const CSV_URL = `${CURSOR_ORIGIN}/api/dashboard/export-usage-events-csv?strategy=tokens`;
const FILTERED_EVENTS_URL = `${CURSOR_ORIGIN}/api/dashboard/get-filtered-usage-events`;
const PERIOD_USAGE_URL = `${CURSOR_ORIGIN}/api/dashboard/get-current-period-usage`;
const AGGREGATED_URL = `${CURSOR_ORIGIN}/api/dashboard/get-aggregated-usage-events`;
const SAND_USAGE_URL = `${CURSOR_ORIGIN}/api/dashboard/get-sand-usage-status`;
const WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
const PAGE_SIZE = 500;
const MAX_PAGES_PER_WINDOW = 200;
const EVENT_PAGE_CONCURRENCY = 4;
const BILLING_SKIP_MS = 30 * 60 * 1000;
const RETRY_DELAYS_MS = [800, 2000, 5000];

let billingSkipUntil = 0;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function authError(message) {
  const err = new Error(message);
  err.code = "AUTH_REQUIRED";
  return err;
}

function unavailableError(message, availability) {
  const err = new Error(message);
  err.code = "SOURCE_UNAVAILABLE";
  err.availability = availability || null;
  return err;
}

async function cursorRequest(url, cookie, { method = "GET", body, accept = "application/json" } = {}) {
  let lastError = null;
  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt += 1) {
    try {
      const headers = {
        Cookie: cookie,
        Origin: CURSOR_ORIGIN,
        Referer: `${CURSOR_ORIGIN}/dashboard/usage`,
        Accept: accept,
      };
      if (body != null) headers["Content-Type"] = "application/json";

      const response = await fetch(url, {
        method,
        headers,
        body: body != null ? JSON.stringify(body) : undefined,
        redirect: "manual",
      });

      if (response.status >= 300 && response.status < 400) {
        throw authError("Cursor 会话已失效，请重新登录或粘贴 Cookie");
      }
      if (response.status === 401 || response.status === 403) {
        throw authError("Cursor 会话已失效，请重新登录或粘贴 Cookie");
      }
      if (response.status === 429 || response.status >= 500) {
        lastError = new Error(`Cursor 接口暂时不可用（HTTP ${response.status}）`);
        if (attempt < RETRY_DELAYS_MS.length) {
          await sleep(RETRY_DELAYS_MS[attempt]);
          continue;
        }
        throw lastError;
      }
      if (!response.ok) {
        const text = await response.text();
        throw new Error(`Cursor 接口请求失败（HTTP ${response.status}）${text ? `：${text.slice(0, 180)}` : ""}`);
      }

      return response;
    } catch (err) {
      if (err.code === "AUTH_REQUIRED") throw err;
      lastError = err;
      if (attempt < RETRY_DELAYS_MS.length) {
        await sleep(RETRY_DELAYS_MS[attempt]);
        continue;
      }
      throw err;
    }
  }
  throw lastError || new Error("Cursor 接口请求失败");
}

async function cursorFetch(url, cookie, options) {
  const response = await cursorRequest(url, cookie, options);
  const text = await response.text();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new Error("Cursor 接口返回了无法解析的内容");
  }
}

function toIso(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

function pickCycle(status, summary) {
  const start =
    status?.monthlyUsage?.periodStart ||
    summary?.billingCycleStart ||
    summary?.startOfMonth ||
    null;
  const end =
    status?.monthlyUsage?.resetsAt ||
    summary?.billingCycleEnd ||
    null;
  return {
    start: start ? toIso(start) : null,
    end: end ? toIso(end) : null,
    membershipType: summary?.membershipType || null,
  };
}

async function fetchCycle(cookie) {
  const [statusResult, summaryResult] = await Promise.allSettled([
    cursorFetch(USAGE_STATUS_URL, cookie),
    cursorFetch(USAGE_SUMMARY_URL, cookie),
  ]);

  const status = statusResult.status === "fulfilled" ? statusResult.value : null;
  const summary = summaryResult.status === "fulfilled" ? summaryResult.value : null;

  if (!status && !summary) {
    const reason = statusResult.reason || summaryResult.reason;
    throw reason || new Error("无法读取账期信息");
  }

  const cycle = pickCycle(status && status.monthlyUsage ? status : null, summary);
  cycle.summary = summary;
  return cycle;
}

async function mapPool(items, limit, mapper) {
  const results = new Array(items.length);
  let next = 0;

  async function worker() {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await mapper(items[index], index);
    }
  }

  const workers = Array.from({ length: Math.min(limit, items.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

function splitWindows(startMs, endMs) {
  const windows = [];
  let cursor = startMs;
  while (cursor < endMs) {
    const next = Math.min(cursor + WINDOW_MS, endMs);
    windows.push({ startMs: cursor, endMs: next });
    cursor = next;
  }
  return windows;
}

async function fetchWindowItems(cookie, startMs, endMs) {
  const items = [];
  let cursor = "";
  for (let page = 0; page < MAX_PAGES_PER_WINDOW; page += 1) {
    const params = new URLSearchParams({
      scope: "user",
      startTime: new Date(startMs).toISOString(),
      endTime: new Date(endMs).toISOString(),
      pageSize: String(PAGE_SIZE),
    });
    if (cursor) params.set("cursor", cursor);

    const payload = await cursorFetch(`${BILLING_URL}?${params.toString()}`, cookie);
    if (payload?.availability && !Array.isArray(payload.data)) {
      throw unavailableError(
        `账单明细接口当前不可用（${payload.availability}）`,
        payload.availability
      );
    }

    const pageItems = Array.isArray(payload?.data) ? payload.data : [];
    items.push(...pageItems);

    const nextCursor = payload?.pagination?.nextCursor;
    const hasMore = Boolean(payload?.pagination?.hasMore && nextCursor);
    if (!hasMore) return items;
    if (nextCursor === cursor) {
      throw new Error("Cursor 分页游标没有前进，已停止拉取以免重复计算");
    }
    cursor = nextCursor;
  }
  throw new Error("Cursor 账单分页过多，已停止拉取以免结果不完整");
}

async function fetchBillingItems(cookie, startIso, endIso) {
  const startMs = Date.parse(startIso);
  const endMs = Date.parse(endIso);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
    throw new Error("时间范围无效");
  }

  const windows = splitWindows(startMs, endMs);
  const seen = new Set();
  const items = [];

  for (const window of windows) {
    const pageItems = await fetchWindowItems(cookie, window.startMs, window.endMs);
    for (const item of pageItems) {
      const id = item?.billingItemId;
      if (id) {
        if (seen.has(id)) continue;
        seen.add(id);
      }
      items.push(item);
    }
  }

  return items;
}

function parseCsv(text) {
  const rows = [];
  let i = 0;
  let field = "";
  let row = [];
  let inQuotes = false;

  while (i < text.length) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i += 1;
        continue;
      }
      field += c;
      i += 1;
      continue;
    }
    if (c === '"') {
      inQuotes = true;
      i += 1;
      continue;
    }
    if (c === ",") {
      row.push(field);
      field = "";
      i += 1;
      continue;
    }
    if (c === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      i += 1;
      continue;
    }
    if (c === "\r") {
      i += 1;
      continue;
    }
    field += c;
    i += 1;
  }

  if (field.length || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function toCount(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}

function csvRowsToRecords(rows, startMs, endMs) {
  if (!rows.length) return [];
  const header = rows[0];
  const idx = Object.fromEntries(header.map((name, i) => [name, i]));
  const records = [];

  for (const row of rows.slice(1)) {
    const model = String(row[idx.Model] || "").trim();
    const date = String(row[idx.Date] || "").trim();
    if (!model || !date) continue;
    const time = Date.parse(date);
    if (!Number.isFinite(time) || time < startMs || time > endMs) continue;

    const inputWithCacheWrite = toCount(row[idx["Input (w/ Cache Write)"]]);
    const inputWithoutCacheWrite = toCount(row[idx["Input (w/o Cache Write)"]]);
    const cacheReadTokens = toCount(row[idx["Cache Read"]]);
    const outputTokens = toCount(row[idx["Output Tokens"]]);
    const cacheWriteTokens = Math.max(0, inputWithCacheWrite - inputWithoutCacheWrite);
    const totalTokens =
      toCount(row[idx["Total Tokens"]]) ||
      inputWithoutCacheWrite + cacheWriteTokens + cacheReadTokens + outputTokens;

    records.push({
      eventTime: new Date(time).toISOString(),
      product: model.startsWith("grok-bot") ? "grok-bot" : "cursor",
      chargeCategory: "usage",
      displayExtras: { model },
      usage: {
        "prompt-text-tokens": String(inputWithoutCacheWrite),
        "cache-write-text-tokens": String(cacheWriteTokens),
        "cached-prompt-text-tokens": String(cacheReadTokens),
        "completion-text-tokens": String(outputTokens),
      },
      totalTokens: String(totalTokens),
      hasTokenMeters: true,
    });
  }

  return records;
}

async function fetchCsvRecords(cookie, startIso, endIso) {
  const response = await cursorRequest(CSV_URL, cookie, { accept: "text/csv,application/json" });
  const text = await response.text();
  if (!text || !text.includes("Model")) {
    throw new Error("Cursor CSV 导出没有返回用量明细");
  }
  return csvRowsToRecords(parseCsv(text), Date.parse(startIso), Date.parse(endIso));
}

function eventToRecord(event) {
  const model = String(event?.model || "").trim() || "unknown";
  const tokenUsage = event?.tokenUsage || {};
  const inputTokens = toCount(tokenUsage.inputTokens);
  const outputTokens = toCount(tokenUsage.outputTokens);
  const cacheReadTokens = toCount(tokenUsage.cacheReadTokens);
  const cacheWriteTokens = toCount(tokenUsage.cacheWriteTokens);
  const totalTokens = inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens;
  const timestamp = Number(event?.timestamp);

  return {
    billingItemId: event?.usageEventId || null,
    eventTime: Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null,
    product: model.startsWith("grok-bot") ? "grok-bot" : "cursor",
    chargeCategory: "usage",
    displayExtras: { model },
    usage: {
      "prompt-text-tokens": String(inputTokens),
      "cache-write-text-tokens": String(cacheWriteTokens),
      "cached-prompt-text-tokens": String(cacheReadTokens),
      "completion-text-tokens": String(outputTokens),
    },
    totalTokens: String(totalTokens),
    hasTokenMeters: Boolean(event?.tokenUsage),
  };
}

async function fetchFilteredEventPage(cookie, startMs, endMs, page) {
  const payload = await cursorFetch(FILTERED_EVENTS_URL, cookie, {
    method: "POST",
    body: {
      page,
      pageSize: PAGE_SIZE,
      startDate: String(startMs),
      endDate: String(endMs),
    },
  });

  if (!Array.isArray(payload?.usageEventsDisplay)) {
    throw unavailableError("旧用量明细接口没有返回事件列表");
  }
  return payload;
}

async function fetchFilteredEventRecords(cookie, startIso, endIso) {
  const startMs = Date.parse(startIso);
  const endMs = Date.parse(endIso);
  const first = await fetchFilteredEventPage(cookie, startMs, endMs, 1);
  const records = first.usageEventsDisplay.map(eventToRecord);
  const total = Number(first.totalUsageEventsCount) || first.usageEventsDisplay.length;
  const pageCount = Math.min(
    MAX_PAGES_PER_WINDOW,
    Math.max(1, Math.ceil(total / PAGE_SIZE) || 1)
  );

  if (pageCount <= 1 || first.usageEventsDisplay.length === 0) {
    return records;
  }

  const pages = Array.from({ length: pageCount - 1 }, (_, index) => index + 2);
  const rest = await mapPool(pages, EVENT_PAGE_CONCURRENCY, (page) =>
    fetchFilteredEventPage(cookie, startMs, endMs, page)
  );
  for (const payload of rest) {
    for (const event of payload.usageEventsDisplay) {
      records.push(eventToRecord(event));
    }
  }

  return records;
}

async function fetchPeriodUsage(cookie) {
  return cursorFetch(PERIOD_USAGE_URL, cookie, { method: "POST", body: {} });
}

async function fetchUsageSummary(cookie) {
  return cursorFetch(USAGE_SUMMARY_URL, cookie);
}

async function fetchSandUsageStatus(cookie) {
  return cursorFetch(SAND_USAGE_URL, cookie, { method: "POST", body: {} });
}

async function fetchAggregatedUsage(cookie, startIso, endIso) {
  const startMs = Date.parse(startIso);
  const endMs = Date.parse(endIso);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
    throw new Error("时间范围无效");
  }

  let lastError = null;
  for (const teamId of [0, -1]) {
    try {
      const payload = await cursorFetch(AGGREGATED_URL, cookie, {
        method: "POST",
        body: {
          teamId,
          startDate: String(startMs),
          endDate: String(endMs),
        },
      });
      if (Array.isArray(payload?.aggregations)) return payload;
      lastError = new Error("聚合用量接口没有返回模型列表");
    } catch (err) {
      if (err.code === "AUTH_REQUIRED") throw err;
      lastError = err;
    }
  }
  throw lastError || new Error("无法读取聚合用量");
}

async function fetchUsageRecords(cookie, startIso, endIso) {
  if (Date.now() >= billingSkipUntil) {
    try {
      const items = await fetchBillingItems(cookie, startIso, endIso);
      billingSkipUntil = 0;
      return { source: "billing-items", records: items };
    } catch (err) {
      if (err.code === "AUTH_REQUIRED") throw err;
      if (err.code === "SOURCE_UNAVAILABLE") {
        billingSkipUntil = Date.now() + BILLING_SKIP_MS;
      }
    }
  }

  try {
    const records = await fetchFilteredEventRecords(cookie, startIso, endIso);
    return { source: "usage-events", records };
  } catch (err) {
    if (err.code === "AUTH_REQUIRED") throw err;
  }

  const records = await fetchCsvRecords(cookie, startIso, endIso);
  return { source: "usage-csv", records };
}

module.exports = {
  fetchCycle,
  fetchBillingItems,
  fetchUsageRecords,
  fetchFilteredEventRecords,
  fetchPeriodUsage,
  fetchUsageSummary,
  fetchAggregatedUsage,
  fetchSandUsageStatus,
};
