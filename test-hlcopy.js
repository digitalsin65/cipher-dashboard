// Run: node test-hlcopy.js   (Copy top crypto traders: trader scoring, position diffs, copy decisions, exits, P&L)
const assert = require('assert');
const H = require('./hlcopy');
const near = (a, b, msg, tol = 1e-9) => assert.ok(Math.abs(a - b) <= tol, msg + ': got ' + a + ', expected ' + b);
const T0 = 1_800_000_000_000, DAY = 86400e3;
const majors = new Set(['BTC', 'ETH', 'SOL']);

// ---- Leaderboard pre-filter ----
const row = (av, m, wk, at, vlm) => ({ ethAddress: '0xABC', accountValue: String(av), displayName: null,
  windowPerformances: [['day', { pnl: '0', roi: '0', vlm: '0' }], ['week', { pnl: String(wk), roi: '0', vlm: '0' }], ['month', { pnl: String(m), roi: String(m / av), vlm: String(vlm) }], ['allTime', { pnl: String(at), roi: '1', vlm: '0' }]] });
let c = H.prefilterRow(row(100000, 20000, 1000, 50000, 1e6));
assert.ok(c && c.address === '0xabc' && c.monthPnl === 20000, 'good trader passes, address lower-cased');
assert.strictEqual(H.prefilterRow(row(10000, 2000, 0, 5000, 1e5)), null, 'account under US$25k');
assert.strictEqual(H.prefilterRow(row(100000, 2000, 0, 5000, 1e6)), null, 'month ROI under 5%');
assert.strictEqual(H.prefilterRow(row(100000, 20000, 0, -1, 1e6)), null, 'all-time loser');
assert.strictEqual(H.prefilterRow(row(100000, 20000, -20000, 50000, 1e6)), null, 'down over 10% this week');
assert.strictEqual(H.prefilterRow(row(100000, 20000, 0, 50000, 1e8)), null, 'traded 1000x account = market-making bot');
assert.strictEqual(H.prefilterRow(row(100000, 20000, 0, 50000, 5e4)), null, 'barely trades');

// ---- Leaderboard row text (streamed parsing) ----
assert.deepStrictEqual(JSON.parse(H.rowText('{"ethAddress": "0x1", "a": {"b": 1}},\n    ')), { ethAddress: '0x1', a: { b: 1 } }, 'middle row');
assert.deepStrictEqual(JSON.parse(H.rowText('{"ethAddress": "0x2", "x": null}\n  ]\n}')), { ethAddress: '0x2', x: null }, 'last row');

// ---- Fill scoring ----
const fill = (coin, oid, t, closedPnl = 0, px = 100, sz = 1) => ({ coin, oid, time: t, closedPnl: String(closedPnl), px: String(px), sz: String(sz) });
const now = T0 + 10 * DAY;
let fills = [];
for (let i = 0; i < 10; i++) fills.push(fill('BTC', i, T0 + i * DAY, i < 7 ? 50 : -20), fill('BTC', i, T0 + i * DAY, i < 7 ? 50 : -20)); // 2 fills per order
let r = H.scoreFills(fills, majors, now);
assert.ok(r.ok, 'profitable, active, majors-only trader passes');
assert.strictEqual(r.stats.closes, 10, 'closes counted per order, not per fill'); assert.strictEqual(r.stats.winRate, 70, 'win rate per order');
near(r.stats.closedPnl, 7 * 100 - 3 * 40, 'closed P/L');
assert.strictEqual(H.scoreFills(fills, majors, now + 5 * DAY).reason, 'idle', 'no fill in 48 h');
assert.strictEqual(H.scoreFills([], majors, now).reason, 'no recent trades');
const bot = Array.from({ length: 2000 }, (_, i) => fill('ETH', i, now - i * 60e3, i % 2 ? 5 : -1));
assert.strictEqual(H.scoreFills(bot, majors, now).reason, 'bot', '2,000 orders in a day and a half = bot');
const memes = fills.concat(Array.from({ length: 10 }, (_, i) => fill('kPEPE', 100 + i, now - i * 1e6, 0, 1000, 10)));
assert.strictEqual(H.scoreFills(memes, majors, now).reason, 'not majors', 'mostly meme volume');
const loser = fills.map(f => ({ ...f, closedPnl: String(-Math.abs(+f.closedPnl)) }));
assert.strictEqual(H.scoreFills(loser, majors, now).reason, 'losing on majors');
assert.strictEqual(H.scoreFills(fills.slice(0, 6), majors, T0 + 3 * DAY).reason, 'few trades', 'only 3 closes');

// ---- Positions and diffs ----
const ch = { assetPositions: [{ position: { coin: 'BTC', szi: '-2', entryPx: '50000' } }, { position: { coin: 'ETH', szi: '10', entryPx: '1500' } }, { position: { coin: 'SOL', szi: '0', entryPx: '60' } }] };
const pos = H.parsePositions(ch);
assert.deepStrictEqual(Object.keys(pos).sort(), ['BTC', 'ETH'], 'zero-size positions ignored');
assert.strictEqual(pos.BTC.side, 'short'); assert.strictEqual(pos.ETH.side, 'long');
assert.deepStrictEqual(H.diffPositions(null, pos), [], 'first look is only a baseline');
assert.deepStrictEqual(H.diffPositions(pos, pos), [], 'nothing new');
let d = H.diffPositions({ BTC: pos.BTC }, pos);
assert.strictEqual(d.length, 1); assert.strictEqual(d[0].coin, 'ETH'); assert.strictEqual(d[0].kind, 'opened');
d = H.diffPositions({ ...pos, BTC: { side: 'long', entryPx: 49000 } }, pos);
assert.strictEqual(d.length, 1); assert.strictEqual(d[0].kind, 'flipped'); assert.strictEqual(d[0].side, 'short');

// ---- Copy decisions ----
const st = { cash: 1000, open: [], closed: [], cooldown: {} };
const sig = { coin: 'ETH', side: 'long', entryPx: 1500 };
assert.ok(H.copyDecision(sig, { majors, st, mid: 1510, now: T0 }).ok, 'copies a fresh ETH long');
assert.ok(!H.copyDecision({ ...sig, coin: 'kPEPE' }, { majors, st, mid: 1, now: T0 }).ok, 'skips coins outside the big-coin list');
assert.ok(!H.copyDecision({ ...sig, coin: 'xyz:NVDA' }, { majors: new Set(['xyz:NVDA']), st, mid: 1, now: T0 }).ok, 'never copies stock perps');
assert.ok(/from their entry/.test(H.copyDecision(sig, { majors, st, mid: 1540, now: T0 }).reason), 'skips when price already >2% away');
assert.ok(!H.copyDecision(sig, { majors, st: { ...st, cash: 50 }, mid: 1500, now: T0 }).ok, 'not enough cash');
assert.ok(!H.copyDecision(sig, { majors, st: { ...st, cooldown: { 'hl:ETH': T0 + 1 } }, mid: 1500, now: T0 }).ok, 'cooling down after a loss');

// ---- Open, P&L, exits ----
let t = H.openCopy({ coin: 'ETH', side: 'long', price: 1500, leader: '0xa', leaderEntry: 1500, now: T0 });
near(t.margin, 100, 'US$100 margin'); near(t.notional, 500, '5x'); near(t.qty, 500 / 1500, 'qty'); near(t.openFee, 0.25, '0.05% open fee');
near(t.stop, 1440, '4% safety stop'); near(t.liqPrice, 1230, 'liquidation 18% against');
assert.ok(H.copyDecision(sig, { majors, st: { ...st, open: [t] }, mid: 1500, now: T0 }).reason.startsWith('already holding'), 'one copy per coin');
assert.strictEqual(H.priceExit(t, 1500, T0 + 60e3), null, 'no exit at entry');
assert.strictEqual(H.priceExit(t, 1440, T0), 'Stop loss');
assert.strictEqual(H.priceExit(t, 1200, T0), 'Liquidated');
assert.strictEqual(H.priceExit(t, 1500, T0 + 8 * DAY), 'Time limit (7 days)');
const s2 = H.openCopy({ coin: 'BTC', side: 'short', price: 50000, leader: '0xa', leaderEntry: 50000, now: T0 });
near(s2.stop, 52000, 'short stop 4% above'); assert.strictEqual(H.priceExit(s2, 52000, T0), 'Stop loss');
assert.strictEqual(H.leaderExit(t, undefined), null, 'unreadable trader: hold');
assert.strictEqual(H.leaderExit(t, { ETH: { side: 'long' } }), null, 'trader still long');
assert.strictEqual(H.leaderExit(t, {}), 'Copied trader closed');
assert.strictEqual(H.leaderExit(t, { ETH: { side: 'short' } }), 'Copied trader flipped');
const sum = H.summarise({ cash: 900, open: [{ ...t, lastPrice: 1530 }], closed: [] });
near(sum.open[0].movePct, 2, '+2% price'); near(sum.open[0].upnl, 10 - 0.25 - (500 / 1500) * 1530 * 0.0005, 'unrealised net of both fees');

// ---- Loading an old paper file retires the old strategies (archived) and starts the four new leverage strategies at US$1,000 ----
{
  const fs = require('fs'), os = require('os'), F = os.tmpdir() + '/paper-hltest-' + process.pid + '.json';
  const old = { started: T0, seen: {}, strategies: { fresh: { cash: 804, open: [], closed: [{ pnl: -5, exitAt: T0 }] }, lev: { cash: 1356, open: [], closed: [] }, hlcopy: { cash: 950, open: [], closed: [] } } };
  fs.writeFileSync(F, JSON.stringify(old));
  process.env.PAPER_FILE = F;
  const pt = require('./papertrade');
  const S = pt._state();
  assert.deepStrictEqual(Object.keys(S.strategies).sort(), ['brk', 'maj', 'rev', 'sqz'], 'old strategies retired');
  for (const k of Object.keys(S.strategies)) { near(S.strategies[k].cash, 1000, k + ' starts with US$1,000'); assert.strictEqual(S.strategies[k].closed.length, 0); }
  assert.ok(fs.readdirSync(os.tmpdir()).some(f => f.startsWith('paper-hltest-' + process.pid + '.json.retired-')), 'retired strategies archived to their own file');
  const arch = JSON.parse(fs.readFileSync(os.tmpdir() + '/' + fs.readdirSync(os.tmpdir()).find(f => f.startsWith('paper-hltest-' + process.pid + '.json.retired-')), 'utf8'));
  near(arch.strategies.fresh.cash, 804, 'archive keeps the old history');
  assert.ok(['brk', 'maj', 'rev', 'sqz'].every(k => pt._ownTimer(k)), 'new strategies are not touched by the meme price check');
  for (const f of fs.readdirSync(os.tmpdir())) if (f.startsWith('paper-hltest-' + process.pid)) try { fs.unlinkSync(os.tmpdir() + '/' + f); } catch (e) {}
}

console.log('test-hlcopy: all passed');
