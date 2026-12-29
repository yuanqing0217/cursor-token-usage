"use strict";

const METER_FIELDS = new Map([
  ["prompt-text-tokens", "inputTokens"],
  ["cached-prompt-text-tokens", "cacheReadTokens"],
  ["cache-write-text-tokens", "cacheWriteTokens"],
  ["completion-text-tokens", "outputTokens"],
]);

function normalizeMeterName(name) {
  return String(name || "")
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, "-");
}

function toCount(value) {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) return Math.round(value);
  if (typeof value === "string" && value.trim()) {
    const n = Number(value);
    if (Number.isFinite(n) && n >= 0) return Math.round(n);
  }
  return 0;
}

function emptyBucket(model) {
  return {
    model,
    inputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    requests: 0,
  };
}

function addCounts(bucket, counts) {
  bucket.inputTokens += counts.inputTokens;
  bucket.cacheReadTokens += counts.cacheReadTokens;
  bucket.cacheWriteTokens += counts.cacheWriteTokens;
  bucket.outputTokens += counts.outputTokens;
  bucket.totalTokens += counts.totalTokens;
  bucket.requests += 1;
}

function readTokenCounts(item) {
  const counts = {
    inputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
  };

  const usage = item?.usage && typeof item.usage === "object" ? item.usage : {};
  let meters = 0;
  for (const [name, value] of Object.entries(usage)) {
    const field = METER_FIELDS.get(normalizeMeterName(name));
    if (!field) continue;
    counts[field] += toCount(value);
    meters += 1;
  }

  const meterSum =
    counts.inputTokens + counts.cacheReadTokens + counts.cacheWriteTokens + counts.outputTokens;
  const reportedTotal = item?.totalTokens != null ? toCount(item.totalTokens) : null;

  if (reportedTotal != null) {
    counts.totalTokens = reportedTotal;
  } else {
    counts.totalTokens = meterSum;
  }

  if (meters === 0 && reportedTotal == null) return null;
  return counts;
}

function modelOf(item, product) {
  const model = String(item?.displayExtras?.model || "").trim();
  if (model) return model;
  if (product === "grok-bot") return "grok-bot";
  return "unknown";
}

function productOf(item) {
  const product = String(item?.product || "").trim();
  const model = String(item?.displayExtras?.model || "").trim();
  if (product === "grok-bot" || model.startsWith("grok-bot")) return "grok-bot";
  return product || "cursor";
}

function finalizeRows(map, totalTokens) {
  return [...map.values()]
    .map((row) => ({
      ...row,
      share: totalTokens > 0 ? row.totalTokens / totalTokens : 0,
    }))
    .sort((a, b) => b.totalTokens - a.totalTokens || a.model.localeCompare(b.model));
}

function aggregateBillingItems(items) {
  const cursorModels = new Map();
  const grokBotModels = new Map();
  const otherProducts = new Map();

  const cursorTotal = emptyBucket("cursor");
  const grokBotTotal = emptyBucket("grok-bot");
  let skipped = 0;

  for (const item of items || []) {
    const category = String(item?.chargeCategory || "usage");
    if (category === "credit" || category === "adjustment") {
      skipped += 1;
      continue;
    }

    const counts = readTokenCounts(item);
    if (!counts) {
      skipped += 1;
      continue;
    }

    const product = productOf(item);
    const model = modelOf(item, product);

    if (product === "grok-bot") {
      if (!grokBotModels.has(model)) grokBotModels.set(model, emptyBucket(model));
      addCounts(grokBotModels.get(model), counts);
      addCounts(grokBotTotal, counts);
      continue;
    }

    if (product === "cursor") {
      if (!cursorModels.has(model)) cursorModels.set(model, emptyBucket(model));
      addCounts(cursorModels.get(model), counts);
      addCounts(cursorTotal, counts);
      continue;
    }

    if (!otherProducts.has(product)) {
      otherProducts.set(product, {
        product,
        totalTokens: 0,
        requests: 0,
        models: new Map(),
      });
    }
    const group = otherProducts.get(product);
    group.totalTokens += counts.totalTokens;
    group.requests += 1;
    if (!group.models.has(model)) group.models.set(model, emptyBucket(model));
    addCounts(group.models.get(model), counts);
  }

  return {
    cursor: {
      totals: cursorTotal,
      models: finalizeRows(cursorModels, cursorTotal.totalTokens),
    },
    grokBot: {
      totals: grokBotTotal,
      models: finalizeRows(grokBotModels, grokBotTotal.totalTokens),
    },
    otherProducts: [...otherProducts.values()].map((group) => ({
      product: group.product,
      totalTokens: group.totalTokens,
      requests: group.requests,
      models: finalizeRows(group.models, group.totalTokens),
    })),
    skipped,
    itemCount: Array.isArray(items) ? items.length : 0,
  };
}

module.exports = {
  aggregateBillingItems,
  normalizeMeterName,
  readTokenCounts,
};
