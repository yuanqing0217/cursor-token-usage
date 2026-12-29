"use strict";

function toNumber(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function clampPercent(value) {
  if (!Number.isFinite(value)) return null;
  return Math.max(0, Math.min(100, value));
}

function remainingOf(used) {
  if (!Number.isFinite(used)) return null;
  return Math.max(0, 100 - used);
}

function canonicalModel(model) {
  const name = String(model || "").trim();
  if (name === "auto") return "default";
  return name;
}

function poolOf(model, autoBucket) {
  const name = canonicalModel(model);
  if (autoBucket.has(name) || autoBucket.has(model)) return "cursorModels";
  if (
    name === "default" ||
    name.startsWith("composer") ||
    name.startsWith("grok-") ||
    name.startsWith("cursor-grok-")
  ) {
    return "cursorModels";
  }
  return "otherModels";
}

function readQuota(period, summary) {
  const planUsage = period?.planUsage || {};
  const plan = summary?.individualUsage?.plan || {};
  const cursorModelsUsed = clampPercent(
    toNumber(planUsage.autoPercentUsed ?? plan.autoPercentUsed)
  );
  const otherModelsUsed = clampPercent(
    toNumber(planUsage.apiPercentUsed ?? plan.apiPercentUsed)
  );
  const totalUsed = clampPercent(
    toNumber(planUsage.totalPercentUsed ?? plan.totalPercentUsed)
  );

  return {
    cursorModels: {
      usedPercent: cursorModelsUsed,
      remainingPercent: remainingOf(cursorModelsUsed),
    },
    otherModels: {
      usedPercent: otherModelsUsed,
      remainingPercent: remainingOf(otherModelsUsed),
    },
    total: {
      usedPercent: totalUsed,
      remainingPercent: remainingOf(totalUsed),
    },
    autoBucketModels: Array.isArray(period?.autoBucketModels) ? period.autoBucketModels : [],
  };
}

function isGrokBotModel(model) {
  return String(model || "").startsWith("grok-bot");
}

function costMapFromAggregations(aggregations) {
  const costs = new Map();
  for (const row of aggregations || []) {
    const model = canonicalModel(row.modelIntent || row.model);
    if (!model || isGrokBotModel(model)) continue;
    const prev = costs.get(model) || 0;
    costs.set(model, prev + toNumber(row.totalCents));
  }
  return costs;
}

function allocateQuota(models, quota, aggregations) {
  const autoBucket = new Set((quota.autoBucketModels || []).map(canonicalModel));
  const costs = costMapFromAggregations(aggregations);
  const poolCosts = { cursorModels: 0, otherModels: 0 };

  for (const [model, costCents] of costs.entries()) {
    poolCosts[poolOf(model, autoBucket)] += costCents;
  }

  const rows = (models || []).map((row) => {
    const pool = poolOf(row.model, autoBucket);
    const costCents = costs.get(canonicalModel(row.model)) || 0;
    return { ...row, pool, costCents };
  });

  const totalCost = poolCosts.cursorModels + poolCosts.otherModels;
  const totalUsed = quota.total.usedPercent;
  const totalRemaining = quota.total.remainingPercent;

  return rows.map((row) => {
    const poolUsed = quota[row.pool]?.usedPercent;
    const poolRemaining = quota[row.pool]?.remainingPercent;
    const poolCost = poolCosts[row.pool];
    const poolShare = poolCost > 0 ? row.costCents / poolCost : 0;
    const quotaOfPool = Number.isFinite(poolUsed) ? poolShare * poolUsed : null;
    const quotaOfTotal =
      totalCost > 0 && Number.isFinite(totalUsed) ? (row.costCents / totalCost) * totalUsed : null;
    const shareOfPoolRemaining =
      Number.isFinite(quotaOfPool) && poolRemaining > 0 ? quotaOfPool / poolRemaining : null;
    const shareOfTotalRemaining =
      Number.isFinite(quotaOfTotal) && totalRemaining > 0 ? quotaOfTotal / totalRemaining : null;

    return {
      ...row,
      quotaOfPool,
      quotaOfTotal,
      shareOfPoolRemaining,
      shareOfTotalRemaining,
    };
  });
}

module.exports = {
  readQuota,
  allocateQuota,
  canonicalModel,
};
