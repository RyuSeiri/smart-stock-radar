const STORAGE_KEY = "smart-stock-radar-v1";
const DEFAULT_STATE = {
  apiKey: "",
  refreshInterval: 120,
  strongThreshold: 3.5,
  minVolume: 1000000,
  watchlist: [
    { symbol: "NVDA", note: "AI 龙头" },
    { symbol: "AAPL", note: "大盘风向" },
    { symbol: "TSLA", note: "高波动" }
  ],
  alertsEnabled: false
};

const els = {
  settingsForm: document.getElementById("settingsForm"),
  watchForm: document.getElementById("watchForm"),
  apiKeyInput: document.getElementById("apiKeyInput"),
  refreshIntervalInput: document.getElementById("refreshIntervalInput"),
  strongThresholdInput: document.getElementById("strongThresholdInput"),
  minVolumeInput: document.getElementById("minVolumeInput"),
  symbolInput: document.getElementById("symbolInput"),
  noteInput: document.getElementById("noteInput"),
  refreshBtn: document.getElementById("refreshBtn"),
  notifyBtn: document.getElementById("notifyBtn"),
  watchTags: document.getElementById("watchTags"),
  watchCount: document.getElementById("watchCount"),
  strongCount: document.getElementById("strongCount"),
  lastUpdated: document.getElementById("lastUpdated"),
  stockGrid: document.getElementById("stockGrid"),
  marketStatus: document.getElementById("marketStatus"),
  refreshState: document.getElementById("refreshState"),
  activityLog: document.getElementById("activityLog"),
  cardTemplate: document.getElementById("stockCardTemplate")
};

let state = loadState();
let refreshTimer = null;
let lastAlerts = new Map();
let isRefreshing = false;
let queuedRefresh = false;

hydrateForm();
renderWatchlist();
renderStocks([]);
renderLog("系统已就绪，先保存 API Key 再开始实时监控。");
updateMetrics([]);
setupEvents();
startAutoRefresh();
refreshQuotes();

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return { ...DEFAULT_STATE };
    }
    const saved = JSON.parse(raw);
    return {
      ...DEFAULT_STATE,
      ...saved,
      watchlist: Array.isArray(saved.watchlist) ? saved.watchlist : DEFAULT_STATE.watchlist
    };
  } catch (error) {
    return { ...DEFAULT_STATE };
  }
}

function saveState() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
}

function hydrateForm() {
  els.apiKeyInput.value = state.apiKey;
  els.refreshIntervalInput.value = state.refreshInterval;
  els.strongThresholdInput.value = state.strongThreshold;
  els.minVolumeInput.value = state.minVolume;
  els.notifyBtn.textContent = state.alertsEnabled ? "通知已开启" : "开启通知";
}

function setupEvents() {
  els.settingsForm.addEventListener("submit", (event) => {
    event.preventDefault();
    state.apiKey = els.apiKeyInput.value.trim();
    state.refreshInterval = clampNumber(els.refreshIntervalInput.value, 60, 900, 120);
    state.strongThreshold = clampNumber(els.strongThresholdInput.value, 0.5, 20, 3.5);
    state.minVolume = clampNumber(els.minVolumeInput.value, 0, Number.MAX_SAFE_INTEGER, 1000000);
    saveState();
    hydrateForm();
    renderLog("设置已保存。");
    startAutoRefresh();
    refreshQuotes();
  });

  els.watchForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const symbol = els.symbolInput.value.trim().toUpperCase();
    const note = els.noteInput.value.trim();

    if (!symbol) {
      return;
    }

    if (state.watchlist.some((item) => item.symbol === symbol)) {
      renderLog(`${symbol} 已在监控池中。`);
      return;
    }

    state.watchlist = [...state.watchlist, { symbol, note }];
    saveState();
    renderWatchlist();
    renderLog(`已加入监控: ${symbol}${note ? ` (${note})` : ""}`);
    els.watchForm.reset();
    refreshQuotes();
  });

  els.refreshBtn.addEventListener("click", () => {
    refreshQuotes();
  });

  els.notifyBtn.addEventListener("click", async () => {
    if (!("Notification" in window)) {
      renderLog("当前浏览器不支持桌面通知。");
      return;
    }

    const permission = await Notification.requestPermission();
    state.alertsEnabled = permission === "granted";
    saveState();
    hydrateForm();
    renderLog(state.alertsEnabled ? "桌面通知已开启。" : "桌面通知未授权。");
  });
}

function startAutoRefresh() {
  if (refreshTimer) {
    clearTimeout(refreshTimer);
  }

  if (!state.apiKey || !state.watchlist.length) {
    refreshTimer = null;
    return;
  }

  refreshTimer = window.setTimeout(() => {
    refreshQuotes({ source: "auto" });
  }, state.refreshInterval * 1000);
}

function renderWatchlist() {
  els.watchTags.innerHTML = "";
  els.watchCount.textContent = String(state.watchlist.length);

  state.watchlist.forEach((item) => {
    const tag = document.createElement("div");
    tag.className = "watch-tag";
    tag.innerHTML = `
      <span>${escapeHtml(item.symbol)}${item.note ? ` · ${escapeHtml(item.note)}` : ""}</span>
      <button type="button" data-symbol="${escapeHtml(item.symbol)}">×</button>
    `;
    tag.querySelector("button").addEventListener("click", () => removeSymbol(item.symbol));
    els.watchTags.appendChild(tag);
  });
}

function removeSymbol(symbol) {
  state.watchlist = state.watchlist.filter((item) => item.symbol !== symbol);
  saveState();
  renderWatchlist();
  renderLog(`已移除监控: ${symbol}`);
  refreshQuotes();
}

async function refreshQuotes(options = {}) {
  const source = options.source ?? "manual";

  if (isRefreshing) {
    if (source !== "auto") {
      queuedRefresh = true;
      els.refreshState.textContent = "当前刷新未结束，已排队";
    }
    return;
  }

  if (refreshTimer) {
    clearTimeout(refreshTimer);
    refreshTimer = null;
  }

  isRefreshing = true;

  if (!state.watchlist.length) {
    renderStocks([]);
    updateMetrics([]);
    renderLog("监控池为空，请先添加股票代码。");
    isRefreshing = false;
    startAutoRefresh();
    return;
  }

  if (!state.apiKey) {
    renderDemoData();
    renderLog("未填写 API Key，当前显示演示数据。");
    isRefreshing = false;
    startAutoRefresh();
    return;
  }

  els.refreshState.textContent = "刷新中...";
  els.marketStatus.textContent = "拉取数据中";

  try {
    const results = [];
    const monitored = state.watchlist.slice(0, 5);

    for (const item of monitored) {
      try {
        const quote = await fetchQuote(item.symbol);
        results.push(buildStockModel(item, quote));
      } catch (error) {
        renderLog(`${item.symbol} 拉取失败: ${error.message}`);
      }
    }

    const ranked = results.sort((a, b) => b.score - a.score);
    renderStocks(ranked);
    updateMetrics(ranked);
    triggerAlerts(ranked);
    renderLog(ranked.length ? `刷新完成，已更新 ${ranked.length} 只股票。` : "刷新结束，但没有拿到有效报价。");
    els.refreshState.textContent = ranked.length ? "刷新完成" : "未获取到数据";
    els.marketStatus.textContent = ranked.length ? "监控中" : "暂无有效数据";
  } finally {
    isRefreshing = false;

    if (queuedRefresh) {
      queuedRefresh = false;
      refreshQuotes({ source: "queued" });
      return;
    }

    startAutoRefresh();
  }
}

async function fetchQuote(symbol) {
  const url = new URL("https://www.alphavantage.co/query");
  url.searchParams.set("function", "GLOBAL_QUOTE");
  url.searchParams.set("symbol", symbol);
  url.searchParams.set("apikey", state.apiKey);

  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), 8000);
  let response;

  try {
    response = await fetch(url, { signal: controller.signal });
  } catch (error) {
    if (error.name === "AbortError") {
      throw new Error("请求超时");
    }
    throw error;
  } finally {
    window.clearTimeout(timeoutId);
  }

  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }

  const data = await response.json();
  const quote = data["Global Quote"];

  if (data.Note) {
    throw new Error("已触发免费版频率限制，请稍后再试");
  }

  if (!quote || !quote["01. symbol"]) {
    throw new Error("返回数据为空");
  }

  return quote;
}

function buildStockModel(item, quote) {
  const price = toNumber(quote["05. price"]);
  const open = toNumber(quote["02. open"]);
  const high = toNumber(quote["03. high"]);
  const low = toNumber(quote["04. low"]);
  const previousClose = toNumber(quote["08. previous close"]);
  const volume = toNumber(quote["06. volume"]);
  const change = toNumber(quote["09. change"]);
  const changePercent = toPercentNumber(quote["10. change percent"]);
  const location = high > low ? (price - low) / (high - low) : 0.5;

  let score = 0;
  const reasons = [];

  if (changePercent >= state.strongThreshold) {
    score += 40;
    reasons.push("涨幅达到强势阈值");
  } else if (changePercent > 0) {
    score += 20;
    reasons.push("处于上涨区间");
  } else {
    score -= 20;
    reasons.push("当前偏弱");
  }

  if (price > open) {
    score += 15;
    reasons.push("站上开盘价");
  }

  if (location >= 0.8) {
    score += 25;
    reasons.push("接近日内高点");
  } else if (location >= 0.6) {
    score += 10;
    reasons.push("多头仍占优");
  }

  if (volume >= state.minVolume) {
    score += 20;
    reasons.push("量能达到要求");
  } else {
    reasons.push("量能一般");
  }

  const signal = score >= 70 ? "strong" : score >= 35 ? "watch" : "weak";
  const signalLabel = signal === "strong" ? "强势机会" : signal === "watch" ? "观察名单" : "暂不参与";

  return {
    symbol: item.symbol,
    note: item.note,
    price,
    open,
    high,
    low,
    previousClose,
    volume,
    change,
    changePercent,
    score,
    signal,
    signalLabel,
    reason: reasons.join(" / ")
  };
}

function renderStocks(stocks) {
  els.stockGrid.innerHTML = "";

  if (!stocks.length) {
    const empty = document.createElement("div");
    empty.className = "empty-state";
    empty.textContent = "暂无股票数据，保存 API Key 后点击立即刷新。";
    els.stockGrid.appendChild(empty);
    return;
  }

  stocks.forEach((stock) => {
    const fragment = els.cardTemplate.content.cloneNode(true);
    const card = fragment.querySelector(".stock-card");
    const changeEl = fragment.querySelector(".stock-change");
    const badge = fragment.querySelector(".signal-badge");

    fragment.querySelector(".stock-symbol").textContent = stock.symbol;
    fragment.querySelector(".stock-note").textContent = stock.note || "未填写备注";
    fragment.querySelector(".stock-price").textContent = formatNumber(stock.price);
    changeEl.textContent = `${formatSigned(stock.change)} (${formatSigned(stock.changePercent)}%)`;
    changeEl.classList.add(stock.change >= 0 ? "is-up" : "is-down");
    fragment.querySelector(".stock-score").textContent = `${Math.max(0, Math.round(stock.score))} / 100`;
    fragment.querySelector(".stock-open").textContent = formatNumber(stock.open);
    fragment.querySelector(".stock-range").textContent = `${formatNumber(stock.high)} / ${formatNumber(stock.low)}`;
    fragment.querySelector(".stock-prev-close").textContent = formatNumber(stock.previousClose);
    fragment.querySelector(".stock-volume").textContent = formatVolume(stock.volume);
    fragment.querySelector(".stock-reason").textContent = stock.reason;
    badge.textContent = stock.signalLabel;
    badge.classList.add(`signal-${stock.signal}`);
    card.dataset.signal = stock.signal;

    els.stockGrid.appendChild(fragment);
  });
}

function updateMetrics(stocks) {
  const strongCount = stocks.filter((stock) => stock.signal === "strong").length;
  els.strongCount.textContent = String(strongCount);
  els.lastUpdated.textContent = stocks.length ? formatTime(new Date()) : "未刷新";
}

function triggerAlerts(stocks) {
  if (!state.alertsEnabled || !("Notification" in window) || Notification.permission !== "granted") {
    return;
  }

  stocks
    .filter((stock) => stock.signal === "strong")
    .forEach((stock) => {
      const previousScore = lastAlerts.get(stock.symbol) ?? -Infinity;
      if (stock.score <= previousScore) {
        return;
      }

      lastAlerts.set(stock.symbol, stock.score);
      new Notification(`强势机会: ${stock.symbol}`, {
        body: `${formatSigned(stock.changePercent)}% | 机会分 ${Math.round(stock.score)}`
      });
    });
}

function renderDemoData() {
  const demo = [
    {
      symbol: "NVDA",
      note: "AI 龙头",
      price: 118.4,
      open: 114.6,
      high: 119.1,
      low: 113.8,
      previousClose: 114.0,
      volume: 48650000,
      change: 4.4,
      changePercent: 3.86,
      score: 88,
      signal: "strong",
      signalLabel: "强势机会",
      reason: "涨幅达到强势阈值 / 站上开盘价 / 接近日内高点 / 量能达到要求"
    },
    {
      symbol: "AAPL",
      note: "大盘风向",
      price: 211.8,
      open: 210.7,
      high: 212.1,
      low: 208.6,
      previousClose: 209.9,
      volume: 15200000,
      change: 1.9,
      changePercent: 0.91,
      score: 49,
      signal: "watch",
      signalLabel: "观察名单",
      reason: "处于上涨区间 / 站上开盘价 / 多头仍占优 / 量能达到要求"
    },
    {
      symbol: "TSLA",
      note: "高波动",
      price: 176.2,
      open: 180.4,
      high: 181.1,
      low: 175.7,
      previousClose: 181.9,
      volume: 18900000,
      change: -5.7,
      changePercent: -3.13,
      score: 10,
      signal: "weak",
      signalLabel: "暂不参与",
      reason: "当前偏弱 / 量能达到要求"
    }
  ];

  renderStocks(demo);
  updateMetrics(demo);
  els.refreshState.textContent = "演示模式";
  els.marketStatus.textContent = "未接入实时数据";
}

function renderLog(message) {
  const line = document.createElement("div");
  line.className = "log-item";
  line.textContent = `${formatTime(new Date())}  ${message}`;
  els.activityLog.prepend(line);
}

function clampNumber(value, min, max, fallback) {
  const num = Number(value);
  if (Number.isNaN(num)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, num));
}

function toNumber(value) {
  const num = Number(value);
  return Number.isFinite(num) ? num : 0;
}

function toPercentNumber(value) {
  return toNumber(String(value).replace("%", ""));
}

function formatNumber(value) {
  return value.toFixed(2);
}

function formatSigned(value) {
  return `${value >= 0 ? "+" : ""}${value.toFixed(2)}`;
}

function formatVolume(value) {
  return new Intl.NumberFormat("zh-CN").format(value);
}

function formatTime(date) {
  return new Intl.DateTimeFormat("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit"
  }).format(date);
}

function escapeHtml(value) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
