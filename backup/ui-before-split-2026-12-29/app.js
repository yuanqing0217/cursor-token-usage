const state = {
  range: "today",
  customStart: "",
  customEnd: "",
  authPanelReady: false,
  lastTimeline: null,
  chartWidth: 0,
  chartHeight: 0,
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

function renderAuth(session, error) {
  if (session?.authenticated) {
    const source = session.source === "local" ? "本机 Cursor" : "手动 Cookie";
    els.authStatus.textContent = `已登录 · ${source}`;
    if (!state.authPanelReady) {
      els.authPanel.open = false;
      state.authPanelReady = true;
    }
    return;
  }
  els.authStatus.textContent = error || "尚未登录，请读取本机会话或粘贴 Cookie";
  els.authPanel.open = true;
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

function chartMax(points) {
  return Math.max(
    1,
    ...points.map((point) => Math.max(point.cursorTokens || 0, point.grokBotTokens || 0))
  );
}

function xLabelStep(count, width) {
  const maxLabels = Math.max(4, Math.floor((width || 960) / 72));
  return Math.max(1, Math.ceil(count / maxLabels));
}

function chartSize() {
  const width = Math.max(280, Math.floor(els.chartWrap.clientWidth || 960));
  const height = window.innerWidth <= 720 ? 220 : 260;
  return { width, height };
}

function renderChart(timeline) {
  state.lastTimeline = timeline || null;
  const points = timeline?.points || [];
  const granularity = timeline?.granularity === "hour" ? "hour" : "day";
  els.chartMeta.textContent =
    granularity === "hour" ? "按小时汇总，单位 M" : "按天汇总，单位 M";

  if (!points.length) {
    els.chartWrap.innerHTML = `<p class="muted">这个时间范围内没有可绘制的用量</p>`;
    return;
  }

  const { width, height } = chartSize();
  state.chartWidth = width;
  state.chartHeight = height;
  const pad = { top: 16, right: 16, bottom: 36, left: 52 };
  const innerW = width - pad.left - pad.right;
  const innerH = height - pad.top - pad.bottom;
  const maxValue = chartMax(points);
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
      return `<circle cx="${x}" cy="${yOf(point.cursorTokens || 0).toFixed(1)}" r="3.5" class="chart-dot cursor" data-index="${index}" />
        <circle cx="${x}" cy="${yOf(point.grokBotTokens || 0).toFixed(1)}" r="3.5" class="chart-dot bot" data-index="${index}" />`;
    })
    .join("");

  els.chartWrap.innerHTML = `
    <svg viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" preserveAspectRatio="xMinYMin meet" role="img" aria-label="时间段用量图">
      ${yTicks.join("")}
      <path d="${areaPath("cursorTokens")}" class="chart-area cursor" />
      <path d="${areaPath("grokBotTokens")}" class="chart-area bot" />
      <path d="${linePath("cursorTokens")}" class="chart-line cursor" />
      <path d="${linePath("grokBotTokens")}" class="chart-line bot" />
      ${markers}
      ${xLabels}
      <line class="chart-guide hidden" x1="0" y1="${pad.top}" x2="0" y2="${pad.top + innerH}" />
      <rect class="chart-hit" x="${pad.left}" y="${pad.top}" width="${innerW}" height="${innerH}" />
    </svg>
    <div id="chartTooltip" class="chart-tooltip hidden"></div>
  `;

  const svg = els.chartWrap.querySelector("svg");
  const tooltip = document.getElementById("chartTooltip");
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
    tooltip.innerHTML = `<strong>${escapeHtml(point.label)}</strong>Cursor ${formatTokensM(point.cursorTokens)}<br />Grok Bot ${formatTokensM(point.grokBotTokens)}`;
    const wrapBox = els.chartWrap.getBoundingClientRect();
    const left = Math.min(event.clientX - wrapBox.left + 12, wrapBox.width - 160);
    const top = Math.max(8, event.clientY - wrapBox.top - 48);
    tooltip.style.left = `${left}px`;
    tooltip.style.top = `${top}px`;
  });
  hit.addEventListener("mouseleave", hideHover);
  svg.addEventListener("mouseleave", hideHover);
}

function renderUsage(payload) {
  const usage = payload.usage;
  els.cursorTotal.textContent = formatTokensM(usage.cursor.totals.totalTokens);
  els.cursorMeta.textContent = `${formatNumber(usage.cursor.totals.requests)} 条 Cursor 记录 · 不含 Grok Bot`;
  els.botTotal.textContent = formatTokensM(usage.grokBot.totals.totalTokens);
  els.botMeta.textContent = `${formatNumber(usage.grokBot.totals.requests)} 条 Grok Bot 记录 · 独立统计`;

  const quota = payload.quota || {};
  els.quotaUsed.textContent = formatPoints(quota.total?.usedPercent);
  els.quotaRemain.textContent = formatPoints(quota.total?.remainingPercent);
  els.quotaUsedMeta.textContent = `Cursor Models 已用 ${formatPoints(quota.cursorModels?.usedPercent)} · Other Models 已用 ${formatPoints(quota.otherModels?.usedPercent)}`;
  els.quotaRemainMeta.textContent = `Cursor Models 剩余 ${formatPoints(quota.cursorModels?.remainingPercent)} · Other Models 剩余 ${formatPoints(quota.otherModels?.remainingPercent)}`;
  els.quotaHint.textContent =
    payload.quotaSource === "aggregated-cost"
      ? "表格里的 token 跟随所选时间范围；额度占比始终按当前账期的官网消耗权重计算，不是按 token 数量直接折算。Grok Bot 不计入这项订阅余量。"
      : "当前没能读到模型消耗权重，额度占比暂时无法拆分。订阅已用和剩余仍按官网百分比显示。";
  const sourceLabel =
    payload.source === "billing-items"
      ? "账单明细"
      : payload.source === "usage-csv"
        ? "用量 CSV"
        : payload.source === "usage-events"
          ? "用量事件"
          : "用量数据";
  els.rangeLabel.textContent = `${formatTime(payload.range.start)} 至 ${formatTime(payload.range.end)} · ${sourceLabel}`;

  renderChart(payload.timeline);
  renderRows(els.cursorTable, usage.cursor.models, "这个时间范围内没有 Cursor 用量", false);
  renderRows(els.botTable, usage.grokBot.models, "这个时间范围内没有 Grok Bot 用量", true);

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
  if (!state.lastTimeline) return;
  const { width, height } = chartSize();
  if (!width || (width === state.chartWidth && height === state.chartHeight)) return;
  renderChart(state.lastTimeline);
}

const chartObserver = new ResizeObserver(redrawChartIfNeeded);
chartObserver.observe(els.chartWrap);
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
