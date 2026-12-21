// Run: node test-agglev.js   (aggressive leverage strategies: signals, stops, trailing, liquidation, gap replay, P&L)
const assert = require('assert');
const A = require('./agglev');
const near = (a, b, msg, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, msg + ' (got ' + a + ', want ' + b + ')');

// ---- settings ----
assert.deepStrictEqual(A.KEYS, ['brk', 'sqz', 'rev', 'maj']);
assert.deepStrictEqual(A.KEYS.map(k => A.STRATS[k].leverage), [10, 10, 5, 15]);
for (const [lev, want] of [[10, 0.09], [5, 0.19], [15, 1 / 15 - 0.01]]) near(A.liqPctFor(lev), want, 'liquidation distance at ' + lev + 'x');
for (const k of A.KEYS) assert.ok(A.STRATS[k].p.stopMax < A.liqPctFor(A.STRATS[k].leverage), k + ': widest stop is inside liquidation');

// ---- opening and P&L ----
const t = A.openPosition('brk', { symbol: 'SOL', name: 'Solana', pair: 'SOLUSDT', price: 100, sig: { side: 'long', stopPct: 0.02, atrPct: 0.013 }, now: 1e12 });
assert.strictEqual(t.kind, 'lev'); assert.strictEqual(t.leverage, 10); assert.strictEqual(t.margin, 200); assert.strictEqual(t.notional, 2000);
near(t.stop, 98, 'stop 2% below'); near(t.liqPrice, 91, 'liquidation 9% below'); near(t.openFee, 1, 'open fee 0.05% of 2,000');
let m = A.closeMath(t, 103, false);
near(m.pnl, 60 - 1 - 20 * 103 * 0.0005, '+3% at 10x on US$200 margin, minus both fees');
m = A.closeMath(t, 80, true);
assert.strictEqual(m.proceeds, 0); near(m.pnl, -201, 'liquidation loses the margin plus the open fee, never more');
const s = A.openPosition('maj', { symbol: 'BTC', name: 'Bitcoin', pair: 'BTCUSDT', price: 100, sig: { side: 'short', stopPct: 0.015, atrPct: 0.012 }, now: 1e12 });
near(s.stop, 101.5, 'short stop above'); near(s.liqPrice, 100 * (1 + 1 / 15 - 0.01), 'short liquidation above');
assert.strictEqual(s.notional, 3750);

// ---- exits: trailing only moves in favour, no signal-flip exits ----
const t2 = A.openPosition('brk', { symbol: 'SOL', name: 'Solana', pair: 'SOLUSDT', price: 100, sig: { side: 'long', stopPct: 0.02, atrPct: 0.01 }, now: Date.now() });
assert.strictEqual(A.checkExit(t2, 99), null); near(t2.stop, 98, 'stop unchanged while under the arm level');
assert.strictEqual(A.checkExit(t2, 102.1), null, '+2.1% arms the trail');
assert.ok(t2.stop > 100, 'stop moved to at least break-even'); 
const st1 = t2.stop;
A.checkExit(t2, 101);
assert.ok(t2.stop >= st1, 'trailing stop never moves down');
assert.strictEqual(A.checkExit(t2, t2.stop - 0.001), t2.stopKind === 'trail' ? 'Trailing stop' : 'Break-even stop');
const t3 = A.openPosition('brk', { symbol: 'SOL', name: 'x', pair: 'SOLUSDT', price: 100, sig: { side: 'long', stopPct: 0.02, atrPct: 0.01 }, now: Date.now() });
assert.strictEqual(A.checkExit(t3, 97.9), 'Stop loss');
assert.strictEqual(A.checkExit(t3, 90.5), 'Liquidated');
const t4 = A.openPosition('brk', { symbol: 'SOL', name: 'x', pair: 'SOLUSDT', price: 100, sig: { side: 'long', stopPct: 0.02, atrPct: 0.01 }, now: Date.now() - 73 * 3600e3 });
assert.match(A.checkExit(t4, 100.5), /Time limit/);
// reversal take profit at the 20-candle average
const r = A.openPosition('rev', { symbol: 'ARB', name: 'x', pair: 'ARBUSDT', price: 50, sig: { side: 'long', stopPct: 0.015, tp: 51, ref: 50 }, now: Date.now() });
near(r.takeProfit, 51, 'reversal take profit');
assert.strictEqual(A.checkExit(r, 51.01), 'Take profit');
const rs = A.openPosition('rev', { symbol: 'ARB', name: 'x', pair: 'ARBUSDT', price: 50, sig: { side: 'short', stopPct: 0.015, tp: 49, ref: 50 }, now: Date.now() });
near(rs.takeProfit, 49, 'short take profit below'); near(rs.stop, 50.75, 'short stop above');

// ---- gap replay fills at the stop, not at the later price ----
const g = A.openPosition('maj', { symbol: 'ETH', name: 'x', pair: 'ETHUSDT', price: 100, sig: { side: 'long', stopPct: 0.015, atrPct: 0.012 }, now: 1e12 });
const hit = A.replayGap(g, [[1e12 + 60e3, 99.5, 99.6, 97.0, 97.5, 1e12 + 120e3], [1e12 + 120e3, 97.5, 97.6, 96, 96.2, 1e12 + 180e3]]);
assert.ok(hit && hit.reason === 'Stop loss', 'gap through the stop is a stop loss'); near(hit.price, 98.5, 'filled at the stop price');
const g2 = A.openPosition('maj', { symbol: 'ETH', name: 'x', pair: 'ETHUSDT', price: 100, sig: { side: 'short', stopPct: 0.015, atrPct: 0.012 }, now: 1e12 });
const hit2 = A.replayGap(g2, [[1e12 + 60e3, 102, 102.2, 101.9, 102.1, 1e12 + 120e3]]);
assert.ok(hit2 && hit2.reason === 'Stop loss', 'short opened beyond its stop'); near(hit2.price, 102, 'filled at the open');

// ---- signals ----
// build synthetic 1 h candles
function candles(n, fn, step = 3600e3, start = 0) { const out = []; for (let i = 0; i < n; i++) { const c = fn(i); out.push([start + i * step, c[0], c[1], c[2], c[3], c[4]]); } return out; }
// flat range then a strong breakout candle on 3x volume, with a rising 4 h trend
const h1 = candles(120, i => { const base = 100 + Math.sin(i / 3) * 0.5; return i < 119 ? [base, base + 0.6, base - 0.6, base + 0.1, 1000] : [100.2, 104, 100.1, 103.8, 3000]; });
const h4 = candles(120, i => { const b = 80 + i * 0.2; return [b, b + 0.5, b - 0.5, b + 0.3, 5000]; }, 4 * 3600e3, -(120 * 4 * 3600e3) + 120 * 3600e3);
let p = A.prep({ h1, h4 });
let sig = A.sigBrk('SOL', 119, p);
assert.ok(sig && sig.side === 'long', 'breakout above the 24 h high on heavy volume in a 4 h uptrend is a long');
assert.ok(sig.stopPct >= 0.015 && sig.stopPct <= 0.035, 'stop within limits');
const h1lowvol = h1.map((c, i) => i === 119 ? [...c.slice(0, 5), 1100] : c);
assert.strictEqual(A.sigBrk('SOL', 119, A.prep({ h1: h1lowvol, h4 })), null, 'breakout on ordinary volume is skipped');
const h4down = candles(120, i => { const b = 120 - i * 0.2; return [b, b + 0.5, b - 0.5, b - 0.3, 5000]; }, 4 * 3600e3, -(120 * 4 * 3600e3) + 120 * 3600e3);
assert.strictEqual(A.sigBrk('SOL', 119, A.prep({ h1, h4: h4down })), null, 'long breakout against a 4 h downtrend is skipped');

// reversal: 6 h slide, then a green candle with a long lower wick at low RSI
const m15 = candles(100, i => { const b = 100 - i * 0.25; return [b + 0.1, b + 0.2, b - 0.3, b - 0.2, 1000]; }, 900e3);
const last = m15.length - 1, prevClose = m15[last - 1][4];
m15[last] = [m15[last][0], prevClose, prevClose + 0.3, prevClose - 3, prevClose + 0.2, 3000];
sig = A.sigRev('ARB', last, A.prep({ m15 }));
assert.ok(sig && sig.side === 'long', 'capitulation wick after a 6 h drop is a reversal long');
assert.ok(sig.stopPct >= 0.01 && sig.stopPct <= 0.035);
assert.ok(sig.tp > m15[last][4], 'take profit at the average above');
const m15flat = candles(100, i => [100, 100.2, 99.8, 100.05, 1000], 900e3);
assert.strictEqual(A.sigRev('ARB', 99, A.prep({ m15: m15flat })), null, 'flat market: no reversal');

// majors only
assert.strictEqual(A.sigMaj('DOGE', 119, p), null, 'majors strategy ignores other coins');

console.log('aggressive leverage strategies: all tests passed');
