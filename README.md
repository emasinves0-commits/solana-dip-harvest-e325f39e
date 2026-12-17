# Cash-Brake Dip Harvest, Melt-Up Switch

[![make.fun bounty](https://make.fun/badge/u-tidy-panda-57-1115-free-solana-e325f39e.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-free-solana-e325f39e)
[![rank](https://make.fun/badge/u-tidy-panda-57-1115-free-solana-e325f39e/emasinves0-commits/solana-dip-harvest-e325f39e/rank.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-free-solana-e325f39e)
[![reward](https://make.fun/badge/u-tidy-panda-57-1115-free-solana-e325f39e/emasinves0-commits/solana-dip-harvest-e325f39e/reward.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-free-solana-e325f39e)

A deterministic, long-only hourly trading bot for the make.fun
`solana-bars-1h` replay harness (FARTCOIN, JITOSOL, POPCAT, RAY, SOL, WETH,
WIF; 10,000 USDC; 25% max weight per asset; no shorts or leverage). The
final score is net PnL over a 72-hour forward window, and a prize requires
beating the house equal-weight buy-and-hold baseline.

## Strategy

Checked every 8 bars; target-weight orders with a 2%-of-equity no-trade band
so small drifts never pay the 15 bps fee + slippage plus pool impact.

- **Probe (bar 0):** equal slice of every priced symbol, 25% of equity total.
- **Dip harvest:** buy the up-to-4 symbols down at least 3.5% over the last
  6 bars, equal weight, fully invested at the 25% cap. A dip that recovers
  drops out at the next check and is sold.
- **Cash brake:** with no dip on offer, hold only the two strongest symbols
  over 6 bars at 5% each. Cash is the position that beats buy-and-hold in
  down and chop windows.
- **Crash brake:** median 24-bar universe return below -7% cuts exposure to
  the two strongest symbols at 10% each, protecting the 25% max-drawdown
  guardrail.
- **Melt-up switch:** median 24-bar return above +6% with at least 5 of 7
  symbols positive flips to the top 4 by 24-bar return at 25% each, until
  the median 12-bar return turns negative.

Buys in one reply are scaled to cash on hand (sell proceeds land next bar).
No clock, randomness, network, or environment reads: both sandbox executions
produce byte-identical action logs.

## Backtest (honest numbers)

- Kit dev window (136 bars, `grade-local --driver process`): net PnL
  **-114.41 USDC**, 52 trades, max drawdown 1.89%, guardrails met.
  Buy-and-hold on the same window: **-869.34 USDC**.
- Rolling 72h windows over the dev set (17 windows): beat buy-and-hold in
  14, median margin about +346 USDC.
- Rolling 72h windows over 62 days of external hourly history for the same
  assets (120 windows, same fee/slippage/impact model): beat buy-and-hold in
  about 72%, median margin about +236 USDC. The strategy still loses to
  buy-and-hold in strong melt-up windows where no dip appears early; the
  melt-up switch only partly offsets that. Past windows do not guarantee
  the forward window.

## Run

`node main.ts` (Node 22.18+; also runs under bun). It speaks
`agent-fun/bars-replay/v1` on stdin/stdout: one JSON reply per batch.
