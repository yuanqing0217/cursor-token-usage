"use strict";

const { readTokenCounts } = require("./aggregate");
const {
  startOfDay,
  startOfHour,
  addCalendarDays,
  addHours,
  dayKey,
  hourKey,
  hourLabel,
  dayLabel,
} = require("./calendar");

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

function startOfBucket(date, granularity, timeZone) {
  if (granularity === "hour") return startOfHour(date, timeZone);
  return startOfDay(date, timeZone);
}

function nextBucket(date, granularity, timeZone) {
  if (granularity === "hour") return addHours(date, 1, timeZone);
  return addCalendarDays(date, 1, timeZone);
}

function bucketKey(date, granularity, timeZone) {
  if (granularity === "hour") return hourKey(date, timeZone);
  return dayKey(date, timeZone);
}

function bucketLabel(date, granularity, timeZone) {
  if (granularity === "hour") return hourLabel(date, timeZone);
  return dayLabel(date, timeZone);
}

function chooseGranularity(start, end, preset) {
  if (preset === "today") return "hour";
  const spanMs = end.getTime() - start.getTime();
  if (spanMs <= 2 * 24 * 60 * 60 * 1000) return "hour";
  return "day";
}

function emptyPoint(date, granularity, timeZone) {
  return {
    key: bucketKey(date, granularity, timeZone),
    label: bucketLabel(date, granularity, timeZone),
    start: date.toISOString(),
    cursorTokens: 0,
    grokBotTokens: 0,
    cursorRequests: 0,
    grokBotRequests: 0,
  };
}

function buildTimeline(items, range, timeZone) {
  const start = new Date(range.start);
  const end = new Date(range.end);
  const granularity = chooseGranularity(start, end, range.preset);
  const points = [];
  const index = new Map();

  for (
    let cursor = startOfBucket(start, granularity, timeZone);
    cursor <= end;
    cursor = nextBucket(cursor, granularity, timeZone)
  ) {
    const point = emptyPoint(cursor, granularity, timeZone);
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

    const key = bucketKey(startOfBucket(time, granularity, timeZone), granularity, timeZone);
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
