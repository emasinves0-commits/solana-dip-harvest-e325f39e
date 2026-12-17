// Cash-Brake Dip Harvest, Melt-Up Switch
// agent-fun/bars-replay/v1 bot: hourly Solana bars, long only, deterministic.
//
// Idea, from backtests on the kit dev window plus 62 days of external hourly
// history for the same seven assets (rolling 72h windows, harness fee /
// slippage / pool-impact model): in a 72-bar window with no prior history,
// frequent rotation bleeds fees and impact, and a fully invested book loses
// to buy-and-hold whenever the window drifts down. What survives is patience:
// sit mostly in cash, buy only washed-out assets, and only go fully invested
// when a melt-up is already confirmed by breadth.
//
// Rules (checked every 8 bars, first check at bar 8):
//   - Bar 0: probe. Buy an equal slice of every priced symbol, 25% of equity
//     in total. This also guarantees the minimum-trades guardrail.
//   - Melt-up mode: if the median 24-bar return across the universe is above
//     +6% and at least 5 of 7 symbols are positive over 24 bars, hold the
//     top 4 by 24-bar return at 25% each until the median 12-bar return
//     turns negative.
//   - Crash brake: if the median 24-bar return is below -7%, hold only the
//     two strongest symbols at 10% each (drawdown guardrail insurance).
//   - Dip harvest: otherwise buy the up-to-4 symbols down at least 3.5% over
//     the last 6 bars, equal weight, fully invested (25% cap each). A dip
//     that recovers drops out at the next check and is sold.
//   - No dip: hold only the two strongest symbols over 6 bars at 5% each;
//     the rest stays in cash. Cash is the position that beats buy-and-hold
//     in down and chop windows.
// Orders are target-weight trades with a 2%-of-equity no-trade band, so small
// drifts never pay the 15bps fee+slippage plus pool impact. Buys in one reply
// are scaled to available cash (sell proceeds land next bar and never fund
// same-reply buys). No clock, no randomness, no environment reads: the two
// sandbox executions produce byte-identical action logs.

import { createInterface } from 'node:readline';

const REB_EVERY = 8;
const START_FRAC = 0.25;
const DIP_LOOKBACK = 6;
const DIP_THRESHOLD = -0.035;
const DIP_TOP_K = 4;
const FALLBACK_EACH = 0.05;
const CRASH_THRESHOLD = -0.07;
const CRASH_EACH = 0.1;
const MELT_THRESHOLD = 0.06;
const MELT_BREADTH = 5;
const NO_TRADE_BAND = 0.02;
const MAX_SLIPPAGE_BPS = 1500;
const BPS = 10000n;

interface HelloSymbol { symbol: string; price_scale: number; qty_scale: number }
interface Bar { symbol: string; c: string }
interface Position { symbol: string; qty: string }
interface Account { cash_quote_units: string; equity_quote_units: string; positions: Position[] }

let symbols: HelloSymbol[] = [];
let quoteScale = 6;
let maxWeightBps = 2500;
let minNotional = 1000000n;
let warmupBars = 0;
let cash = 0n;
let equity = 0n;
let mode: 'dip' | 'melt' = 'dip';
let filledTrades = 0;
let orderSeq = 0;
const closes = new Map<string, number[]>();
const latestClose = new Map<string, bigint>();
const heldQty = new Map<string, bigint>();
let target: Map<string, number> | null = null;

function priceOf(symbol: string): number | null {
  const c = closes.get(symbol);
  return c && c.length > 0 ? c[c.length - 1] : null;
}

function trailingReturn(symbol: string, lookback: number): number | null {
  const c = closes.get(symbol);
  if (!c || c.length < 2) return null;
  const lb = Math.min(lookback, c.length - 1);
  if (lb < 1 || c[c.length - 1 - lb] <= 0) return null;
  return c[c.length - 1] / c[c.length - 1 - lb] - 1;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function basketReturn(lookback: number): number {
  const vals: number[] = [];
  for (const s of symbols) {
    const r = trailingReturn(s.symbol, lookback);
    if (r !== null) vals.push(r);
  }
  return vals.length > 0 ? median(vals) : 0;
}

function rankedBy(lookback: number): { symbol: string; ret: number }[] {
  const out: { symbol: string; ret: number }[] = [];
  for (const s of symbols) {
    const r = trailingReturn(s.symbol, lookback);
    if (r !== null) out.push({ symbol: s.symbol, ret: r });
  }
  // Stable sort: ties keep hello (universe) order, so runs are deterministic.
  out.sort((a, b) => b.ret - a.ret);
  return out;
}

function valueOf(symbol: string, qty: bigint): bigint {
  const info = symbols.find((s) => s.symbol === symbol);
  const close = latestClose.get(symbol);
  if (!info || close === undefined) return 0n;
  const num = qty * close * 10n ** BigInt(quoteScale);
  const den = 10n ** BigInt(info.qty_scale + info.price_scale);
  return num / den;
}

function decideTarget(t: number): Map<string, number> {
  const next = new Map<string, number>();
  if (t === 0) {
    const priced = symbols.filter((s) => priceOf(s.symbol) !== null);
    for (const s of priced) next.set(s.symbol, START_FRAC / Math.max(priced.length, 1));
    return next;
  }
  const basket24 = basketReturn(24);
  const breadth = symbols.filter((s) => (trailingReturn(s.symbol, 24) ?? 0) > 0).length;
  if (mode !== 'melt' && basket24 > MELT_THRESHOLD && breadth >= MELT_BREADTH) {
    mode = 'melt';
  } else if (mode === 'melt' && basketReturn(12) < 0) {
    mode = 'dip';
  }
  if (mode === 'melt') {
    for (const pick of rankedBy(24).slice(0, 4)) next.set(pick.symbol, 0.25);
    return next;
  }
  if (basket24 < CRASH_THRESHOLD) {
    for (const pick of rankedBy(12).slice(0, 2)) next.set(pick.symbol, CRASH_EACH);
    return next;
  }
  const dips = rankedBy(DIP_LOOKBACK).reverse()
    .filter((x) => x.ret < DIP_THRESHOLD)
    .slice(0, DIP_TOP_K);
  if (dips.length > 0) {
    const each = Math.min(0.25, 1 / dips.length);
    for (const pick of dips) next.set(pick.symbol, each);
    return next;
  }
  for (const pick of rankedBy(6).slice(0, 2)) next.set(pick.symbol, FALLBACK_EACH);
  return next;
}

interface Order {
  side: 'buy' | 'sell';
  client_id: string;
  symbol: string;
  notional_quote_units?: string;
  qty?: string;
  max_slippage_bps: number;
}

function ordersForTarget(t: number): Order[] {
  if (target === null) return [];
  const equityNum = Number(equity);
  if (!(equityNum > 0)) return [];
  const band = NO_TRADE_BAND * equityNum;
  const sells: Order[] = [];
  const buys: { symbol: string; spend: number }[] = [];
  const capWeight = maxWeightBps / 10000;
  for (const s of symbols) {
    const symbol = s.symbol;
    if (priceOf(symbol) === null) continue;
    const want = Math.max(0, Math.min(target.get(symbol) ?? 0, capWeight));
    const qty = heldQty.get(symbol) ?? 0n;
    const current = Number(valueOf(symbol, qty));
    const diff = want * equityNum - current;
    if (diff < -band && qty > 0n && current > 0) {
      const sellValue = Math.min(-diff, current);
      const sellQty = (qty * BigInt(Math.floor(sellValue * 1e6))) / BigInt(Math.floor(current * 1e6));
      if (sellQty > 0n && sellValue >= Number(minNotional)) {
        sells.push({
          side: 'sell', client_id: `o${++orderSeq}`, symbol,
          qty: sellQty.toString(), max_slippage_bps: MAX_SLIPPAGE_BPS,
        });
      }
    } else if (diff > band) {
      buys.push({ symbol, spend: diff });
    }
  }
  // Sell proceeds never fund same-reply buys: scale buys to cash on hand.
  const buyTotal = buys.reduce((sum, b) => sum + b.spend, 0);
  const cashNum = Number(cash);
  const scale = buyTotal > cashNum && buyTotal > 0 ? cashNum / buyTotal : 1;
  const orders: Order[] = [...sells];
  for (const b of buys) {
    const spend = Math.floor(b.spend * scale);
    if (spend >= Number(minNotional)) {
      orders.push({
        side: 'buy', client_id: `o${++orderSeq}`, symbol: b.symbol,
        notional_quote_units: String(spend), max_slippage_bps: MAX_SLIPPAGE_BPS,
      });
    }
  }
  // Minimum-trades guardrail insurance: the end-of-window flatten does not
  // count as trades, so late in the window, if filled orders alone cannot
  // reach 8 (plus a safety margin for rejects), add small buys.
  if (t >= 48 && filledTrades < 10) {
    const need = 10 - filledTrades;
    let added = 0;
    const alreadyOrdered = new Set(orders.map((o) => o.symbol));
    for (const s of symbols) {
      if (added >= need || orders.length >= 14) break;
      if (priceOf(s.symbol) === null || heldQty.has(s.symbol)) continue;
      if (alreadyOrdered.has(s.symbol)) continue;
      orders.push({
        side: 'buy', client_id: `o${++orderSeq}`, symbol: s.symbol,
        notional_quote_units: String(Math.max(Number(minNotional), 50000000)),
        max_slippage_bps: MAX_SLIPPAGE_BPS,
      });
      added++;
    }
  }
  return orders.slice(0, 16);
}

function applyAccount(account: Account): void {
  cash = BigInt(account.cash_quote_units);
  equity = BigInt(account.equity_quote_units);
  heldQty.clear();
  for (const p of account.positions) {
    const q = BigInt(p.qty);
    if (q > 0n) heldQty.set(p.symbol, q);
  }
}

const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
for await (const line of lines) {
  if (line.trim() === '') continue;
  const msg = JSON.parse(line);
  if (msg.type === 'hello') {
    symbols = msg.symbols;
    quoteScale = msg.capital.quote_scale;
    maxWeightBps = msg.caps.max_weight_bps;
    minNotional = BigInt(msg.fees.min_notional_quote_units);
    warmupBars = msg.warmup_bars ?? 0;
    cash = equity = BigInt(msg.capital.quote_units);
    for (const s of symbols) closes.set(s.symbol, []);
  } else if (msg.type === 'batch') {
    for (const bar of msg.bars as Bar[]) {
      const info = symbols.find((s) => s.symbol === bar.symbol);
      if (!info) continue;
      latestClose.set(bar.symbol, BigInt(bar.c));
      closes.get(bar.symbol)?.push(Number(BigInt(bar.c)) / 10 ** info.price_scale);
    }
    for (const fill of msg.fills ?? []) {
      if (fill.status === 'filled') filledTrades++;
    }
    applyAccount(msg.account);
    const t = msg.seq - warmupBars;
    let orders: Order[] = [];
    if (t >= 0) {
      if (t === 0 || (t >= 3 && t % REB_EVERY === 0)) {
        target = decideTarget(t);
      }
      orders = ordersForTarget(t);
    }
    process.stdout.write(`${JSON.stringify({ type: 'reply', seq: msg.seq, orders })}\n`);
  } else if (msg.type === 'done') {
    break;
  }
}
