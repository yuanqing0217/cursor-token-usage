"use strict";

const { readTokenCounts } = require("./aggregate");

function productOf(item) {
  const product = String(item?.product || "").trim();
  const model = String(item?.displayExtras?.model || "").trim();
  if (product === "grok-bot" || model.startsWith("grok-bot")) return "grok-bot";
  return product || "cursor";
}

function eventTimeOf(item) {
  const raw = item?.eventTime || item?.timestamp || item?.createdAt || item?.time;
  if (raw == null || raw === "") return null;
  if (typeof raw === "number" && Number.isFinite(raw)) {
    const ms = raw < 1e12 ? raw * 1000 : raw;
    const date = new Date(ms);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? null : date;
}

function pad(value) {
  return String(value).padStart(2, "0");
}

function startOfBucket(date, granularity) {
  if (granularity === "hour") {
    return new Date(date.getFullYear(), date.getMonth(), date.getDate(), date.getHours());
  }
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function nextBucket(date, granularity) {
  const next = new Date(date);
  if (granularity === "hour") next.setHours(next.getHours() + 1);
  else next.setDate(next.getDate() + 1);
  return next;
}

function bucketKey(date, granularity) {
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  if (granularity === "hour") return `${day}T${pad(date.getHours())}`;
  return day;
}

function bucketLabel(date, granularity) {
  if (granularity === "hour") return `${pad(date.getHours())}:00`;
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function chooseGranularity(start, end, preset) {
  if (preset === "today") return "hour";
  const spanMs = end.getTime() - start.getTime();
  if (spanMs <= 2 * 24 * 60 * 60 * 1000) return "hour";
  return "day";
}

function emptyPoint(date, granularity) {
  return {
    key: bucketKey(date, granularity),
    label: bucketLabel(date, granularity),
    start: date.toISOString(),
    cursorTokens: 0,
    grokBotTokens: 0,
    cursorRequests: 0,
    grokBotRequests: 0,
  };
}

function buildTimeline(items, range) {
  const start = new Date(range.start);
  const end = new Date(range.end);
  const granularity = chooseGranularity(start, end, range.preset);
  const points = [];
  const index = new Map();

  for (
    let cursor = startOfBucket(start, granularity);
    cursor <= end;
    cursor = nextBucket(cursor, granularity)
  ) {
    const point = emptyPoint(cursor, granularity);
    index.set(point.key, point);
    points.push(point);
  }

  let skipped = 0;
  for (const item of items || []) {
    const category = String(item?.chargeCategory || "usage");
    if (category === "credit" || category === "adjustment") {
      skipped += 1;
      continue;
    }

    const counts = readTokenCounts(item);
    const time = eventTimeOf(item);
    if (!counts || !time) {
      skipped += 1;
      continue;
    }

    const key = bucketKey(startOfBucket(time, granularity), granularity);
    const point = index.get(key);
    if (!point) {
      skipped += 1;
      continue;
    }

    const product = productOf(item);
    if (product === "grok-bot") {
      point.grokBotTokens += counts.totalTokens;
      point.grokBotRequests += 1;
    } else if (product === "cursor") {
      point.cursorTokens += counts.totalTokens;
      point.cursorRequests += 1;
    }
  }

  return {
    granularity,
    points,
    skipped,
  };
}

module.exports = {
  buildTimeline,
  chooseGranularity,
};
