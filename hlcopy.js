// Copy top crypto traders: watch 10 to 20 profitable traders on Hyperliquid (a big crypto perpetuals exchange where every
// account's positions are public) and copy their new longs and shorts on large-cap coins with fake money.
// Read-only public data, no key, no account, no real orders.
//
// Data (free, no key):
//  - https://stats-data.hyperliquid.xyz/Mainnet/leaderboard: every trader's account value and day/week/month/all-time P/L
//    (about 40 MB, read once a day as a stream so it never sits in memory whole).
//  - POST https://api.hyperliquid.xyz/info: userFills (their last 2,000 fills, to score them), clearinghouseState (their open
//    positions, polled every minute) and allMids (mid prices for every coin, used as our fill price).
const lev = require('./leverage');

const HL = {
  marginUsd: 100,            // per copy trade -> US$500 position at 5x
  leverage: lev.LEV.leverage,
  maxOpen: 6,
  stopPct: 0.04,             // safety stop 4% against our entry (= -20% of margin at 5x), even if the trader holds on
  maxMovePct: 0.02,          // skip a signal if the price is already more than 2% away from the trader's entry
  maxHoldH: 7 * 24,          // last-resort close
  cooldownH: 6,              // no new copy of a coin for 6 h after our stop or liquidation on it
  watchMax: 20,
  candidates: 250,           // best leaderboard rows checked in detail each day (about 1 in 12 passes; most are bots or idle)
  scorePerTick: 5,           // userFills calls per minute while scoring (weight 20 each; the limit is 1,200 a minute), so about 50 min a day
  rescoreMs: 24 * 3600e3,
  // leaderboard pre-filter
  minAccount: 25000, maxAccount: 50e6,
  minMonthRoi: 0.05,         // at least +5% this month...
  minMonthVlmX: 1, maxMonthVlmX: 150, // ...traded at least 1x and at most 150x their account this month (more looks like a market-making bot)
  // detailed check on their fills
  activeH: 48,               // needs a fill in the last 48 h
  maxFillsPerDay: 400,       // more than this many fills a day (one order can fill in dozens of pieces)...
  maxOrdersPerDay: 40,       // ...or orders a day is a bot
  minMajorShare: 0.5,        // at least half their volume in coins we can copy
  minCloses: 5, minWinRate: 40, // closing orders on those coins: at least 5, at least 40% in profit, positive total
  pollMs: 60e3,
  info: 'https://api.hyperliquid.xyz/info',
  leaderboard: 'https://stats-data.hyperliquid.xyz/Mainnet/leaderboard',
};
const FALLBACK_MAJORS = 'BTC ETH SOL XRP BNB ADA LINK AVAX DOGE TRX LTC BCH DOT NEAR SUI APT ARB OP UNI AAVE ATOM INJ TON TAO ENA ONDO HBAR XLM ETC FIL'.split(' ');
const dirOf = side => (side === 'short' ? -1 : 1);
const short = a => String(a || '').slice(0, 6) + '…' + String(a || '').slice(-4);

// ---------- Scoring (pure, unit tested) ----------
// One leaderboard row -> candidate, or null if it fails the cheap filters.
function prefilterRow(row) {
  if (!row || !row.ethAddress || !Array.isArray(row.windowPerformances)) return null;
  const w = Object.fromEntries(row.windowPerformances);
  const av = +row.accountValue, m = w.month || {}, a = w.allTime || {}, wk = w.week || {};
  const mp = +m.pnl, mr = +m.roi, mv = +m.vlm, ap = +a.pnl, wp = +wk.pnl;
  if (!(av >= HL.minAccount && av <= HL.maxAccount)) return null;
  if (!(mp > 0 && ap > 0 && mr >= HL.minMonthRoi)) return null;
  if (!(wp > -0.1 * av)) return null; // not in the middle of a bad week
  const vx = mv / av;
  if (!(vx >= HL.minMonthVlmX && vx <= HL.maxMonthVlmX)) return null;
  return { address: row.ethAddress.toLowerCase(), name: row.displayName || null, accountValue: av, monthPnl: mp, monthRoi: mr, weekPnl: wp, allTimePnl: ap, allTimeRoi: +a.roi, monthVlmX: +vx.toFixed(1) };
}
// A trader's recent fills -> { ok, reason, stats }. majors: Set of coin names we copy.
function scoreFills(fills, majors, now = Date.now()) {
  if (!Array.isArray(fills) || !fills.length) return { ok: false, reason: 'no recent trades' };
  const times = fills.map(f => +f.time).filter(Boolean);
  const last = Math.max(...times), first = Math.min(...times);
  const days = Math.max(1, (now - first) / 86400e3);
  const fillsPerDay = fills.length / days;
  // one order often fills in many pieces, so count orders (by order id), not fills
  const orders = new Set(fills.map(f => f.oid != null ? f.oid : f.hash || f.time));
  const ordersPerDay = orders.size / days;
  let vol = 0, majVol = 0, closedPnl = 0;
  const closeBy = new Map();
  for (const f of fills) {
    const n = Math.abs(+f.px * +f.sz) || 0; vol += n;
    if (!majors.has(f.coin)) continue;
    majVol += n;
    const c = +f.closedPnl || 0;
    if (c !== 0) { const k = f.oid != null ? f.oid : f.hash || f.time; closeBy.set(k, (closeBy.get(k) || 0) + c); closedPnl += c; }
  }
  const closes = closeBy.size, wins = [...closeBy.values()].filter(v => v > 0).length;
  const stats = { lastFillAt: last, fillsPerDay: +fillsPerDay.toFixed(1), ordersPerDay: +ordersPerDay.toFixed(1), majorShare: vol ? +(majVol / vol).toFixed(2) : 0, closes, winRate: closes ? +(wins / closes * 100).toFixed(0) : null, closedPnl: +closedPnl.toFixed(0), days: +days.toFixed(1) };
  if (now - last > HL.activeH * 3600e3) return { ok: false, reason: 'idle', stats };
  if (fillsPerDay > HL.maxFillsPerDay || ordersPerDay > HL.maxOrdersPerDay) return { ok: false, reason: 'bot', stats };
  if (stats.majorShare < HL.minMajorShare) return { ok: false, reason: 'not majors', stats };
  if (closes < HL.minCloses) return { ok: false, reason: 'few trades', stats };
  if (stats.winRate < HL.minWinRate || closedPnl <= 0) return { ok: false, reason: 'losing on majors', stats };
  return { ok: true, stats };
}
const REASON_LABELS = { idle: 'no trade in 48 h', bot: 'too many trades a day (bot)', 'not majors': 'mostly trade coins we don\'t copy', 'few trades': 'too few closed trades on big coins',
  'losing on majors': 'losing on big coins', 'no recent trades': 'no recent trades', unavailable: 'data unavailable' };

// ---------- Copy logic (pure, unit tested) ----------
// clearinghouseState -> { COIN: { side, entryPx, size } } (one-way positions only, coins without a dex prefix)
function parsePositions(ch) {
  const out = {};
  for (const ap of (ch && ch.assetPositions) || []) {
    const p = ap && ap.position; if (!p || !p.coin) continue;
    const szi = +p.szi; if (!szi) continue;
    out[p.coin] = { side: szi > 0 ? 'long' : 'short', entryPx: +p.entryPx, size: Math.abs(szi) };
  }
  return out;
}
// New long/short since the last snapshot (a fresh position or a flip). No previous snapshot = baseline, no signals.
function diffPositions(prev, cur) {
  if (!prev || !cur) return [];
  const out = [];
  for (const [coin, p] of Object.entries(cur)) {
    const was = prev[coin];
    if (!was) out.push({ coin, side: p.side, entryPx: p.entryPx, kind: 'opened' });
    else if (was.side !== p.side) out.push({ coin, side: p.side, entryPx: p.entryPx, kind: 'flipped' });
  }
  return out;
}
// Should we copy this signal? ctx: { majors, st, mid, now }
function copyDecision(sig, { majors, st, mid, now = Date.now() }) {
  if (String(sig.coin).includes(':') || !majors.has(sig.coin)) return { ok: false, reason: 'not a big coin we copy' };
  if (st.open.some(t => t.coin === sig.coin)) return { ok: false, reason: 'already holding ' + sig.coin };
  if ((st.cooldown?.['hl:' + sig.coin] || 0) > now) return { ok: false, reason: 'cooling down after a loss' };
  if (st.open.length >= HL.maxOpen) return { ok: false, reason: 'max ' + HL.maxOpen + ' positions open' };
  if (st.cash < HL.marginUsd * (1 + HL.leverage * lev.LEV.feePct)) return { ok: false, reason: 'not enough cash' };
  if (!(mid > 0)) return { ok: false, reason: 'no live price' };
  if (sig.entryPx > 0 && Math.abs(mid / sig.entryPx - 1) > HL.maxMovePct) return { ok: false, reason: 'price already ' + (Math.abs(mid / sig.entryPx - 1) * 100).toFixed(1) + '% from their entry' };
  return { ok: true };
}
function openCopy({ coin, side, price, leader, leaderEntry, now = Date.now() }) {
  const notional = HL.marginUsd * HL.leverage, d = dirOf(side);
  return {
    kind: 'hl', id: 'hl-' + now + '-' + coin, token: 'hl:' + coin, coin, symbol: coin, name: coin + ' perpetual', side, leverage: HL.leverage,
    url: 'https://app.hyperliquid.xyz/trade/' + encodeURIComponent(coin),
    margin: HL.marginUsd, notional, qty: notional / price, entryPrice: price, openFee: notional * lev.LEV.feePct,
    cost: HL.marginUsd, funding: 0, fundingAt: now, openedAt: now, lastPrice: price, best: price,
    stop: price * (1 - d * HL.stopPct), stopKind: 'stop', liqPrice: lev.liqPrice(side, price),
    copy: { leader, leaderEntry },
  };
}
// Price-based exits: liquidation, safety stop, time limit.
function priceExit(t, price, now = Date.now()) {
  const d = dirOf(t.side);
  t.best = d > 0 ? Math.max(t.best || t.entryPrice, price) : Math.min(t.best || t.entryPrice, price);
  if (d * (price - t.liqPrice) <= 0) return 'Liquidated';
  if (d * (price - t.stop) <= 0) return 'Stop loss';
  if (now - t.openedAt > HL.maxHoldH * 3600e3) return 'Time limit (7 days)';
  return null;
}
// Exit when the copied trader has closed or flipped. cur: their positions this minute (undefined if we couldn't read them).
function leaderExit(t, cur) {
  if (!cur) return null;
  const p = cur[t.coin];
  if (!p) return 'Copied trader closed';
  if (p.side !== t.side) return 'Copied trader flipped';
  return null;
}
function summarise(st) {
  const open = st.open.map(t => { const p = t.lastPrice || t.entryPrice, u = lev.unrealised(t, p) - (t.funding || 0) - t.openFee - t.qty * p * lev.LEV.feePct; return { ...t, value: lev.positionValue(t, p), upnl: u, pnlPct: u / t.margin * 100, movePct: dirOf(t.side) * (p / t.entryPrice - 1) * 100 }; });
  const all = [...st.closed, ...st.open];
  return { openValue: open.reduce((s, t) => s + t.value, 0), open, longs: all.filter(t => t.side === 'long').length, shorts: all.filter(t => t.side === 'short').length };
}

// ---------- Engine ----------
function createHlCopy({ getS, save, isLeader, syncFromDisk, key = 'hlcopy' }) {
  let busy = false, lastErr = null;
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function info(body) {
    const r = await fetch(HL.info, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error('Hyperliquid HTTP ' + r.status);
    return r.json();
  }
  // Stream the leaderboard and keep only rows that pass prefilterRow, so the 40 MB file is never parsed in one go.
  async function leaderboard() {
    const r = await fetch(HL.leaderboard, { signal: AbortSignal.timeout(120000) });
    if (!r.ok) throw new Error('leaderboard HTTP ' + r.status);
    const dec = new TextDecoder(), out = [];
    // rows look like {"ethAddress": ...} (the file may be pretty-printed); find where each row starts
    const mark = (str, from) => { const re = /\{\s*"ethAddress"/g; re.lastIndex = from; const m = re.exec(str); return m ? m.index : -1; };
    let buf = '', rows = 0;
    const take = seg => { try { const row = JSON.parse(seg); rows++; const c = prefilterRow(row); if (c) out.push(c); } catch (e) {} };
    for await (const chunk of r.body) {
      buf += dec.decode(chunk, { stream: true });
      let i = mark(buf, 0), j;
      while (i >= 0 && (j = mark(buf, i + 1)) > 0) { take(rowText(buf.slice(i, j))); i = j; }
      buf = i >= 0 ? buf.slice(i) : buf.slice(-40);
    }
    buf += dec.decode();
    if (mark(buf, 0) === 0) take(rowText(buf));
    return { rows, cands: out };
  }
  function majorsOf(S, mids) {
    const u = (S.lev && S.lev.universe && S.lev.universe.length) ? S.lev.universe.filter(c => c.pair).map(c => c.symbol) : FALLBACK_MAJORS;
    return new Set(u.filter(s => !mids || mids[s] != null));
  }
  function closePos(st, t, price, reason, now = Date.now()) {
    const m = lev.closeMath(t, price, reason === 'Liquidated');
    st.cash += m.proceeds;
    st.open = st.open.filter(x => x !== t);
    st.closed.unshift({ ...t, exitPrice: price, exitAt: now, proceeds: m.proceeds, exitFee: m.exitFee, pnl: m.pnl, pnlPct: m.pnlPct, movePct: m.movePct, reason });
    if (st.closed.length > 500) st.closed.length = 500;
    // pause the coin only after our own stop or liquidation; when the trader closes or flips we keep following them
    if (m.pnl < 0 && (reason === 'Stop loss' || reason === 'Liquidated')) { st.cooldown = st.cooldown || {}; st.cooldown['hl:' + t.coin] = now + HL.cooldownH * 3600e3; }
  }
  async function scoreStep(H, majors, now) {
    // daily: read the leaderboard and queue the best candidates
    if (!H.queue.length && (!H.scoredAt || now - H.scoredAt >= HL.rescoreMs)) {
      try {
        const { rows, cands } = await leaderboard();
        cands.sort((a, b) => b.monthPnl - a.monthPnl);
        H.queue = cands.slice(0, HL.candidates); H.pending = []; H.rejects = {}; H.boardRows = rows; H.boardPassed = cands.length;
        H.scoredAt = now; H.scoreStarted = now;
      } catch (e) { H.scoredAt = now - HL.rescoreMs + 3600e3; throw new Error('leaderboard: ' + e.message); } // retry in an hour
      return;
    }
    if (!H.queue.length) return;
    for (let n = 0; n < HL.scorePerTick && H.queue.length; n++) {
      const c = H.queue.shift();
      let res;
      try { res = scoreFills(await info({ type: 'userFills', user: c.address }), majors, now); } catch (e) { res = { ok: false, reason: 'unavailable' }; }
      if (res.ok) {
        const w = { ...c, ...res.stats, scoredAt: now };
        H.pending.push(w);
        // while the list is short (first run), start watching a trader as soon as they pass
        if (H.watch.length < HL.watchMax && !H.watch.some(x => x.address === w.address)) H.watch.push({ ...w, addedAt: now });
      }
      else { H.rejects[res.reason] = (H.rejects[res.reason] || 0) + 1; H.rejected = H.rejected || {}; H.rejected[c.address] = res.reason; }
      await sleep(300);
    }
    if (H.queue.length) return;
    // finished: the new watchlist is the best passing traders by this month's P/L
    const errs = H.rejects.unavailable || 0;
    if (!H.pending.length && errs > HL.candidates / 2 && H.watch.length) return; // data outage: keep the old list
    const next = H.pending.sort((a, b) => b.monthPnl - a.monthPnl).slice(0, HL.watchMax);
    const keep = new Set(next.map(x => x.address));
    for (const w of H.watch) if (!keep.has(w.address)) H.dropped.unshift({ address: w.address, droppedAt: now, reason: REASON_LABELS[(H.rejected || {})[w.address]] || 'fell out of the top ' + HL.watchMax });
    H.dropped = H.dropped.slice(0, 20);
    const old = Object.fromEntries(H.watch.map(w => [w.address, w]));
    H.watch = next.map(w => ({ ...w, addedAt: (old[w.address] && old[w.address].addedAt) || now }));
    H.rejected = {};
  }
  async function tick() {
    if (busy) return;
    syncFromDisk();
    if (!isLeader()) return;
    busy = true;
    const S0 = getS();
    try {
      const S = S0, st = S.strategies[key];
      if (!st) return;
      S.hl = S.hl || {};
      const H = S.hl, now = Date.now();
      lastErr = null;
      H.watch = H.watch || []; H.snap = H.snap || {}; H.queue = H.queue || []; H.pending = H.pending || []; H.rejects = H.rejects || {}; H.dropped = H.dropped || []; H.signals = H.signals || [];
      const mids = await info({ type: 'allMids' });
      if (getS() !== S0) return;
      const majors = majorsOf(S, mids);
      H.majors = majors.size;
      try { await scoreStep(H, majors, now); } catch (e) { lastErr = e.message; console.warn('[hlcopy]', e.message); }
      if (getS() !== S0) return;
      // every minute: read positions of watched traders, and of any trader we still hold a copy of
      const watched = new Set(H.watch.map(w => w.address));
      const addrs = [...new Set([...watched, ...st.open.map(t => t.copy.leader)])];
      const cur = {}, sigs = [];
      for (const a of addrs) {
        try {
          const ch = await info({ type: 'clearinghouseState', user: a });
          const pos = parsePositions(ch);
          const prev = H.snap[a];
          // a snapshot older than 15 min (restart or another copy was leading) is only a baseline
          if (watched.has(a) && prev && now - prev.at < 15 * 60e3) for (const s of diffPositions(prev.pos, pos)) sigs.push({ ...s, leader: a });
          H.snap[a] = { at: now, pos }; cur[a] = pos;
          const w = H.watch.find(x => x.address === a); if (w) w.liveValue = +(ch.marginSummary && ch.marginSummary.accountValue) || w.liveValue || null;
        } catch (e) { /* unreadable this minute: no exits or entries from this trader */ }
        await sleep(150);
        if (getS() !== S0) return;
      }
      for (const a of Object.keys(H.snap)) if (!addrs.includes(a)) delete H.snap[a];
      // exits: price first (liquidation, stop, time), then the trader closing or flipping
      for (const t of [...st.open]) {
        const p = +mids[t.coin];
        if (p > 0) { lev.accrueFunding(t, p, now); t.lastPrice = p; t.lastAt = now; const why = priceExit(t, p, now); if (why) { closePos(st, t, p, why, now); continue; } }
        const lw = leaderExit(t, cur[t.copy.leader]);
        if (lw) closePos(st, t, t.lastPrice || t.entryPrice, lw, now);
      }
      // entries
      for (const s of sigs) {
        const mid = +mids[s.coin];
        const d = copyDecision(s, { majors, st, mid, now });
        H.signals.unshift({ at: now, leader: s.leader, coin: s.coin, side: s.side, kind: s.kind, entryPx: s.entryPx, mid: mid || null, copied: d.ok, note: d.ok ? 'copied' : d.reason });
        if (!d.ok) continue;
        const t = openCopy({ coin: s.coin, side: s.side, price: mid, leader: s.leader, leaderEntry: s.entryPx, now });
        st.cash -= t.margin + t.openFee; st.open.push(t);
      }
      H.signals = H.signals.slice(0, 30);
      H.lastPoll = now;
      if (getS() === S0) save();
    } catch (e) { lastErr = e.message; console.warn('[hlcopy] tick failed', e.message); }
    finally { busy = false; }
  }
  function infoOut() {
    const H = getS().hl || {};
    return {
      watch: (H.watch || []).map(w => ({ address: w.address, name: w.name, accountValue: w.liveValue || w.accountValue, monthPnl: w.monthPnl, monthRoi: w.monthRoi, allTimePnl: w.allTimePnl, winRate: w.winRate, closes: w.closes, fillsPerDay: w.fillsPerDay, ordersPerDay: w.ordersPerDay, majorShare: w.majorShare, lastFillAt: w.lastFillAt, addedAt: w.addedAt,
        holding: Object.entries(((H.snap || {})[w.address] || {}).pos || {}).filter(([c]) => !c.includes(':')).map(([c, p]) => c + ' ' + p.side).slice(0, 6) })),
      queued: (H.queue || []).length, scoredAt: H.scoredAt || null, boardRows: H.boardRows || 0, boardPassed: H.boardPassed || 0, rejects: H.rejects || {}, reasonLabels: REASON_LABELS,
      dropped: (H.dropped || []).slice(0, 5), signals: (H.signals || []).slice(0, 10), majors: H.majors || 0, lastPoll: H.lastPoll || null, error: lastErr,
    };
  }
  return { tick, info: infoOut, summarise, get error() { return lastErr; } };
}
// Text of one leaderboard row from "{"ethAddress"..." up to the next row: drop the trailing comma / closing brackets.
function rowText(seg) {
  seg = seg.trim();
  if (seg.endsWith(',')) seg = seg.slice(0, -1);
  // the last row is followed by "]}" (end of leaderboardRows and of the file)
  while (seg.length && !seg.endsWith('}')) seg = seg.slice(0, -1);
  if (/\}\s*\]\s*\}$/.test(seg)) seg = seg.replace(/\]\s*\}$/, '').trim();
  return seg;
}

module.exports = { HL, FALLBACK_MAJORS, prefilterRow, scoreFills, parsePositions, diffPositions, copyDecision, openCopy, priceExit, leaderExit, summarise, rowText, REASON_LABELS, createHlCopy };
