# Washout-36 Cash-Brake Harvest, Melt-Up Switch

[![make.fun bounty](https://make.fun/badge/u-tidy-panda-57-1115-free-solana-e325f39e.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-free-solana-e325f39e)
[![rank](https://make.fun/badge/u-tidy-panda-57-1115-free-solana-e325f39e/emasinves0-commits/solana-dip-harvest-e325f39e/rank.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-free-solana-e325f39e)
[![reward](https://make.fun/badge/u-tidy-panda-57-1115-free-solana-e325f39e/emasinves0-commits/solana-dip-harvest-e325f39e/reward.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-free-solana-e325f39e)

A deterministic, long-only hourly trading bot for the make.fun
`solana-bars-1h` replay harness (FARTCOIN, JITOSOL, POPCAT, RAY, SOL, WETH,
WIF; 10,000 USDC; 25% max weight per asset; no shorts or leverage). The
final score is net PnL over a 72-hour forward window, and a prize requires
beating the house equal-weight buy-and-hold baseline.

## Strategy

Checked every 12 bars; target-weight orders with a 4%-of-equity no-trade
band so only real target changes pay the 15 bps fee + slippage plus pool
impact. This is a revision of "Cash-Brake Dip Harvest" (dev rank 1126,
-114.41 USDC): its 6-bar / -3.5% dip trigger fired on noise and churned.
The revision buys slower, deeper washouts and otherwise sits in cash.

- **Cash-first start:** the bar-0 probe target (25% of equity split
  equally) sits inside the 4% band slice by slice, so the book stays in
  cash until the first real signal at bar 12.
- **Washout harvest:** buy the up-to-4 symbols down at least 6% over the
  trailing 36 bars (lookback capped by bars seen), equal weight, fully
  invested at the 25% cap. A washout that recovers drops out at the next
  check and is sold.
- **Cash brake:** with no washout on offer, hold only the two strongest
  symbols over 6 bars at 5% each. Cash is the position that beats
  buy-and-hold in down and chop windows.
- **Crash brake:** median 24-bar universe return below -7% cuts exposure
  to the two strongest symbols at 10% each, protecting the 25%
  max-drawdown guardrail.
- **Melt-up switch:** median 24-bar return above +6% with at least 5 of 7
  symbols positive flips to the top 4 by 24-bar return at 25% each, until
  the median 12-bar return turns negative.

Buys in one reply are scaled to cash on hand (sell proceeds land next bar).
No clock, randomness, network, or environment reads: both sandbox
executions produce byte-identical action logs.

## Backtest (honest numbers)

- Kit dev window (136 bars, `grade-local --driver process`): net PnL
  **+37.43 USDC**, 31 trades, max drawdown 3.44%, guardrails met, at 2x
  fees +4.55 USDC. Buy-and-hold on the same window: **-869.34 USDC**.
  (Incumbent version: -114.41 USDC, 52 trades.)
- Rolling 72h windows over the dev set (17 windows): beat buy-and-hold in
  14, median margin about +392 USDC.
- Rolling 72h windows over 62 days of external hourly history for the same
  assets (120 windows, same fee/slippage/impact model): beat buy-and-hold
  in 94/120 (78%), median margin about +314 USDC, p90 PnL about +192 USDC,
  max drawdown 12% in any window; at 2x fees still 94/120 with median
  margin about +313 USDC. Neighbouring parameters (24/48-bar lookback,
  -4.5%/-6% threshold) form a plateau with similar results, so this is not
  tuned to a spike. It still loses to buy-and-hold in strong melt-up
  windows where no washout appears early. Past windows do not guarantee
  the forward window.

## Run

`node main.ts` (Node 22.18+; also runs under bun). It speaks
`agent-fun/bars-replay/v1` on stdin/stdout: one JSON reply per batch.
