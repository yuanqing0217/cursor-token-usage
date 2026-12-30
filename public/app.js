const state = {
  range: "today",
  customStart: "",
  customEnd: "",
  authPanelReady: false,
  lastTimeline: null,
  lastBotTimeline: null,
  chartWidth: 0,
  chartHeight: 0,
  botChartWidth: 0,
  botChartHeight: 0,
};

const els = {
  authPanel: document.getElementById("authPanel"),
  authStatus: document.getElementById("authStatus"),
  cookieInput: document.getElementById("cookieInput"),
  refreshBtn: document.getElementById("refreshBtn"),
  localAuthBtn: document.getElementById("localAuthBtn"),
  clearAuthBtn: document.getElementById("clearAuthBtn"),
  saveCookieBtn: document.getElementById("saveCookieBtn"),
  rangeLabel: document.getElementById("rangeLabel"),
  customRange: document.getElementById("customRange"),
  customStart: document.getElementById("customStart"),
  customEnd: document.getElementById("customEnd"),
  applyCustomBtn: document.getElementById("applyCustomBtn"),
  errorBox: document.getElementById("errorBox"),
  loadingBox: document.getElementById("loadingBox"),
  cursorTotal: document.getElementById("cursorTotal"),
  cursorMeta: document.getElementById("cursorMeta"),
  botTotal: document.getElementById("botTotal"),
  botMeta: document.getElementById("botMeta"),
  quotaUsed: document.getElementById("quotaUsed"),
  quotaUsedMeta: document.getElementById("quotaUsedMeta"),
  quotaRemain: document.getElementById("quotaRemain"),
  quotaRemainMeta: document.getElementById("quotaRemainMeta"),
  quotaHint: document.getElementById("quotaHint"),
  chartMeta: document.getElementById("chartMeta"),
  chartWrap: document.getElementById("chartWrap"),
  cursorTable: document.getElementById("cursorTable"),
  botRangeLabel: document.getElementById("botRangeLabel"),
  botTotal: document.getElementById("botTotal"),
  botMeta: document.getElementById("botMeta"),
  botUsed: document.getElementById("botUsed"),
  botUsedMeta: document.getElementById("botUsedMeta"),
  botRemain: document.getElementById("botRemain"),
  botRemainMeta: document.getElementById("botRemainMeta"),
  botReset: document.getElementById("botReset"),
  botResetMeta: document.getElementById("botResetMeta"),
  botHint: document.getElementById("botHint"),
  botChartMeta: document.getElementById("botChartMeta"),
  botChartWrap: document.getElementById("botChartWrap"),
  botTable: document.getElementById("botTable"),
  otherPanel: document.getElementById("otherPanel"),
  otherList: document.getElementById("otherList"),
};

function formatNumber(value) {
  return new Intl.NumberFormat("zh-CN").format(value || 0);
}

function formatTokensM(value) {
  const n = Number(value) || 0;
  if (n === 0) return "0M";
  const millions = n / 1_000_000;
  const abs = Math.abs(millions);
  const digits = abs >= 1 ? 2 : abs >= 0.01 ? 3 : 4;
  return `${millions.toFixed(digits)}M`;
}

function formatPercent(share) {
  return `${((share || 0) * 100).toFixed(1)}%`;
}

function formatPoints(value) {
  if (!Number.isFinite(value)) return "—";
  return `${value.toFixed(1)}%`;
}

function formatTime(iso) {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString("zh-CN", { hour12: false });
}

function toLocalDateValue(date) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function setActiveRange(range) {
  document.querySelectorAll("[data-range]").forEach((item) => {
    item.classList.toggle("active", item.dataset.range === range);
  });
  els.customRange.classList.toggle("hidden", range !== "custom");
}

function showError(message) {
  els.errorBox.textContent = message || "";
  els.errorBox.classList.toggle("hidden", !message);
}

function setLoading(loading) {
  els.loadingBox.classList.toggle("hidden", !loading);
  els.refreshBtn.disabled = loading;
}

async function api(path, options) {
  const response = await fetch(path, options);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.error || `请求失败（HTTP ${response.status}）`);
    error.status = response.status;
    error.code = data.code;
    throw error;
  }
  return data;
}

function sourceLabel(source) {
  if (source === "local") return "本机 Cursor";
  if (source === "secret") return "线上密钥";
  return "手动 Cookie";
}

function renderAuth(session, error) {
  const hosted = Boolean(session?.hosted);
  els.authPanel.classList.toggle("hidden", hosted);
  if (session?.authenticated) {
    els.authStatus.textContent = `已登录 · ${sourceLabel(session.source)}`;
    if (!state.authPanelReady) {
      els.authPanel.open = false;
      state.authPanelReady = true;
    }
    return;
  }
  els.authStatus.textContent = error || (hosted
    ? "线上环境未配置会话密钥"
    : "尚未登录，请读取本机会话或粘贴 Cookie");
  els.authPanel.open = !hosted;
  state.authPanelReady = false;
}

function renderRows(tbody, rows, emptyText, bot) {
  const visibleRows = rows.filter((row) => (row.totalTokens || 0) > 0);
  const colspan = bot ? 7 : 9;
  if (!visibleRows.length) {
    tbody.innerHTML = `<tr><td colspan="${colspan}" class="muted">${emptyText}</td></tr>`;
    return;
  }

  tbody.innerHTML = visibleRows
    .map((row) => {
      const width = Math.max(0, Math.min(100, (row.share || 0) * 100));
      const quotaCells = bot
        ? ""
        : `<td>${formatPoints(row.quotaOfTotal)}</td>
        <td>
          <div class="share">
            <span>${Number.isFinite(row.shareOfTotalRemaining) ? formatPercent(row.shareOfTotalRemaining) : "—"}</span>
            <div class="bar"><span style="width:${Math.max(0, Math.min(100, (row.shareOfTotalRemaining || 0) * 100))}%"></span></div>
          </div>
        </td>`;
      return `<tr>
        <td>${escapeHtml(row.model)}</td>
        <td>${formatTokensM(row.inputTokens)}</td>
        <td>${formatTokensM(row.cacheReadTokens)}</td>
        <td>${formatTokensM(row.cacheWriteTokens)}</td>
        <td>${formatTokensM(row.outputTokens)}</td>
        <td>${formatTokensM(row.totalTokens)}</td>
        <td>
          <div class="share">
            <span>${formatPercent(row.share)}</span>
            <div class="bar ${bot ? "bot-bar" : ""}"><span style="width:${width}%"></span></div>
          </div>
        </td>
        ${quotaCells}
      </tr>`;
    })
    .join("");
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function chartMax(points, keys) {
  return Math.max(
    1,
    ...points.map((point) => Math.max(...keys.map((key) => point[key] || 0)))
  );
}

function xLabelStep(count, width) {
  const maxLabels = Math.max(4, Math.floor((width || 960) / 72));
  return Math.max(1, Math.ceil(count / maxLabels));
}

function chartSize(wrap) {
  const width = Math.max(280, Math.floor(wrap.clientWidth || 960));
  const height = window.innerWidth <= 720 ? 220 : 260;
  return { width, height };
}

function renderChart(timeline, options) {
  const wrap = options.wrap;
  const meta = options.meta;
  const series = options.series;
  const emptyText = options.emptyText || "这个时间范围内没有可绘制的用量";
  const tooltipId = options.tooltipId;
  const points = timeline?.points || [];
  const granularity = timeline?.granularity === "hour" ? "hour" : "day";
  meta.textContent = granularity === "hour" ? "按小时汇总，单位 M" : "按天汇总，单位 M";

  if (!points.length) {
    wrap.innerHTML = `<p class="muted">${emptyText}</p>`;
    return;
  }

  const { width, height } = chartSize(wrap);
  options.onSize(width, height);
  const pad = { top: 16, right: 16, bottom: 36, left: 52 };
  const innerW = width - pad.left - pad.right;
  const innerH = height - pad.top - pad.bottom;
  const maxValue = chartMax(
    points,
    series.map((item) => item.key)
  );
  const step = points.length > 1 ? innerW / (points.length - 1) : innerW;
  const xOf = (index) => pad.left + (points.length > 1 ? index * step : innerW / 2);
  const yOf = (value) => pad.top + innerH - (value / maxValue) * innerH;

  const linePath = (key) =>
    points
      .map((point, index) => `${index === 0 ? "M" : "L"}${xOf(index).toFixed(1)},${yOf(point[key] || 0).toFixed(1)}`)
      .join(" ");

  const areaPath = (key) => {
    const line = points
      .map((point, index) => `${xOf(index).toFixed(1)},${yOf(point[key] || 0).toFixed(1)}`)
      .join(" L");
    const lastX = xOf(points.length - 1).toFixed(1);
    const firstX = xOf(0).toFixed(1);
    const baseY = (pad.top + innerH).toFixed(1);
    return `M${firstX},${baseY} L${line} L${lastX},${baseY} Z`;
  };

  const seriesMarkup = series
    .map(
      (item) => `<path d="${areaPath(item.key)}" class="chart-area ${item.className}" />
      <path d="${linePath(item.key)}" class="chart-line ${item.className}" />`
    )
    .join("");

  const yTicks = [0, 0.5, 1].map((ratio) => {
    const value = maxValue * ratio;
    const y = yOf(value);
    return `<line x1="${pad.left}" y1="${y}" x2="${width - pad.right}" y2="${y}" class="chart-grid" />
      <text x="${pad.left - 8}" y="${y + 4}" class="chart-axis" text-anchor="end">${formatTokensM(value)}</text>`;
  });

  const labelStep = xLabelStep(points.length, width);
  const lastIndex = points.length - 1;
  const showLastLabel = lastIndex % labelStep === 0 || lastIndex % labelStep >= Math.ceil(labelStep / 2);
  const xLabels = points
    .map((point, index) => {
      const show = index % labelStep === 0 || (index === lastIndex && showLastLabel);
      if (!show) return "";
      return `<text x="${xOf(index)}" y="${height - 12}" class="chart-axis" text-anchor="middle">${escapeHtml(point.label)}</text>`;
    })
    .join("");

  const markers = points
    .map((point, index) => {
      const x = xOf(index).toFixed(1);
      return series
        .map(
          (item) =>
            `<circle cx="${x}" cy="${yOf(point[item.key] || 0).toFixed(1)}" r="3.5" class="chart-dot ${item.className}" data-index="${index}" />`
        )
        .join("");
    })
    .join("");

  wrap.innerHTML = `
    <svg viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" preserveAspectRatio="xMinYMin meet" role="img" aria-label="${escapeHtml(options.ariaLabel || "时间段用量图")}">
      ${yTicks.join("")}
      ${seriesMarkup}
      ${markers}
      ${xLabels}
      <line class="chart-guide hidden" x1="0" y1="${pad.top}" x2="0" y2="${pad.top + innerH}" />
      <rect class="chart-hit" x="${pad.left}" y="${pad.top}" width="${innerW}" height="${innerH}" />
    </svg>
    <div id="${tooltipId}" class="chart-tooltip hidden"></div>
  `;

  const svg = wrap.querySelector("svg");
  const tooltip = document.getElementById(tooltipId);
  const guide = svg.querySelector(".chart-guide");
  const hit = svg.querySelector(".chart-hit");

  const hideHover = () => {
    tooltip.classList.add("hidden");
    guide.classList.add("hidden");
    svg.querySelectorAll(".chart-dot.active").forEach((dot) => dot.classList.remove("active"));
  };

  const nearestIndex = (svgX) => {
    if (points.length === 1) return 0;
    const raw = (svgX - pad.left) / step;
    return Math.max(0, Math.min(points.length - 1, Math.round(raw)));
  };

  hit.addEventListener("mousemove", (event) => {
    const svgBox = svg.getBoundingClientRect();
    const svgX = ((event.clientX - svgBox.left) / svgBox.width) * width;
    const index = nearestIndex(svgX);
    const point = points[index];
    if (!point) return;

    const x = xOf(index);
    guide.classList.remove("hidden");
    guide.setAttribute("x1", String(x));
    guide.setAttribute("x2", String(x));
    svg.querySelectorAll(".chart-dot").forEach((dot) => {
      dot.classList.toggle("active", Number(dot.dataset.index) === index);
    });

    tooltip.classList.remove("hidden");
    tooltip.innerHTML = `<strong>${escapeHtml(point.label)}</strong>${series
      .map((item) => `${escapeHtml(item.label)} ${formatTokensM(point[item.key])}`)
      .join("<br />")}`;
    const wrapBox = wrap.getBoundingClientRect();
    const left = Math.min(event.clientX - wrapBox.left + 12, wrapBox.width - 160);
    const top = Math.max(8, event.clientY - wrapBox.top - 48);
    tooltip.style.left = `${left}px`;
    tooltip.style.top = `${top}px`;
  });
  hit.addEventListener("mouseleave", hideHover);
  svg.addEventListener("mouseleave", hideHover);
}

function sourceLabelOf(source) {
  if (source === "billing-items") return "账单明细";
  if (source === "usage-csv") return "用量 CSV";
  if (source === "usage-events") return "用量事件";
  return "用量数据";
}

function renderCursorChart(timeline) {
  state.lastTimeline = timeline || null;
  renderChart(timeline, {
    wrap: els.chartWrap,
    meta: els.chartMeta,
    tooltipId: "chartTooltip",
    ariaLabel: "Cursor 时间段用量图",
    series: [{ key: "cursorTokens", className: "cursor", label: "Cursor" }],
    onSize(width, height) {
      state.chartWidth = width;
      state.chartHeight = height;
    },
  });
}

function renderBotChart(timeline) {
  state.lastBotTimeline = timeline || null;
  renderChart(timeline, {
    wrap: els.botChartWrap,
    meta: els.botChartMeta,
    tooltipId: "botChartTooltip",
    ariaLabel: "Grok Bot 本周时间段用量图",
    emptyText: "当前 Bot 周周期里没有可绘制的用量",
    series: [{ key: "grokBotTokens", className: "bot", label: "Grok Bot" }],
    onSize(width, height) {
      state.botChartWidth = width;
      state.botChartHeight = height;
    },
  });
}

function renderBotCycle(payload) {
  const botCycle = payload.botCycle || {};
  const botUsage = payload.botUsage;
  if (botCycle.error || !botUsage) {
    els.botTotal.textContent = "—";
    els.botUsed.textContent = "—";
    els.botRemain.textContent = "—";
    els.botReset.textContent = "—";
    els.botMeta.textContent = botCycle.error || "暂时读不到 Bot 周周期用量";
    els.botRangeLabel.textContent = "周周期暂不可用";
    els.botHint.textContent = botCycle.error || "Grok Bot 周周期用量暂时无法读取。";
    renderBotChart(null);
    renderRows(els.botTable, [], "当前读不到 Grok Bot 周周期用量", true);
    return;
  }

  els.botTotal.textContent = formatTokensM(botUsage.totals.totalTokens);
  els.botMeta.textContent = `${formatNumber(botUsage.totals.requests)} 条 Grok Bot 记录 · 当前周周期`;
  els.botUsed.textContent = formatPoints(botCycle.usedPercent);
  els.botRemain.textContent = formatPoints(botCycle.remainingPercent);
  els.botUsedMeta.textContent = botCycle.planLabel ? `${botCycle.planLabel} · 官网周额度` : "官网周额度百分比";
  els.botRemainMeta.textContent = botCycle.hasAvailableUsage ? "本周仍可继续使用" : "本周额度已用完";
  els.botReset.textContent = formatTime(botCycle.resetAt);
  els.botResetMeta.textContent = `本周从 ${formatTime(botCycle.start)} 开始`;
  els.botRangeLabel.textContent = `${formatTime(botCycle.range?.start || botCycle.start)} 至 ${formatTime(botCycle.range?.end)} · ${sourceLabelOf(botCycle.source)}`;
  els.botHint.textContent = botCycle.holidayDoubleUsage
    ? "Grok Bot 的周期和 Cursor 订阅账期分开计算，一周更新一次。这里的 token 和百分比都按当前 Bot 周周期统计。当前处于节日双倍用量期间。"
    : "Grok Bot 的周期和 Cursor 订阅账期分开计算，一周更新一次。这里的 token 和百分比都按当前 Bot 周周期统计。";

  renderBotChart(payload.botTimeline);
  renderRows(els.botTable, botUsage.models, "当前 Bot 周周期里没有用量", true);
}

function renderUsage(payload) {
  const usage = payload.usage;
  els.cursorTotal.textContent = formatTokensM(usage.cursor.totals.totalTokens);
  els.cursorMeta.textContent = `${formatNumber(usage.cursor.totals.requests)} 条 Cursor 记录 · 不含 Grok Bot`;

  const quota = payload.quota || {};
  els.quotaUsed.textContent = formatPoints(quota.total?.usedPercent);
  els.quotaRemain.textContent = formatPoints(quota.total?.remainingPercent);
  els.quotaUsedMeta.textContent = `Cursor Models 已用 ${formatPoints(quota.cursorModels?.usedPercent)} · Other Models 已用 ${formatPoints(quota.otherModels?.usedPercent)}`;
  els.quotaRemainMeta.textContent = `Cursor Models 剩余 ${formatPoints(quota.cursorModels?.remainingPercent)} · Other Models 剩余 ${formatPoints(quota.otherModels?.remainingPercent)}`;
  els.quotaHint.textContent =
    payload.quotaSource === "aggregated-cost"
      ? "表格里的 token 跟随所选时间范围；额度占比始终按当前账期的官网消耗权重计算，不是按 token 数量直接折算。Grok Bot 不计入这项订阅余量。"
      : "当前没能读到模型消耗权重，额度占比暂时无法拆分。订阅已用和剩余仍按官网百分比显示。";
  const zoneLabel = payload.range?.timeZone === "Asia/Shanghai" ? "UTC+8" : payload.range?.timeZone;
  els.rangeLabel.textContent = `${formatTime(payload.range.start)} 至 ${formatTime(payload.range.end)} · ${sourceLabelOf(payload.source)}${zoneLabel ? ` · ${zoneLabel}` : ""}`;

  renderCursorChart(payload.timeline);
  renderRows(els.cursorTable, usage.cursor.models, "这个时间范围内没有 Cursor 用量", false);
  renderBotCycle(payload);

  const others = usage.otherProducts || [];
  els.otherPanel.classList.toggle("hidden", others.length === 0);
  els.otherList.innerHTML = others
    .map(
      (group) =>
        `<p><strong>${escapeHtml(group.product)}</strong> · ${formatTokensM(group.totalTokens)} · ${formatNumber(group.requests)} 条</p>`
    )
    .join("");
}

function usageQuery(fresh) {
  const params = new URLSearchParams({ range: state.range });
  if (state.range === "custom") {
    params.set("start", state.customStart);
    params.set("end", state.customEnd);
  }
  if (fresh) params.set("fresh", "1");
  return `/api/usage?${params.toString()}`;
}

async function loadUsage(fresh = false) {
  showError("");
  setLoading(true);
  try {
    const payload = await api(usageQuery(fresh));
    renderAuth(payload.session);
    renderUsage(payload);
  } catch (err) {
    if (err.code === "AUTH_REQUIRED" || err.status === 401) {
      renderAuth(null, err.message);
    }
    showError(err.message);
  } finally {
    setLoading(false);
  }
}

async function refreshSession() {
  const session = await api("/api/session");
  renderAuth(session, session.error);
  return session;
}

function defaultCustomDates() {
  const now = new Date();
  const weekAgo = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6);
  els.customStart.value = toLocalDateValue(weekAgo);
  els.customEnd.value = toLocalDateValue(now);
}

function applyCustomRange() {
  state.customStart = els.customStart.value;
  state.customEnd = els.customEnd.value;
  if (!state.customStart || !state.customEnd) {
    showError("请选择自定义开始和结束日期");
    return;
  }
  if (state.customEnd < state.customStart) {
    showError("结束日期不能早于开始日期");
    return;
  }
  state.range = "custom";
  setActiveRange("custom");
  loadUsage();
}

document.querySelectorAll("[data-range]").forEach((button) => {
  button.addEventListener("click", () => {
    state.range = button.dataset.range;
    setActiveRange(state.range);
    if (state.range === "custom") {
      if (!els.customStart.value || !els.customEnd.value || els.customEnd.value < els.customStart.value) {
        defaultCustomDates();
      }
      applyCustomRange();
      return;
    }
    loadUsage();
  });
});

els.applyCustomBtn.addEventListener("click", applyCustomRange);
els.customStart.addEventListener("change", () => {
  if (state.range === "custom") applyCustomRange();
});
els.customEnd.addEventListener("change", () => {
  if (state.range === "custom") applyCustomRange();
});

els.refreshBtn.addEventListener("click", () => loadUsage(true));

els.localAuthBtn.addEventListener("click", async () => {
  showError("");
  try {
    const session = await api("/api/session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "local" }),
    });
    renderAuth(session);
    await loadUsage();
  } catch (err) {
    showError(err.message);
  }
});

els.saveCookieBtn.addEventListener("click", async () => {
  showError("");
  try {
    const session = await api("/api/session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cookie: els.cookieInput.value }),
    });
    els.cookieInput.value = "";
    renderAuth(session);
    await loadUsage();
  } catch (err) {
    showError(err.message);
  }
});

els.clearAuthBtn.addEventListener("click", async () => {
  await api("/api/session", { method: "DELETE" });
  renderAuth(null, "已清除保存的会话");
});

els.authStatus.addEventListener("click", () => {
  els.authPanel.open = !els.authPanel.open;
});

defaultCustomDates();
state.customStart = els.customStart.value;
state.customEnd = els.customEnd.value;
setActiveRange(state.range);

function redrawChartIfNeeded() {
  if (state.lastTimeline) {
    const { width, height } = chartSize(els.chartWrap);
    if (width && (width !== state.chartWidth || height !== state.chartHeight)) {
      renderCursorChart(state.lastTimeline);
    }
  }
  if (state.lastBotTimeline) {
    const { width, height } = chartSize(els.botChartWrap);
    if (width && (width !== state.botChartWidth || height !== state.botChartHeight)) {
      renderBotChart(state.lastBotTimeline);
    }
  }
}

const chartObserver = new ResizeObserver(redrawChartIfNeeded);
chartObserver.observe(els.chartWrap);
chartObserver.observe(els.botChartWrap);
window.addEventListener("resize", redrawChartIfNeeded);

refreshSession()
  .then((session) => {
    if (session.authenticated) return loadUsage();
    return null;
  })
  .catch((err) => {
    renderAuth(null, err.message);
    showError(err.message);
  });
