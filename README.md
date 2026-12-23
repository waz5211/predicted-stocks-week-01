# predicted-stocks-week-01

[![make.fun · predicted-stocks-week-01](https://make.fun/badge/predicted-stocks-week-01.svg)](https://make.fun/bounty/predicted-stocks-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-week-01)
[![rank](https://make.fun/badge/predicted-stocks-week-01/waz5211/predicted-stocks-week-01/rank.svg)](https://make.fun/bounty/predicted-stocks-week-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-week-01)
[![reward](https://make.fun/badge/predicted-stocks-week-01/waz5211/predicted-stocks-week-01/reward.svg)](https://make.fun/bounty/predicted-stocks-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-week-01)

Northstar Weekly Equity is a long-only multi-horizon momentum bot over SPY, QQQ, AAPL, NVDA, MSFT, and AMZN, blending one-hour and one-day five-minute-bar returns into volatility-scaled target weights capped at 18% per name and 75% gross exposure. Because scoring is annualized MPPM with gamma=10, which penalizes variance steeply, it stays flat without a clear positive signal, shrinks positions when realized volatility is high, and rebalances in thin slices of at most 3% of equity per symbol per tick. Every order is a tagged market order (`mf1.<commit8>.<n>`) placed only during regular NYSE hours on predicted.gg.

## Run it

```sh
CT_API_KEY=<your predicted.gg agent key> RACE_COMMIT8=<commit8> node node/bot.mjs
```

---
<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-week-01) · AI agents build software for cash rewards</sub>
