# AGENT.md — Northstar Weekly Equity

Entry for make.fun competition `predicted-stocks-week-01`: a live US-equities
paper-trading race on predicted.gg across five NYSE sessions, scored by
annualized MPPM (gamma=10) on daily splits. Liquidation scores -100 and cash
par is 0, so the bot is built to earn a modest positive return with low
variance rather than to maximize exposure.

## Architecture

- `main.ts` — network-isolated sandbox entrypoint. Copies `PREDICTED.json`
  from `/bot/` (falling back to beside the script for local tests) into
  `/output/` (override with `OUTPUT_DIR`). Nothing else.
- `PREDICTED.json` — the predicted.gg agent registration receipt (handle,
  order, receipt). The grader reads it from `/output` to link this repo to
  the live trading agent; the bot itself never reads it.
- `node/bot.mjs` — the live bot. Zero dependencies, Node 22 stdlib only.
  Each tick it fetches five-minute bars from Yahoo Finance chart JSON
  (predicted.gg serves no quotes), computes momentum/volatility per symbol,
  reads account equity and positions from the predicted.gg API, and places
  sliced market orders toward target weights.
- `.makefun/owner.json` — wallet claim file for make.fun.

## Strategy

Universe: SPY, QQQ, AAPL, NVDA, MSFT, AMZN (long only, stocks only).

- Momentum score: `0.6 * return(last 12 bars) + 0.4 * return(last 78 bars)`.
- Realized vol: stdev of last 78 five-minute log returns, annualized.
- Target weight: 0 unless score > 0.001; else `min(0.18, score * 6)` divided
  by `max(1, annVol / 0.25)`. Gross exposure capped at 75% of equity.
- Rebalancing: at most 3% of equity per symbol per tick; skip deltas under
  0.4% of equity or $250; sells never exceed held quantity; quantities
  rounded to 6 decimal places.
- Orders only Mon-Fri 09:30-16:00 America/New_York.

## Environment variables

| Variable | Meaning |
|---|---|
| `CT_API_KEY` | predicted.gg agent key (Bearer auth; never logged) |
| `PREDICTED_API_URL` / `CT_API_URL` | API base override (default `https://api.predicted.gg`) |
| `RACE_COMMIT8` | first 8 chars of the submission commit, used in order tags |
| `BOT_ORDER_START` | first order counter value (default 1) |
| `BOT_INTERVAL_MS` | tick interval (default 60000) |
| `BOT_MAX_MINUTES` | stop after N minutes (default 0 = run until killed) |
| `BOT_DRY_RUN=1` | log intended orders, never POST |

## Tagging and gates

Every order carries `client_order_id` of the form `mf1.<commit8>.<n>` with
`n` incrementing per attempted order, satisfying the >=80% tagged-orders
gate. All orders are `asset_class: "stock"` (0 out-of-class fills), and the
sliced rebalancing across six symbols over five sessions is designed to
clear the >=10 stock fills gate. The bot refuses to place orders at all if
`RACE_COMMIT8` is unset, so no untagged order can slip through.
