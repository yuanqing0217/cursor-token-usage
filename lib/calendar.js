"use strict";

const HOSTED_TIME_ZONE = "Asia/Shanghai";

function calendarTimeZone(hosted) {
  const override = String(process.env.USAGE_TIME_ZONE || "").trim();
  if (override) return override;
  return hosted ? HOSTED_TIME_ZONE : null;
}

function pad(value) {
  return String(value).padStart(2, "0");
}

function partsInZone(date, timeZone) {
  if (!timeZone) {
    return {
      year: date.getFullYear(),
      month: date.getMonth() + 1,
      day: date.getDate(),
      hour: date.getHours(),
      minute: date.getMinutes(),
      second: date.getSeconds(),
      ms: date.getMilliseconds(),
    };
  }

  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const mapped = {};
  for (const part of formatter.formatToParts(date)) {
    if (part.type !== "literal") mapped[part.type] = part.value;
  }
  return {
    year: Number(mapped.year),
    month: Number(mapped.month),
    day: Number(mapped.day),
    hour: Number(mapped.hour) % 24,
    minute: Number(mapped.minute),
    second: Number(mapped.second),
    ms: date.getMilliseconds(),
  };
}

function wallTimeToUtc(parts, timeZone) {
  if (!timeZone) {
    return new Date(
      parts.year,
      parts.month - 1,
      parts.day,
      parts.hour || 0,
      parts.minute || 0,
      parts.second || 0,
      parts.ms || 0
    );
  }

  const wanted = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour || 0,
    parts.minute || 0,
    parts.second || 0
  );
  let instant = wanted;
  for (let i = 0; i < 4; i += 1) {
    const got = partsInZone(new Date(instant), timeZone);
    const gotAsUtc = Date.UTC(got.year, got.month - 1, got.day, got.hour, got.minute, got.second);
    const delta = wanted - gotAsUtc;
    if (delta === 0) break;
    instant += delta;
  }
  return new Date(instant + (parts.ms || 0));
}

function startOfDay(date, timeZone) {
  const parts = partsInZone(date, timeZone);
  return wallTimeToUtc(
    { year: parts.year, month: parts.month, day: parts.day, hour: 0, minute: 0, second: 0, ms: 0 },
    timeZone
  );
}

function endOfDay(date, timeZone) {
  const parts = partsInZone(date, timeZone);
  return wallTimeToUtc(
    {
      year: parts.year,
      month: parts.month,
      day: parts.day,
      hour: 23,
      minute: 59,
      second: 59,
      ms: 999,
    },
    timeZone
  );
}

function addCalendarDays(date, days, timeZone) {
  const parts = partsInZone(date, timeZone);
  return wallTimeToUtc(
    {
      year: parts.year,
      month: parts.month,
      day: parts.day + days,
      hour: parts.hour,
      minute: parts.minute,
      second: parts.second,
      ms: parts.ms,
    },
    timeZone
  );
}

function startOfHour(date, timeZone) {
  const parts = partsInZone(date, timeZone);
  return wallTimeToUtc(
    {
      year: parts.year,
      month: parts.month,
      day: parts.day,
      hour: parts.hour,
      minute: 0,
      second: 0,
      ms: 0,
    },
    timeZone
  );
}

function addHours(date, hours, timeZone) {
  if (!timeZone) {
    const next = new Date(date);
    next.setHours(next.getHours() + hours);
    return next;
  }
  return new Date(date.getTime() + hours * 60 * 60 * 1000);
}

function dayKey(date, timeZone) {
  const parts = partsInZone(date, timeZone);
  return `${parts.year}-${pad(parts.month)}-${pad(parts.day)}`;
}

function hourKey(date, timeZone) {
  const parts = partsInZone(date, timeZone);
  return `${dayKey(date, timeZone)}T${pad(parts.hour)}`;
}

function hourLabel(date, timeZone) {
  return `${pad(partsInZone(date, timeZone).hour)}:00`;
}

function dayLabel(date, timeZone) {
  const parts = partsInZone(date, timeZone);
  return `${pad(parts.month)}-${pad(parts.day)}`;
}

module.exports = {
  HOSTED_TIME_ZONE,
  calendarTimeZone,
  partsInZone,
  startOfDay,
  endOfDay,
  addCalendarDays,
  startOfHour,
  addHours,
  dayKey,
  hourKey,
  hourLabel,
  dayLabel,
};
