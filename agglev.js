// Aggressive paper LEVERAGE strategies on liquid crypto coins (since 21 Dec 2026). Simulated with fake money.
// No exchange account, no real orders. Candles and prices come from Binance's free public market data,
// the coin list (top 50 by market cap, no stablecoins, wrapped copies or meme coins) is the same one leverage.js builds.
// Four strategies, each its own US$1,000 account:
//   brk  10x Trend Breakout      1 h close beyond the 24 h high/low on heavy volume, 4 h trend agrees
//   sqz  10x Squeeze Breakout    1 h Bollinger bands squeezed inside Keltner channels, then a breakout on volume
//   rev   5x Exhaustion Reversal 15 m capitulation wick at extreme RSI after a sharp 6 h move, fades it back to the average
//   maj  15x Majors Momentum     BTC ETH SOL BNB XRP only: 4 h trend plus 1 h pullback that resumes
// None of them exits on a "signal flip": trades leave only by stop, trailing stop, take profit, time limit or liquidation.
const ind = require('./indicators');
const levMod = require('./leverage');

const FEE = 0.0005;             // 0.05% taker fee per side, on the position size
const FUNDING = 0.0001;         // estimated 0.01% of the position every 8 h: longs pay, shorts receive
const TICK_MS = 60e3;           // prices, stops, trailing and liquidation every minute
const GAP_MS = 3 * 60e3;        // if a trade wasn't priced for 3+ min, replay the missed candles so stops fill where a real stop order would
const MAJORS = ['BTC', 'ETH', 'SOL', 'BNB', 'XRP'];
const FALLBACK_UNIVERSE = 'BTC ETH BNB XRP SOL TRX ADA LINK XLM BCH LTC AVAX NEAR UNI SUI HBAR DOT TAO AAVE ENA ONDO APT ICP ETC ARB OP FIL ATOM INJ TON'.split(' ');

const STRATS = {
  brk: {
    name: '10x Trend Breakout', leverage: 10, marginUsd: 200, maxOpen: 4, tf: '1h', tfMs: 3600e3, cooldownH: 6,
    p: { look: 24, vol: 1.5, stopAtr: 1.5, stopMin: 0.015, stopMax: 0.035, trailAtr: 2.5, trailArm: 1.0, maxHoldH: 72 },
    rule: 'New 21 Dec, paper only. 10x leverage on the 50 largest crypto coins (no meme coins, stablecoins or wrapped copies), Binance prices. Every hour, after the 1 h candle closes, it looks for a breakout: the close is above the highest price of the previous 24 hours (long) or below the lowest (short), that candle traded at least 1.5x its usual volume, the 1 h 20-candle average is on the same side of the 50-candle average, and the 4 h trend agrees (price and the 20 average both above, or both below, the 50 average). Strongest volume first, at most 4 positions, US$200 margin each (US$2,000 position). The stop sits 1.5x the average hourly range away, between 1.5% and 3.5% (15% to 35% of margin). Once the trade is ahead by as much as its stop distance, the stop moves to break-even and then trails 2.5x the hourly range behind the best price, so winners can run; there is no fixed take profit and no exit just because an indicator flips. Closes after 72 h at most. Liquidated about 9% against (the whole margin). 0.05% fee each side, funding estimated at 0.01% every 8 h. 6 h pause on a coin after a losing trade. If the server misses some minutes, it replays the missed Binance candles and fills stops at their own price.',
  },
  sqz: {
    name: '10x Squeeze Breakout', leverage: 10, marginUsd: 200, maxOpen: 4, tf: '1h', tfMs: 3600e3, cooldownH: 6,
    p: { bbK: 2, kcK: 1.5, need: 6, vol: 1.5, stopAtr: 1.5, stopMin: 0.012, stopMax: 0.03, trailAtr: 2.5, trailArm: 1.0, maxHoldH: 72 },
    rule: 'New 21 Dec, paper only. 10x leverage on the 50 largest crypto coins (no meme coins, stablecoins or wrapped copies), Binance prices. Looks for quiet coins about to move: on the 1 h chart the Bollinger bands (20, 2) sat inside the Keltner channels (20, 1.5x average range) on at least 6 of the previous 8 candles, a "squeeze". It enters when a 1 h candle then closes above the upper Bollinger band (long) or below the lower one (short) on at least 1.5x usual volume, if the 4 h 20-candle average is on the same side of the 50. At most 4 positions, US$200 margin each (US$2,000 position). Stop 1.5x the average hourly range away, between 1.2% and 3% (12% to 30% of margin). Once ahead by its stop distance, the stop moves to break-even and then trails 2.5x the hourly range behind the best price. No fixed take profit and no signal-flip exits. Closes after 72 h at most. Liquidated about 9% against. Same fees and funding estimate as the other leverage strategies, 6 h pause on a coin after a loss, and missed minutes are replayed from Binance candles.',
  },
  rev: {
    name: '5x Exhaustion Reversal', leverage: 5, marginUsd: 250, maxOpen: 4, tf: '15m', tfMs: 900e3, cooldownH: 4,
    p: { rsiLo: 25, rsiHi: 75, wick: 0.5, stopBuf: 0.004, stopMin: 0.01, stopMax: 0.035, maxHoldH: 12, move6h: 0.05 },
    rule: 'New 21 Dec, paper only. 5x leverage on the 50 largest crypto coins (no meme coins, stablecoins or wrapped copies), Binance prices. Built to make money in choppy markets, where breakouts fail: every 15 min it looks for exhaustion. Long when the coin fell at least 5% in the last 6 hours, RSI(14) on the 15 min chart hit 25 or lower, and the latest 15 min candle is green with a lower wick of at least half its range (sellers pushed hard and got rejected). Short on the mirror image: up at least 5% in 6 hours, RSI 75 or higher, red candle with an upper wick of at least half its range. Biggest 6 h move first, at most 4 positions, US$250 margin each (US$1,250 position). The stop sits just past the wick, between 1% and 3.5% away. Take profit is the 20-candle average on the 15 min chart (the bounce back to normal), and the trade closes after 12 h at most. Liquidated about 18% against. Same fees and funding estimate as the other leverage strategies, 4 h pause on a coin after a loss, and missed minutes are replayed from Binance candles.',
  },
  maj: {
    name: '15x Majors Momentum', leverage: 15, marginUsd: 250, maxOpen: 3, tf: '1h', tfMs: 3600e3, cooldownH: 6, majors: true,
    p: { stopAtr: 1.2, stopMin: 0.01, stopMax: 0.022, trailAtr: 3, trailArm: 1.0, maxHoldH: 96 },
    rule: 'New 21 Dec, paper only. 15x leverage, only on BTC, ETH, SOL, BNB and XRP, Binance prices. Trades only when the bigger trend and the hourly chart agree. Long: on the 4 h chart price is above the 50-candle average, the 20 average is above the 50, the 50 is above the 200 and MACD is above its signal; then on the 1 h chart price dipped to the 20-candle average within the last 3 candles and closed back above it as a green candle, with MACD rising and RSI between 50 and 72. Short on the mirror image in a 4 h downtrend. At most 3 positions, US$250 margin each (US$3,750 position). A tight stop 1.2x the average hourly range away, between 1% and 2.2% (15% to 33% of margin). Once ahead by its stop distance, the stop moves to break-even and then trails 3x the hourly range behind the best price, a wide trail so a strong trend can pay for several small losses. No signal-flip exits. Closes after 96 h at most. Liquidated about 6% against, always beyond the stop. Same fees and funding estimate as the other leverage strategies, 6 h pause on a coin after a loss, and missed minutes are replayed from Binance candles.',
  },
};
const KEYS = Object.keys(STRATS);
const dirOf = side => (side === 'short' ? -1 : 1);
const liqPctFor = lev => 1 / lev - 0.01;          // 1% maintenance buffer before the margin is gone

// ---------- Settings overrides (Settings > Strategies) ----------
// Mike can change a few numbers per strategy from the Settings page. They are saved in paper-config.json next to the
// paper data file. With no saved overrides every strategy runs exactly on the defaults above.
const fsO = require('fs');
const pathO = require('path');
const osO = require('os');
const PAPER_FILE_FOR_CFG = process.env.PAPER_FILE || pathO.join(osO.homedir(), 'cipher-data', 'papertrade.json');
const CONFIG_FILE = process.env.PAPER_CONFIG_FILE || pathO.join(pathO.dirname(PAPER_FILE_FOR_CFG), 'paper-config.json');
const LIMITS = {
  leverage: [1, 25], marginUsd: [20, 1000], maxOpen: [1, 10],
  stopMinPct: [0.2, 15], stopMaxPct: [0.3, 20], maxHoldH: [1, 720],
};
let OV = { strategies: {}, majors: null };
let ovMtime = -1;
function readOverrides() {
  try {
    const m = fsO.statSync(CONFIG_FILE).mtimeMs;
    if (m === ovMtime) return;
    const j = JSON.parse(fsO.readFileSync(CONFIG_FILE, 'utf8'));
    OV = { strategies: j && typeof j.strategies === 'object' && j.strategies ? j.strategies : {}, majors: Array.isArray(j && j.majors) && j.majors.length ? j.majors : null };
    ovMtime = m;
  } catch (e) {
    if (e.code !== 'ENOENT') console.warn('[agg] could not read strategy settings, using defaults:', e.message);
    OV = { strategies: {}, majors: null }; ovMtime = -1;
  }
}
function saveOverrides(next) {
  fsO.mkdirSync(pathO.dirname(CONFIG_FILE), { recursive: true });
  const tmp = CONFIG_FILE + '.tmp';
  fsO.writeFileSync(tmp, JSON.stringify(next, null, 1));
  fsO.renameSync(tmp, CONFIG_FILE);
  ovMtime = -1; readOverrides();
}
// Effective settings for one strategy: defaults plus any saved override.
function eff(key) {
  readOverrides();
  const base = STRATS[key];
  const o = (OV.strategies && OV.strategies[key]) || {};
  const p = { ...base.p };
  if (o.stopMinPct != null) p.stopMin = o.stopMinPct / 100;
  if (o.stopMaxPct != null) p.stopMax = o.stopMaxPct / 100;
  if (o.maxHoldH != null) p.maxHoldH = o.maxHoldH;
  return {
    ...base, p,
    leverage: o.leverage != null ? o.leverage : base.leverage,
    marginUsd: o.marginUsd != null ? o.marginUsd : base.marginUsd,
    maxOpen: o.maxOpen != null ? o.maxOpen : base.maxOpen,
    off: o.off === true,
  };
}
function effMajors() { readOverrides(); return OV.majors || MAJORS; }
function defaultsFor(key) {
  const b = STRATS[key];
  return { off: false, leverage: b.leverage, marginUsd: b.marginUsd, maxOpen: b.maxOpen, stopMinPct: +(b.p.stopMin * 100).toFixed(2), stopMaxPct: +(b.p.stopMax * 100).toFixed(2), maxHoldH: b.p.maxHoldH };
}
function publicPaperConfig() {
  readOverrides();
  const strategies = {};
  for (const k of KEYS) {
    const e = eff(k);
    strategies[k] = { name: STRATS[k].name, off: e.off, leverage: e.leverage, marginUsd: e.marginUsd, maxOpen: e.maxOpen, stopMinPct: +(e.p.stopMin * 100).toFixed(2), stopMaxPct: +(e.p.stopMax * 100).toFixed(2), maxHoldH: e.p.maxHoldH, defaults: defaultsFor(k), overrides: { ...((OV.strategies || {})[k] || {}) } };
  }
  return { strategies, majors: effMajors(), majorsDefault: MAJORS, limits: LIMITS };
}
class CfgBad extends Error { constructor(m) { super(m); this.status = 400; } }
function num(v, [lo, hi], label, int) {
  const n = Number(v);
  if (!Number.isFinite(n)) throw new CfgBad(label + ' must be a number');
  if (int && !Number.isInteger(n)) throw new CfgBad(label + ' must be a whole number');
  if (n < lo || n > hi) throw new CfgBad(label + ' must be between ' + lo + ' and ' + hi);
  return n;
}
// body: { strategies: { brk: { off, leverage, marginUsd, maxOpen, stopMinPct, stopMaxPct, maxHoldH } }, majors: "BTC, ETH" | [...] }
// A field set to null (or equal to the default) removes that override.
function applyPaperConfig(body) {
  readOverrides();
  if (!body || typeof body !== 'object') throw new CfgBad('Bad settings');
  const next = { strategies: JSON.parse(JSON.stringify(OV.strategies || {})), majors: OV.majors };
  if (body.strategies !== undefined) {
    if (!body.strategies || typeof body.strategies !== 'object') throw new CfgBad('Bad strategy settings');
    for (const [k, o] of Object.entries(body.strategies)) {
      if (!KEYS.includes(k)) throw new CfgBad('Unknown strategy ' + String(k).slice(0, 20));
      if (!o || typeof o !== 'object') throw new CfgBad('Bad settings for ' + k);
      const cur = { ...(next.strategies[k] || {}) };
      const d = defaultsFor(k);
      for (const f of ['leverage', 'marginUsd', 'maxOpen', 'stopMinPct', 'stopMaxPct', 'maxHoldH']) {
        if (o[f] === undefined) continue;
        if (o[f] === null || o[f] === '') { delete cur[f]; continue; }
        const v = num(o[f], LIMITS[f], STRATS[k].name + ' ' + f, f === 'maxOpen' || f === 'leverage');
        if (v === d[f]) delete cur[f]; else cur[f] = v;
      }
      if (o.off !== undefined) { if (o.off === true) cur.off = true; else delete cur.off; }
      if (Object.keys(cur).length) next.strategies[k] = cur; else delete next.strategies[k];
    }
  }
  if (body.majors !== undefined) {
    if (body.majors === null) next.majors = null;
    else {
      const list = Array.isArray(body.majors) ? body.majors : String(body.majors).split(/[\s,]+/);
      const syms = [...new Set(list.map(x => String(x).trim().toUpperCase()).filter(Boolean))];
      if (!syms.length) throw new CfgBad('Majors coin list needs at least one coin');
      if (syms.length > 15) throw new CfgBad('Majors coin list can have at most 15 coins');
      for (const s of syms) if (!/^[A-Z0-9]{2,15}$/.test(s)) throw new CfgBad('Bad coin symbol: ' + s.slice(0, 20));
      next.majors = syms.join(',') === MAJORS.join(',') ? null : syms;
    }
  }
  // check the result keeps every stop inside the liquidation distance
  const prev = OV;
  OV = { strategies: next.strategies, majors: next.majors };
  try {
    for (const k of KEYS) {
      const e = effNoReload(k);
      if (e.p.stopMin > e.p.stopMax) throw new CfgBad(STRATS[k].name + ': smallest stop cannot be bigger than the largest stop');
      if (e.p.stopMax >= liqPctFor(e.leverage)) throw new CfgBad(STRATS[k].name + ': at ' + e.leverage + 'x the largest stop must be under ' + (liqPctFor(e.leverage) * 100).toFixed(1) + '% (liquidation distance)');
    }
  } catch (e) { OV = prev; throw e; }
  OV = prev;
  saveOverrides({ strategies: next.strategies, majors: next.majors, updated: Date.now() });
  return publicPaperConfig();
}
function effNoReload(key) {
  const base = STRATS[key];
  const o = (OV.strategies && OV.strategies[key]) || {};
  const p = { ...base.p };
  if (o.stopMinPct != null) p.stopMin = o.stopMinPct / 100;
  if (o.stopMaxPct != null) p.stopMax = o.stopMaxPct / 100;
  if (o.maxHoldH != null) p.maxHoldH = o.maxHoldH;
  return { ...base, p, leverage: o.leverage != null ? o.leverage : base.leverage };
}
const liqPriceFor = (side, entry, lev) => entry * (1 - dirOf(side) * liqPctFor(lev));

// ---------- indicators ----------
function atr(c, n = 14) {
  const out = new Array(c.length).fill(null); let prev = null;
  for (let i = 1; i < c.length; i++) {
    const tr = Math.max(c[i][2] - c[i][3], Math.abs(c[i][2] - c[i - 1][4]), Math.abs(c[i][3] - c[i - 1][4]));
    if (i < n) { prev = (prev || 0) + tr; continue; }
    if (i === n) { prev = (prev + tr) / n; out[i] = prev; continue; }
    prev = (prev * (n - 1) + tr) / n; out[i] = prev;
  }
  return out;
}
function sma(a, n, i) { if (i < n - 1) return null; let s = 0; for (let k = i - n + 1; k <= i; k++) s += a[k]; return s / n; }
function stdev(a, n, i, m) { let s = 0; for (let k = i - n + 1; k <= i; k++) s += (a[k] - m) ** 2; return Math.sqrt(s / n); }
// index of the last candle of a series that had closed by time t
function idxAt(c, tfMs, t) { let lo = 0, hi = c.length - 1, ans = -1; while (lo <= hi) { const m = (lo + hi) >> 1; if (c[m][0] + tfMs <= t) { ans = m; lo = m + 1; } else hi = m - 1; } return ans; }
// Build the indicator set for one coin. d = { h1, h4, m15 } closed candles [openTime, o, h, l, c, quoteVolume]
function prep(d) {
  const p = {};
  for (const tf of ['m15', 'h1', 'h4']) {
    const c = d[tf]; if (!c) continue;
    const closes = c.map(x => x[4]);
    p[tf] = { c, closes, ema20: ind.ema(closes, 20), ema50: ind.ema(closes, 50), ema200: ind.ema(closes, 200), rsi: ind.rsi(closes), atr: atr(c), macd: ind.macd(closes) };
  }
  return p;
}

// ---------- signals (pure) ----------
// Each returns { side, stopPct, atrPct?, tp?, score } or null. i = index of the last closed candle on the strategy's timeframe.
function sigBrk(sym, i, p) {
  const st = eff('brk'), x = p.h1, c = x.c; if (i < 60 || !x.atr[i]) return null;
  let hi = -Infinity, lo = Infinity, vs = 0;
  for (let k = i - st.p.look; k < i; k++) { hi = Math.max(hi, c[k][2]); lo = Math.min(lo, c[k][3]); }
  for (let k = i - 20; k < i; k++) vs += c[k][5];
  const vr = vs > 0 ? c[i][5] / (vs / 20) : 0;
  if (vr < st.p.vol) return null;
  const t = c[i][0] + 3600e3, j = idxAt(p.h4.c, 4 * 3600e3, t); if (j < 50) return null;
  const up4 = p.h4.closes[j] > p.h4.ema50[j] && p.h4.ema20[j] > p.h4.ema50[j], dn4 = p.h4.closes[j] < p.h4.ema50[j] && p.h4.ema20[j] < p.h4.ema50[j];
  const a = x.atr[i] / c[i][4];
  const stopPct = Math.min(st.p.stopMax, Math.max(st.p.stopMin, st.p.stopAtr * a));
  if (c[i][4] > hi && up4 && x.ema20[i] > x.ema50[i]) return { side: 'long', stopPct, atrPct: a, score: vr, volRatio: vr };
  if (c[i][4] < lo && dn4 && x.ema20[i] < x.ema50[i]) return { side: 'short', stopPct, atrPct: a, score: vr, volRatio: vr };
  return null;
}
function bands(x, i, prm) {
  const m = sma(x.closes, 20, i); if (m == null || x.atr[i] == null) return null;
  const sd = stdev(x.closes, 20, i, m);
  return { m, up: m + prm.bbK * sd, dn: m - prm.bbK * sd, kup: m + prm.kcK * x.atr[i], kdn: m - prm.kcK * x.atr[i] };
}
function sigSqz(sym, i, p) {
  const st = eff('sqz'), x = p.h1, c = x.c; if (i < 60) return null;
  let sq = 0; for (let k = i - 8; k < i; k++) { const b = bands(x, k, st.p); if (b && b.up < b.kup && b.dn > b.kdn) sq++; }
  if (sq < st.p.need) return null;
  const b = bands(x, i, st.p); let vs = 0; for (let k = i - 20; k < i; k++) vs += c[k][5];
  const vr = vs > 0 ? c[i][5] / (vs / 20) : 0; if (vr < st.p.vol) return null;
  const a = x.atr[i] / c[i][4];
  const stopPct = Math.min(st.p.stopMax, Math.max(st.p.stopMin, st.p.stopAtr * a));
  const t = c[i][0] + 3600e3, j = idxAt(p.h4.c, 4 * 3600e3, t);
  const up4 = j > 50 && p.h4.ema20[j] > p.h4.ema50[j], dn4 = j > 50 && p.h4.ema20[j] < p.h4.ema50[j];
  if (c[i][4] > b.up && up4) return { side: 'long', stopPct, atrPct: a, score: vr, volRatio: vr, squeeze: sq };
  if (c[i][4] < b.dn && dn4) return { side: 'short', stopPct, atrPct: a, score: vr, volRatio: vr, squeeze: sq };
  return null;
}
function sigRev(sym, i, p) {
  const st = eff('rev'), x = p.m15, c = x.c; if (i < 60 || x.rsi[i] == null || x.rsi[i - 1] == null) return null;
  const [ts, o, h, l, cl] = c[i], rng = h - l; if (!(rng > 0)) return null;
  const rmin = Math.min(x.rsi[i], x.rsi[i - 1]), rmax = Math.max(x.rsi[i], x.rsi[i - 1]);
  const ch6 = cl / c[i - 24][4] - 1;
  const m = sma(x.closes, 20, i);
  const lw = (Math.min(o, cl) - l) / rng, uw = (h - Math.max(o, cl)) / rng;
  if (rmin <= st.p.rsiLo && lw >= st.p.wick && cl > o && ch6 <= -st.p.move6h) {
    const stopPct = Math.min(st.p.stopMax, Math.max(st.p.stopMin, (cl - l) / cl + st.p.stopBuf));
    return { side: 'long', stopPct, tp: m > cl ? m : null, score: -ch6, rsi: rmin, move6h: ch6 };
  }
  if (rmax >= st.p.rsiHi && uw >= st.p.wick && cl < o && ch6 >= st.p.move6h) {
    const stopPct = Math.min(st.p.stopMax, Math.max(st.p.stopMin, (h - cl) / cl + st.p.stopBuf));
    return { side: 'short', stopPct, tp: m < cl ? m : null, score: ch6, rsi: rmax, move6h: ch6 };
  }
  return null;
}
function sigMaj(sym, i, p) {
  const st = eff('maj'); if (!effMajors().includes(sym)) return null;
  const x = p.h1, c = x.c; if (i < 60 || !x.atr[i]) return null;
  const t = c[i][0] + 3600e3, j = idxAt(p.h4.c, 4 * 3600e3, t); if (j < 200) return null;
  const h4 = p.h4;
  const up4 = h4.closes[j] > h4.ema50[j] && h4.ema20[j] > h4.ema50[j] && h4.ema50[j] > h4.ema200[j] && h4.macd.hist[j] > 0;
  const dn4 = h4.closes[j] < h4.ema50[j] && h4.ema20[j] < h4.ema50[j] && h4.ema50[j] < h4.ema200[j] && h4.macd.hist[j] < 0;
  const a = x.atr[i] / c[i][4];
  const stopPct = Math.min(st.p.stopMax, Math.max(st.p.stopMin, st.p.stopAtr * a));
  const m = x.macd;
  let touchUp = false, touchDn = false;
  for (let k = i - 3; k <= i; k++) { if (c[k][3] <= x.ema20[k]) touchUp = true; if (c[k][2] >= x.ema20[k]) touchDn = true; }
  if (up4 && touchUp && c[i][4] > x.ema20[i] && c[i][4] > c[i][1] && m.hist[i] > m.hist[i - 1] && x.rsi[i] > 50 && x.rsi[i] < 72) return { side: 'long', stopPct, atrPct: a, score: 1 };
  if (dn4 && touchDn && c[i][4] < x.ema20[i] && c[i][4] < c[i][1] && m.hist[i] < m.hist[i - 1] && x.rsi[i] < 50 && x.rsi[i] > 28) return { side: 'short', stopPct, atrPct: a, score: 1 };
  return null;
}
const SIGNAL = { brk: sigBrk, sqz: sigSqz, rev: sigRev, maj: sigMaj };

// ---------- P&L math ----------
function openPosition(key, { symbol, name, pair, price, sig, now = Date.now(), margin }) {
  const st = eff(key), d = dirOf(sig.side), m = margin || st.marginUsd;
  const notional = m * st.leverage;
  const t = {
    kind: 'lev', strat: key, id: key + '-' + now + '-' + symbol, token: 'lev:' + symbol, symbol, name, pair, side: sig.side, leverage: st.leverage,
    url: 'https://www.tradingview.com/chart/?symbol=BINANCE:' + pair,
    margin: m, notional, qty: notional / price, entryPrice: price, openFee: notional * FEE,
    cost: m, funding: 0, fundingAt: now, openedAt: now, lastPrice: price, lastAt: now, best: price,
    stop: price * (1 - d * sig.stopPct), stopKind: 'stop', stopPct: sig.stopPct, atrPct: sig.atrPct || null,
    liqPrice: liqPriceFor(sig.side, price, st.leverage), takeProfit: null,
    entry: { stopPct: +(sig.stopPct * 100).toFixed(2), volRatio: sig.volRatio != null ? +sig.volRatio.toFixed(2) : undefined, rsi: sig.rsi != null ? +sig.rsi.toFixed(1) : undefined, move6hPct: sig.move6h != null ? +(sig.move6h * 100).toFixed(2) : undefined },
  };
  // reversal: take profit at the 15 min 20-candle average, kept as a % so it follows the actual fill price
  if (key === 'rev' && sig.tp && sig.ref > 0) { t.tpPct = Math.abs(sig.tp / sig.ref - 1); t.takeProfit = price * (1 + d * t.tpPct); }
  return t;
}
const unrealised = (t, price) => dirOf(t.side) * t.qty * (price - t.entryPrice);
function accrueFunding(t, price, now = Date.now()) {
  const dt = Math.max(0, now - (t.fundingAt || t.openedAt));
  t.funding = (t.funding || 0) + dirOf(t.side) * t.qty * price * FUNDING * (dt / (8 * 3600e3));
  t.fundingAt = now;
}
function positionValue(t, price) { return Math.max(0, t.margin + unrealised(t, price) - (t.funding || 0) - t.qty * price * FEE); }
function closeMath(t, price, liquidated) {
  const exitFee = liquidated ? 0 : t.qty * price * FEE;
  const proceeds = liquidated ? 0 : Math.max(0, t.margin + unrealised(t, price) - (t.funding || 0) - exitFee);
  const pnl = proceeds - t.margin - t.openFee;
  return { proceeds, exitFee, pnl, pnlPct: pnl / t.margin * 100, movePct: dirOf(t.side) * (price / t.entryPrice - 1) * 100 };
}
const stopReason = t => (t.stopKind === 'trail' ? 'Trailing stop' : t.stopKind === 'breakeven' ? 'Break-even stop' : 'Stop loss');
// Price update for one trade. Moves the trailing stop in the trade's favour only. Returns an exit reason or null.
function checkExit(t, price, now = Date.now()) {
  const st = eff(t.strat), prm = st.p, d = dirOf(t.side);
  t.best = d > 0 ? Math.max(t.best || t.entryPrice, price) : Math.min(t.best || t.entryPrice, price);
  if (d * (price - t.liqPrice) <= 0) return 'Liquidated';
  if (t.takeProfit && d * (price - t.takeProfit) >= 0) return 'Take profit';
  if (prm.trailAtr && t.atrPct > 0 && d * (t.best / t.entryPrice - 1) >= prm.trailArm * t.stopPct - 1e-12) {
    const be = t.entryPrice * (1 + d * 2 * FEE);
    const trail = t.best * (1 - d * prm.trailAtr * t.atrPct);
    const lvl = d > 0 ? Math.max(be, trail) : Math.min(be, trail);
    if (d * (lvl - t.stop) > 0) { t.stop = lvl; t.stopKind = d * (trail - be) > 0 ? 'trail' : 'breakeven'; }
  }
  if (d * (price - t.stop) <= 0) return stopReason(t);
  if (now - t.openedAt >= prm.maxHoldH * 3600e3) return 'Time limit (' + prm.maxHoldH + ' h)';
  return null;
}
// Replay missed candles after a server gap. candles oldest -> newest [openTime, open, high, low, close, closeTime].
// Worst case first inside each candle: the stop is checked before the favourable extreme.
function replayGap(t, candles) {
  const d = dirOf(t.side);
  for (const c of candles || []) {
    const [at, open, high, low, close, closeAt] = c;
    if (!(open > 0)) continue;
    const gapWhy = checkExit(t, open, at);
    if (gapWhy) return { price: open, reason: gapWhy, at };
    const adverse = d > 0 ? low : high, fav = d > 0 ? high : low;
    if (d * (adverse - t.liqPrice) <= 0 && d * (adverse - t.stop) <= 0 && d * (t.liqPrice - t.stop) > 0) return { price: t.liqPrice, reason: 'Liquidated', at };
    if (d * (adverse - t.stop) <= 0) return { price: t.stop, reason: stopReason(t), at };
    const favWhy = checkExit(t, fav, at);
    if (favWhy === 'Take profit') return { price: t.takeProfit, reason: favWhy, at };
    if (d * (close - t.stop) <= 0) return { price: t.stop, reason: stopReason(t), at };
    const endWhy = checkExit(t, close, closeAt || at);
    if (endWhy && endWhy.startsWith('Time limit')) return { price: close, reason: endWhy, at: closeAt || at };
  }
  return null;
}

// ---------- Engine ----------
const BN_HOSTS = ['https://api.binance.com', 'https://data-api.binance.vision'];
const CG = 'https://api.coingecko.com/api/v3';
function createAggLev({ getS, save, isLeader, syncFromDisk }) {
  let bnHost = BN_HOSTS[0], busy = false, lastErr = null;
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function getJson(url, label) {
    const r = await fetch(url, { signal: AbortSignal.timeout(12000), headers: { accept: 'application/json' } });
    if (!r.ok) { const e = new Error(label + ' HTTP ' + r.status); e.status = r.status; throw e; }
    return r.json();
  }
  async function bn(pathq) {
    let err;
    for (const h of [bnHost, ...BN_HOSTS.filter(x => x !== bnHost)]) {
      try { const j = await getJson(h + pathq, 'Binance'); if (h !== bnHost) { console.warn('[agg] switching Binance host to ' + h); bnHost = h; } return j; }
      catch (e) { err = e; if (e.status && ![403, 418, 451].includes(e.status) && e.status < 500) throw e; }
    }
    throw err;
  }
  async function klines(pair, interval, limit = 300) {
    const rows = await bn('/api/v3/klines?symbol=' + pair + '&interval=' + interval + '&limit=' + limit);
    const now = Date.now();
    return rows.filter(k => k[6] < now).map(k => [k[0], +k[1], +k[2], +k[3], +k[4], +k[7]]);
  }
  async function refreshUniverse(A) {
    try {
      const markets = await getJson(CG + '/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=150&page=1', 'CoinGecko');
      await sleep(3000);
      let memeIds = new Set(), stableIds = new Set();
      try { memeIds = new Set((await getJson(CG + '/coins/markets?vs_currency=usd&category=meme-token&order=market_cap_desc&per_page=250&page=1', 'CoinGecko')).map(c => c.id)); } catch (e) { console.warn('[agg] meme list unavailable, using built-in list', e.message); }
      await sleep(3000);
      try { stableIds = new Set((await getJson(CG + '/coins/markets?vs_currency=usd&category=stablecoins&order=market_cap_desc&per_page=250&page=1', 'CoinGecko')).map(c => c.id)); } catch (e) { console.warn('[agg] stablecoin list unavailable, using built-in list', e.message); }
      const syms = new Set((await bn('/api/v3/ticker/price')).map(x => x.symbol));
      A.universe = levMod.pickUniverse(markets, memeIds, stableIds, syms);
      A.universeAt = Date.now(); A.universeSource = 'CoinGecko';
    } catch (e) {
      console.warn('[agg] coin list refresh failed', e.message);
      if (!A.universe || !A.universe.length) { A.universe = FALLBACK_UNIVERSE.map((s, i) => ({ id: s.toLowerCase(), symbol: s, name: s, rank: i + 1, pair: s + 'USDT' })); A.universeSource = 'built-in list (CoinGecko unavailable)'; }
      A.universeAt = Date.now() - 23 * 3600e3;
    }
  }
  function closePos(st, t, price, reason, now = Date.now()) {
    if (!st.open.includes(t)) return; // never close twice
    const m = closeMath(t, price, reason === 'Liquidated');
    st.cash += m.proceeds;
    st.open = st.open.filter(x => x !== t);
    st.closed.unshift({ ...t, exitPrice: price, exitAt: now, proceeds: m.proceeds, exitFee: m.exitFee, pnl: m.pnl, pnlPct: m.pnlPct, movePct: m.movePct, reason });
    if (st.closed.length > 500) st.closed.length = 500;
    if (m.pnl < 0) { st.cooldown = st.cooldown || {}; st.cooldown[t.symbol] = now + eff(t.strat).cooldownH * 3600e3; }
  }
  const active = S => KEYS.filter(k => S.strategies[k]);

  async function manageOpen(S, S0) {
    const open = active(S).flatMap(k => S.strategies[k].open);
    if (!open.length) return;
    const pairs = [...new Set(open.map(t => t.pair))];
    const px = await bn('/api/v3/ticker/price?symbols=' + encodeURIComponent(JSON.stringify(pairs)));
    if (getS() !== S0) return;
    const pm = Object.fromEntries(px.map(x => [x.symbol, +x.price]));
    const now = Date.now();
    for (const k of active(S)) {
      const st = S.strategies[k];
      for (const t of [...st.open]) {
        const p = pm[t.pair]; if (!(p > 0)) continue;
        const since = t.lastAt || t.openedAt;
        if (now - since > GAP_MS) {
          try {
            const iv = now - since <= 16 * 3600e3 ? ['1m', 60e3] : ['5m', 300e3];
            const rows = await bn('/api/v3/klines?symbol=' + t.pair + '&interval=' + iv[0] + '&startTime=' + (since - iv[1]) + '&limit=1000');
            const hit = replayGap(t, rows.filter(r => r[0] + iv[1] > since && r[6] <= now).map(r => [r[0], +r[1], +r[2], +r[3], +r[4], r[6]]));
            if (hit) { const at = Math.min(now, Math.max(since, hit.at)); accrueFunding(t, hit.price, at); t.lastPrice = hit.price; t.lastAt = at; t.gapFill = true; closePos(st, t, hit.price, hit.reason, at); continue; }
          } catch (e) { console.warn('[agg] gap replay failed for ' + t.symbol, e.message); }
        }
        accrueFunding(t, p, now); t.lastPrice = p; t.lastAt = now;
        const why = checkExit(t, p, now);
        if (why) closePos(st, t, p, why, now);
      }
    }
    S.agg.lastPrice = now;
  }

  // Which strategies have a newly closed candle to judge (1 h strategies once an hour, the 15 min one every 15 min).
  function due(A, now) {
    return KEYS.filter(k => { const bar = Math.floor(now / STRATS[k].tfMs); return A.lastBar?.[k] !== bar; });
  }

  async function scan(S, S0, keys, now) {
    const A = S.agg;
    if (!A.universe || !A.universeAt || now - A.universeAt > 24 * 3600e3) await refreshUniverse(A);
    if (getS() !== S0) return;
    S.lev = S.lev || {}; if (A.universe && A.universe.length) S.lev.universe = A.universe; // My leverage coin list
    const coins = (A.universe || []).filter(c => c.pair);
    for (const sym of effMajors()) if (!coins.some(c => c.symbol === sym)) coins.push({ id: sym.toLowerCase(), symbol: sym, name: sym, pair: sym + 'USDT' });
    const need15 = keys.includes('rev'), need1h = keys.some(k => k !== 'rev');
    const data = {};
    for (const c of coins) {
      try {
        const d = {};
        if (need1h || need15) { d.h4 = await klines(c.pair, '4h', 300); await sleep(100); }
        if (need1h) { d.h1 = await klines(c.pair, '1h', 300); await sleep(100); }
        if (need15) { d.m15 = await klines(c.pair, '15m', 200); await sleep(100); }
        data[c.symbol] = { coin: c, p: prep(d) };
      } catch (e) { data[c.symbol] = { coin: c, err: e.message }; }
      if (getS() !== S0) return;
    }
    let prices = null;
    for (const key of keys) {
      const st = S.strategies[key]; if (!st) continue;
      const def = eff(key), tf = def.tf === '1h' ? 'h1' : 'm15';
      if (def.off) { A.lastBar = A.lastBar || {}; A.lastBar[key] = Math.floor(now / def.tfMs); continue; }
      const cands = []; let checked = 0, failed = 0;
      for (const { coin, p, err } of Object.values(data)) {
        if (def.majors && !effMajors().includes(coin.symbol)) continue;
        checked++;
        if (err || !p || !p[tf] || p[tf].c.length < 61) { failed++; continue; }
        const i = p[tf].c.length - 1;
        let s = null;
        try { s = SIGNAL[key](coin.symbol, i, p); } catch (e) { failed++; }
        if (s) cands.push({ ...s, symbol: coin.symbol, name: coin.name, pair: coin.pair, ref: p[tf].c[i][4], barAt: p[tf].c[i][0] });
      }
      cands.sort((a, b) => b.score - a.score);
      const opened = [], notes = [];
      for (const r of cands) {
        if (st.open.length >= def.maxOpen) { notes.push(r.symbol + ': max ' + def.maxOpen + ' open'); continue; }
        if (st.open.some(t => t.symbol === r.symbol)) continue;
        if ((st.cooldown?.[r.symbol] || 0) > now) { notes.push(r.symbol + ': cooling down after a loss'); continue; }
        // one entry per signal candle per coin
        if ((st.closed || []).some(t => t.symbol === r.symbol && t.openedAt >= r.barAt + def.tfMs)) continue;
        if (!prices) { try { prices = Object.fromEntries((await bn('/api/v3/ticker/price')).map(x => [x.symbol, +x.price])); } catch (e) { prices = {}; } }
        if (getS() !== S0) return;
        const price = prices[r.pair]; if (!(price > 0)) { notes.push(r.symbol + ': no live price'); continue; }
        let margin = def.marginUsd;
        if (st.cash < margin * (1 + def.leverage * FEE)) margin = Math.floor(st.cash / (1 + def.leverage * FEE));
        if (margin < 20) { notes.push(r.symbol + ': not enough cash'); continue; }
        const t = openPosition(key, { symbol: r.symbol, name: r.name, pair: r.pair, price, sig: r, now: Date.now(), margin });
        st.cash -= t.margin + t.openFee; st.open.push(t); opened.push(r.symbol + ' ' + r.side);
      }
      for (const [c, v] of Object.entries(st.cooldown || {})) if (!(v > now)) delete st.cooldown[c];
      A.scan = A.scan || {};
      A.scan[key] = { at: Date.now(), checked, failed, setups: cands.map(r => r.symbol + ' ' + r.side), opened, notes: notes.slice(0, 6), universeSource: A.universeSource };
      A.lastBar = A.lastBar || {}; A.lastBar[key] = Math.floor(now / def.tfMs);
    }
  }

  async function tick() {
    if (busy) return;
    syncFromDisk();
    if (!isLeader()) return;
    busy = true;
    const S0 = getS();
    try {
      const S = S0;
      if (!active(S).length) return;
      S.agg = S.agg || {};
      await manageOpen(S, S0);
      if (getS() !== S0) return;
      const now = Date.now();
      const keys = due(S.agg, now).filter(k => S.strategies[k]);
      // give the candle a few seconds to be published as closed
      if (keys.length && now % Math.min(...keys.map(k => STRATS[k].tfMs)) > 20e3) await scan(S, S0, keys, now);
      lastErr = null;
      if (getS() === S0) save();
    } catch (e) { lastErr = e.message; console.warn('[agg] tick failed', e.message); }
    finally { busy = false; }
  }
  function summarise(key, st) {
    const openVal = st.open.reduce((s, t) => s + positionValue(t, t.lastPrice || t.entryPrice), 0);
    const all = [...st.closed, ...st.open];
    const S = getS();
    return {
      openValue: openVal, equity: st.cash + openVal,
      longs: all.filter(t => t.side === 'long').length, shorts: all.filter(t => t.side === 'short').length,
      scan: (S.agg && S.agg.scan && S.agg.scan[key]) || null,
      open: st.open.map(t => { const p = t.lastPrice || t.entryPrice, u = unrealised(t, p) - (t.funding || 0) - t.openFee - t.qty * p * FEE; return { ...t, value: positionValue(t, p), upnl: u, pnlPct: u / t.margin * 100, movePct: dirOf(t.side) * (p / t.entryPrice - 1) * 100 }; }),
    };
  }
  return { tick, summarise, get error() { return lastErr; } };
}

module.exports = { eff, effMajors, publicPaperConfig, applyPaperConfig, CONFIG_FILE, STRATS, KEYS, MAJORS, TICK_MS, FEE, liqPctFor, liqPriceFor, atr, prep, idxAt, sigBrk, sigSqz, sigRev, sigMaj, SIGNAL, openPosition, unrealised, accrueFunding, positionValue, closeMath, checkExit, replayGap, createAggLev };
