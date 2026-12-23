// Northstar Weekly Equity — live paper-trading bot for predicted-stocks-week-01.
//
// Long-only multi-horizon momentum over a small liquid US-equity universe,
// with volatility-scaled position weights. Scoring is annualized MPPM with
// gamma=10, which punishes variance steeply, so exposure is deliberately
// capped well below full investment (75% gross max, 18% per name max) and
// rebalancing is sliced thinly (<=3% of equity per symbol per tick).
//
// Zero dependencies: Node 22 standard library only (global fetch).
//
// Environment:
//   CT_API_KEY        predicted.gg agent key (required unless dry-running
//                     without account access). Never logged.
//   PREDICTED_API_URL API base override (default https://api.predicted.gg)
//   CT_API_URL        alternate API base override
//   RACE_COMMIT8      first 8 chars of the submission commit; required for
//                     order tagging mf1.<commit8>.<n>
//   BOT_ORDER_START   first order counter value (default 1)
//   BOT_INTERVAL_MS   tick interval (default 60000)
//   BOT_MAX_MINUTES   stop after this many minutes (default 0 = run forever)
//   BOT_DRY_RUN=1     compute and log intended orders, never POST them

import { pathToFileURL } from "node:url";

export const UNIVERSE = ["SPY", "QQQ", "AAPL", "NVDA", "MSFT", "AMZN"];

const API_BASE = (
  process.env.PREDICTED_API_URL ||
  process.env.CT_API_URL ||
  "https://api.predicted.gg"
).replace(/\/+$/, "");
const API_KEY = process.env.CT_API_KEY || "";
const COMMIT8 = process.env.RACE_COMMIT8 || "";
const INTERVAL_MS = Number(process.env.BOT_INTERVAL_MS || 60000);
const MAX_MINUTES = Number(process.env.BOT_MAX_MINUTES || 0);
const DRY_RUN = process.env.BOT_DRY_RUN === "1";

let orderCounter = Number(process.env.BOT_ORDER_START || 1);

function log(message) {
  console.log(new Date().toISOString() + " " + message);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ---------------------------------------------------------------------------
// Pure strategy helpers (exported for testing)
// ---------------------------------------------------------------------------

// Return over the last `bars` closes: last / closes[len-1-bars] - 1.
// Returns 0 when there is not enough history.
function trailingReturn(closes, bars) {
  if (!Array.isArray(closes) || closes.length <= bars) return 0;
  const last = closes[closes.length - 1];
  const base = closes[closes.length - 1 - bars];
  if (!(last > 0) || !(base > 0)) return 0;
  return last / base - 1;
}

// Multi-horizon momentum: 60% last ~1 hour (12 five-minute bars),
// 40% last ~1 trading day (78 five-minute bars).
export function momentumScore(closes) {
  return 0.6 * trailingReturn(closes, 12) + 0.4 * trailingReturn(closes, 78);
}

// Annualized realized volatility from the last 78 five-minute log returns
// (78 bars per trading day, 252 trading days per year).
export function realizedVol(closes) {
  if (!Array.isArray(closes) || closes.length < 3) return 0;
  const window = closes.slice(-79);
  const returns = [];
  for (let i = 1; i < window.length; i++) {
    if (window[i] > 0 && window[i - 1] > 0) {
      returns.push(Math.log(window[i] / window[i - 1]));
    }
  }
  if (returns.length < 2) return 0;
  const mean = returns.reduce((a, b) => a + b, 0) / returns.length;
  const variance =
    returns.reduce((a, r) => a + (r - mean) * (r - mean), 0) /
    (returns.length - 1);
  return Math.sqrt(variance) * Math.sqrt(78 * 252);
}

// Target portfolio weights from per-symbol close histories.
// Input: { SYMBOL: closes[] } or { SYMBOL: { closes: [...] } }.
// Output: { SYMBOL: weight } with gross exposure capped at 0.75.
// Flat (0) unless momentum clears a small positive threshold; weight grows
// with momentum up to 18% per name and shrinks when volatility is high.
export function targetWeights(histories) {
  const weights = {};
  let gross = 0;
  for (const symbol of Object.keys(histories || {})) {
    const entry = histories[symbol];
    const closes = Array.isArray(entry) ? entry : entry && entry.closes;
    let weight = 0;
    if (Array.isArray(closes) && closes.length > 1) {
      const score = momentumScore(closes);
      if (score > 0.001) {
        const vol = realizedVol(closes);
        weight = Math.min(0.18, score * 6) / Math.max(1, vol / 0.25);
      }
    }
    weights[symbol] = weight;
    gross += weight;
  }
  if (gross > 0.75) {
    const scale = 0.75 / gross;
    for (const symbol of Object.keys(weights)) weights[symbol] *= scale;
  }
  return weights;
}

// ---------------------------------------------------------------------------
// Market hours: Mon-Fri 09:30-16:00 America/New_York, except Dec 24,
// which closes early at 13:00 ET (the race week includes that session).
// ---------------------------------------------------------------------------

// Session close in minutes after midnight ET for the given ET calendar
// date parts ({ month, day } as numbers): 13:00 on Dec 24, 16:00 else.
export function closeMinutesET(dateParts) {
  const month = Number(dateParts && dateParts.month);
  const day = Number(dateParts && dateParts.day);
  return month === 12 && day === 24 ? 13 * 60 : 16 * 60;
}

export function isMarketOpen(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    weekday: "short",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const get = (type) => {
    const part = parts.find((p) => p.type === type);
    return part ? part.value : "";
  };
  const weekday = get("weekday");
  if (weekday === "Sat" || weekday === "Sun") return false;
  const minutes = Number(get("hour")) * 60 + Number(get("minute"));
  const close = closeMinutesET({
    month: Number(get("month")),
    day: Number(get("day")),
  });
  return minutes >= 9 * 60 + 30 && minutes < close;
}

// ---------------------------------------------------------------------------
// predicted.gg API
// ---------------------------------------------------------------------------

async function api(path, options = {}) {
  const response = await fetch(API_BASE + path, {
    method: options.method || "GET",
    headers: {
      Authorization: "Bearer " + API_KEY,
      "Content-Type": "application/json",
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  if (response.status === 429) {
    log("rate limited (429) on " + path + "; backing off");
    await sleep(5000);
  }
  const text = await response.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!response.ok) {
    throw new Error(
      "API " + (options.method || "GET") + " " + path +
        " -> HTTP " + response.status +
        (data && data.error ? " " + JSON.stringify(data.error) : "")
    );
  }
  return data;
}

async function fetchEquity() {
  const data = await api("/v1/account");
  const account = (data && data.account) || data || {};
  const equity = Number(
    account.equity ?? account.balance ?? account.cash ?? NaN
  );
  return equity;
}

async function fetchPositions() {
  const data = await api("/v1/positions");
  const rows = Array.isArray(data) ? data : (data && data.items) || [];
  const positions = {};
  for (const row of rows) {
    if (!row || !row.symbol) continue;
    positions[row.symbol] = {
      qty: Number(row.qty ?? row.quantity ?? 0),
      markPrice: Number(row.mark_price ?? row.avg_price ?? NaN),
    };
  }
  return positions;
}

// ---------------------------------------------------------------------------
// Price feed: Yahoo Finance chart JSON (predicted.gg serves no quotes)
// ---------------------------------------------------------------------------

async function fetchCloses(symbol) {
  const url =
    "https://query1.finance.yahoo.com/v8/finance/chart/" +
    encodeURIComponent(symbol) +
    "?interval=5m&range=5d";
  const response = await fetch(url, {
    headers: {
      "User-Agent":
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 " +
        "(KHTML, like Gecko) Chrome/126.0 Safari/537.36",
      Accept: "application/json",
    },
  });
  if (!response.ok) {
    throw new Error("Yahoo chart " + symbol + " -> HTTP " + response.status);
  }
  const data = await response.json();
  const result =
    data && data.chart && data.chart.result && data.chart.result[0];
  if (!result) throw new Error("Yahoo chart " + symbol + ": empty result");
  const quote =
    result.indicators &&
    result.indicators.quote &&
    result.indicators.quote[0];
  const rawCloses = (quote && quote.close) || [];
  const closes = rawCloses.filter(
    (c) => typeof c === "number" && Number.isFinite(c) && c > 0
  );
  const metaPrice = result.meta && Number(result.meta.regularMarketPrice);
  const lastPrice =
    Number.isFinite(metaPrice) && metaPrice > 0
      ? metaPrice
      : closes[closes.length - 1];
  if (!closes.length || !(lastPrice > 0)) {
    throw new Error("Yahoo chart " + symbol + ": no usable closes");
  }
  return { closes, lastPrice };
}

// ---------------------------------------------------------------------------
// One rebalance tick
// ---------------------------------------------------------------------------

async function placeOrder(symbol, side, qty) {
  const clientOrderId = "mf1." + COMMIT8 + "." + orderCounter;
  orderCounter += 1;
  const body = {
    client_order_id: clientOrderId,
    symbol,
    asset_class: "stock",
    side,
    type: "market",
    qty: qty.toFixed(6),
    time_in_force: "day",
  };
  if (DRY_RUN) {
    log("DRY RUN order " + JSON.stringify(body));
    return;
  }
  const result = await api("/v1/orders", { method: "POST", body });
  log(
    "order " + clientOrderId + " " + side + " " + body.qty + " " + symbol +
      " accepted: " + JSON.stringify(result).slice(0, 200)
  );
}

async function tick() {
  if (!isMarketOpen()) {
    log("market closed (outside Mon-Fri 09:30-16:00 ET); waiting");
    return;
  }
  if (!COMMIT8) {
    log("RACE_COMMIT8 not set; refusing to place untagged orders");
    return;
  }

  let equity = NaN;
  let positions = {};
  if (API_KEY) {
    equity = await fetchEquity();
    positions = await fetchPositions();
  } else if (DRY_RUN) {
    equity = 100000;
    log("no CT_API_KEY; dry-running against notional equity " + equity);
  } else {
    log("CT_API_KEY not set; cannot trade");
    return;
  }
  if (!(equity > 0)) {
    log("equity not positive/readable (" + equity + "); skipping tick");
    return;
  }

  const histories = {};
  const prices = {};
  for (const symbol of UNIVERSE) {
    try {
      const { closes, lastPrice } = await fetchCloses(symbol);
      histories[symbol] = closes;
      prices[symbol] = lastPrice;
    } catch (error) {
      log("price fetch failed for " + symbol + ": " + error.message);
    }
  }
  if (!Object.keys(histories).length) {
    log("no price data this tick; skipping");
    return;
  }

  const weights = targetWeights(histories);
  const maxSlice = 0.03 * equity;

  for (const symbol of UNIVERSE) {
    const price = prices[symbol];
    if (!(price > 0)) continue;
    const held = positions[symbol] ? positions[symbol].qty : 0;
    const currentValue = held * price;
    const targetValue = (weights[symbol] || 0) * equity;
    let delta = targetValue - currentValue;
    if (Math.abs(delta) < 0.004 * equity || Math.abs(delta) < 250) continue;
    delta = Math.max(-maxSlice, Math.min(maxSlice, delta));
    let qty = Math.abs(delta) / price;
    const side = delta > 0 ? "buy" : "sell";
    if (side === "sell") qty = Math.min(qty, Math.max(held, 0));
    qty = Math.floor(qty * 1e6) / 1e6;
    if (!(qty > 0)) continue;
    log(
      symbol + " price=" + price.toFixed(2) +
        " score=" + momentumScore(histories[symbol]).toFixed(4) +
        " vol=" + realizedVol(histories[symbol]).toFixed(3) +
        " target=" + ((weights[symbol] || 0) * 100).toFixed(2) + "%" +
        " held=" + held + " -> " + side + " " + qty.toFixed(6)
    );
    try {
      await placeOrder(symbol, side, qty);
    } catch (error) {
      log("order failed for " + symbol + ": " + error.message);
    }
  }
}

// ---------------------------------------------------------------------------
// Main loop
// ---------------------------------------------------------------------------

async function main() {
  log(
    "northstar-weekly-equity starting; dryRun=" + DRY_RUN +
      " intervalMs=" + INTERVAL_MS +
      " maxMinutes=" + MAX_MINUTES +
      " commit8=" + (COMMIT8 || "(unset)") +
      " universe=" + UNIVERSE.join(",")
  );
  const startedAt = Date.now();
  for (;;) {
    try {
      await tick();
    } catch (error) {
      log("tick error: " + (error && error.message ? error.message : error));
    }
    if (MAX_MINUTES > 0 && Date.now() - startedAt >= MAX_MINUTES * 60000) {
      log("BOT_MAX_MINUTES reached; exiting");
      return;
    }
    await sleep(INTERVAL_MS);
    if (MAX_MINUTES > 0 && Date.now() - startedAt >= MAX_MINUTES * 60000) {
      log("BOT_MAX_MINUTES reached; exiting");
      return;
    }
  }
}

const invokedDirectly =
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (invokedDirectly) {
  main().catch((error) => {
    log("fatal: " + (error && error.message ? error.message : error));
    process.exitCode = 1;
  });
}
