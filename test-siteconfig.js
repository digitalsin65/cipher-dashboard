// Run: node test-siteconfig.js   (Settings studio: site config, custom pages, photo uploads, strategy overrides)
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cipher-site-test-'));
process.env.PAPER_FILE = path.join(DIR, 'papertrade.json');
process.env.ALERTS_FILE = path.join(DIR, 'alerts.json');
process.env.SITE_DATA_DIR = DIR;
process.env.PAPER_CONFIG_FILE = path.join(DIR, 'paper-config.json');
delete process.env.DASH_PASSWORD;

const express = require('express');

(async () => {
  // ---- pure helpers ----
  const sc = require('./siteconfig');
  const I = sc._internals;
  assert.strictEqual(I.DATA_DIR, DIR, 'site data lives in the same folder as the paper data');
  assert.strictEqual(I.sniff(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0])), 'png');
  assert.strictEqual(I.sniff(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), 'jpg');
  assert.strictEqual(I.sniff(Buffer.from('RIFF\0\0\0\0WEBPVP8 ', 'latin1')), 'webp');
  assert.strictEqual(I.sniff(Buffer.from('GIF89a....', 'latin1')), 'gif');
  assert.strictEqual(I.sniff(Buffer.from('<svg onload=alert(1)>', 'latin1')), null, 'SVG rejected');
  assert.throws(() => I.safeUrl('javascript:alert(1)', 'x'));
  assert.throws(() => I.safeUrl('//evil.com', 'x', true));
  assert.strictEqual(I.slugify('My Notes & Ideas!'), 'my-notes-ideas');

  const app = express();
  app.use((req, res, next) => (req.method === 'POST' && req.path === '/api/site/media') ? next() : express.json()(req, res, next));
  require('./papertrade')(app);
  sc(app);
  const srv = app.listen(0);
  const base = 'http://127.0.0.1:' + srv.address().port;
  const call = async (method, url, body) => {
    const r = await fetch(base + url, { method, headers: body !== undefined ? { 'content-type': 'application/json' } : {}, body: body !== undefined ? JSON.stringify(body) : undefined });
    const txt = await r.text();
    let j = null; try { j = JSON.parse(txt); } catch (e) {}
    return { status: r.status, j, txt, headers: r.headers };
  };

  // ---- defaults ----
  let r = await call('GET', '/api/site/config');
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.j.branding.siteName, 'CIPHER');
  assert.strictEqual(r.j.theme.preset, 'midnight');
  assert.strictEqual(r.j.sizing.fontScale, 100);
  assert.deepStrictEqual(r.j.pages, []);
  assert.deepStrictEqual(r.j.media, []);

  // ---- update + validation ----
  r = await call('PUT', '/api/site/config', { branding: { siteName: 'Mike Crypto', tagline: 'Paper only' }, theme: { preset: 'emerald' }, sizing: { fontScale: 115, density: 'compact' }, tabs: { hidden: ['history', 'settings', 'bogus'], defaultTab: 'paper' } });
  assert.strictEqual(r.status, 200, r.txt);
  assert.strictEqual(r.j.branding.siteName, 'Mike Crypto');
  assert.strictEqual(r.j.theme.preset, 'emerald');
  assert.strictEqual(r.j.sizing.density, 'compact');
  assert.deepStrictEqual(r.j.tabs.hidden, ['history'], 'settings cannot be hidden, unknown tabs ignored');
  assert.strictEqual(r.j.tabs.defaultTab, 'paper');
  assert.ok(fs.existsSync(path.join(DIR, 'site-config.json')), 'config saved in data dir');
  assert.ok(!fs.readdirSync(DIR).some(f => f.endsWith('.tmp')), 'no temp files left');

  for (const bad of [
    { theme: { preset: 'neon' } },
    { theme: { preset: 'custom', colors: { bg: 'red' } } },
    { sizing: { fontScale: 200 } },
    { sizing: { fontScale: 50 } },
    { sizing: { density: 'huge' } },
    { branding: { logoUrl: 'javascript:alert(1)' } },
    { branding: { siteName: 'x'.repeat(41) } },
    { tabs: { defaultTab: 'nope' } },
  ]) { r = await call('PUT', '/api/site/config', bad); assert.strictEqual(r.status, 400, 'rejected ' + JSON.stringify(bad)); }
  r = await call('PUT', '/api/site/config', { theme: { preset: 'custom', colors: { bg: '#101010', accent: '#FF00AA' } } });
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(r.j.theme.colors, { bg: '#101010', accent: '#ff00aa' });
  r = await call('GET', '/api/site/config');
  assert.strictEqual(r.j.branding.siteName, 'Mike Crypto', 'bad updates did not change saved config');

  // ---- pages ----
  r = await call('POST', '/api/site/pages', { title: 'Trading Notes', icon: '📝', subtitle: 'My plan', blocks: [
    { type: 'heading', text: 'Rules' }, { type: 'text', text: '<script>alert(1)<\/script> stays text' },
    { type: 'image', url: 'https://example.com/a.png', caption: 'chart', size: 'full' },
    { type: 'callout', text: 'Remember' }, { type: 'link', label: 'CoinSpot', url: 'https://www.coinspot.com.au' }, { type: 'divider' },
  ] });
  assert.strictEqual(r.status, 200, r.txt);
  const p1 = r.j.page;
  assert.strictEqual(p1.slug, 'trading-notes');
  assert.strictEqual(p1.blocks.length, 6);
  assert.strictEqual(p1.showInNav, true);
  r = await call('POST', '/api/site/pages', { title: 'Trading Notes' });
  const p2 = r.j.page;
  assert.strictEqual(p2.slug, 'trading-notes-2', 'duplicate slug made unique');
  r = await call('POST', '/api/site/pages', { title: '' });
  assert.strictEqual(r.status, 400, 'title required');
  r = await call('POST', '/api/site/pages', { title: 'Bad link', blocks: [{ type: 'link', label: 'x', url: 'javascript:alert(1)' }] });
  assert.strictEqual(r.status, 400, 'javascript: links rejected');
  r = await call('POST', '/api/site/pages', { title: 'Bad img', blocks: [{ type: 'image', url: 'data:text/html,<script>' }] });
  assert.strictEqual(r.status, 400, 'data: image rejected');
  r = await call('POST', '/api/site/pages', { title: 'Bad type', blocks: [{ type: 'html', text: '<b>x</b>' }] });
  assert.strictEqual(r.status, 400, 'unknown block type rejected');

  r = await call('PUT', '/api/site/pages/' + p2.id, { title: 'Watchlist ideas', showInNav: false, blocks: [{ type: 'link', label: 'Home', url: '/#markets' }] });
  assert.strictEqual(r.status, 200, r.txt);
  assert.strictEqual(r.j.page.slug, 'watchlist-ideas');
  assert.strictEqual(r.j.page.showInNav, false);
  r = await call('PUT', '/api/site/pages/p-missing', { title: 'x' });
  assert.strictEqual(r.status, 404);

  r = await call('POST', '/api/site/pages/reorder', { ids: [p2.id, p1.id] });
  assert.deepStrictEqual(r.j.pages.map(p => p.id), [p2.id, p1.id]);

  // ---- reset keeps pages and photos ----
  const PNG = Buffer.from('89504e470d0a1a0a0000000d494844520000000100000001080600000 01f15c4890000000d4944415478da63fcffff3f0300050001'.replace(/\s/g, ''), 'hex');
  r = await call('POST', '/api/site/media', { name: 'dot.png', data: 'data:image/png;base64,' + PNG.toString('base64') });
  assert.strictEqual(r.status, 200, r.txt);
  const png = r.j.media;
  assert.ok(/^img-[a-z0-9-]+\.png$/.test(png.id));
  assert.ok(fs.existsSync(path.join(DIR, 'uploads', png.id)), 'photo stored in uploads folder of data dir');

  r = await call('POST', '/api/site/config/reset', {});
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.j.branding.siteName, 'CIPHER');
  assert.strictEqual(r.j.theme.preset, 'midnight');
  assert.strictEqual(r.j.sizing.fontScale, 100);
  assert.strictEqual(r.j.pages.length, 2, 'reset keeps custom pages');
  assert.strictEqual(r.j.media.length, 1, 'reset keeps photos');

  // ---- media ----
  const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xd9]);
  r = await call('POST', '/api/site/media', { name: '../../evil.jpg', data: JPG.toString('base64') });
  assert.strictEqual(r.status, 200, r.txt);
  const jpg = r.j.media;
  assert.ok(jpg.id.endsWith('.jpg') && !jpg.id.includes('..'));
  assert.ok(!jpg.name.includes('/'), 'original name sanitised');
  const WEBP = Buffer.from('RIFF\x24\x00\x00\x00WEBPVP8 \x18\x00\x00\x00', 'latin1');
  r = await call('POST', '/api/site/media', { data: WEBP.toString('base64') });
  assert.strictEqual(r.status, 200, r.txt);
  assert.ok(r.j.media.id.endsWith('.webp'));

  r = await call('POST', '/api/site/media', { data: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>').toString('base64') });
  assert.strictEqual(r.status, 400, 'svg rejected');
  r = await call('POST', '/api/site/media', { data: 'data:image/png;base64,' + JPG.toString('base64') });
  assert.strictEqual(r.status, 400, 'declared type mismatch rejected');
  r = await call('POST', '/api/site/media', { data: 'not base64!!' });
  assert.strictEqual(r.status, 400);
  r = await call('POST', '/api/site/media', {});
  assert.strictEqual(r.status, 400);
  const big = Buffer.concat([PNG, Buffer.alloc(8 * 1024 * 1024)]);
  r = await call('POST', '/api/site/media', { data: big.toString('base64') });
  assert.ok(r.status === 400 || r.status === 413, 'oversized rejected, got ' + r.status);

  r = await call('GET', png.url);
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.headers.get('content-type'), 'image/png');
  assert.strictEqual(r.headers.get('x-content-type-options'), 'nosniff');
  assert.ok(/private/.test(r.headers.get('cache-control')));
  for (const bad of ['..%2f..%2fsite-config.json', '%2e%2e%2fsite-config.json', 'site-config.json', png.id + '.json', 'nope.png']) {
    r = await call('GET', '/api/site/media/' + bad);
    assert.strictEqual(r.status, 404, 'traversal/unknown rejected: ' + bad);
  }
  r = await call('GET', '/api/site/media');
  assert.strictEqual(r.j.media.length, 3);
  r = await call('DELETE', '/api/site/media/' + jpg.id);
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.j.media.length, 2);
  assert.ok(!fs.existsSync(path.join(DIR, 'uploads', jpg.id)));
  r = await call('DELETE', '/api/site/media/' + encodeURIComponent('../site-config.json'));
  assert.strictEqual(r.status, 404);
  assert.ok(fs.existsSync(path.join(DIR, 'site-config.json')));

  r = await call('DELETE', '/api/site/pages/' + p1.id);
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.j.pages.length, 1);
  r = await call('DELETE', '/api/site/pages/' + p1.id);
  assert.strictEqual(r.status, 404);

  // ---- strategy overrides ----
  const A = require('./agglev');
  r = await call('GET', '/api/paper/config');
  assert.strictEqual(r.status, 200, r.txt);
  assert.deepStrictEqual(Object.keys(r.j.strategies), ['brk', 'sqz', 'rev', 'maj']);
  assert.strictEqual(r.j.strategies.maj.leverage, 15);
  assert.strictEqual(r.j.strategies.brk.stopMinPct, 1.5);
  assert.deepStrictEqual(r.j.majors, ['BTC', 'ETH', 'SOL', 'BNB', 'XRP']);
  assert.ok(!fs.existsSync(path.join(DIR, 'paper-config.json')), 'no overrides file until something is changed');

  const before = await call('GET', '/api/paper');
  const startedBefore = Object.fromEntries(Object.entries(before.j.strategies).map(([k, s]) => [k, s.startedAt]));

  r = await call('PUT', '/api/paper/config', { strategies: { brk: { leverage: 8, marginUsd: 150, maxOpen: 3, stopMinPct: 1, stopMaxPct: 3, maxHoldH: 48 }, rev: { off: true } }, majors: 'btc, eth, sol' });
  assert.strictEqual(r.status, 200, r.txt);
  assert.strictEqual(r.j.strategies.brk.leverage, 8);
  assert.strictEqual(r.j.strategies.brk.marginUsd, 150);
  assert.strictEqual(r.j.strategies.rev.off, true);
  assert.strictEqual(r.j.strategies.sqz.leverage, 10, 'other strategies unchanged');
  assert.deepStrictEqual(r.j.majors, ['BTC', 'ETH', 'SOL']);
  assert.strictEqual(A.eff('brk').leverage, 8);
  assert.strictEqual(A.eff('brk').p.stopMax, 0.03);
  assert.strictEqual(A.eff('brk').p.maxHoldH, 48);
  assert.strictEqual(A.eff('rev').off, true);
  assert.deepStrictEqual(A.effMajors(), ['BTC', 'ETH', 'SOL']);
  assert.strictEqual(A.STRATS.brk.leverage, 10, 'built-in defaults untouched');

  for (const bad of [
    { strategies: { brk: { leverage: 50 } } },
    { strategies: { brk: { marginUsd: 5 } } },
    { strategies: { brk: { maxOpen: 2.5 } } },
    { strategies: { maj: { stopMaxPct: 6 } } },
    { strategies: { sqz: { stopMinPct: 5, stopMaxPct: 2 } } },
    { strategies: { nope: { leverage: 2 } } },
    { strategies: { brk: { maxHoldH: 'abc' } } },
    { majors: 'BTC, <x>' },
    { majors: '' },
  ]) { r = await call('PUT', '/api/paper/config', bad); assert.strictEqual(r.status, 400, 'rejected ' + JSON.stringify(bad) + ' got ' + r.txt); }
  assert.strictEqual(A.eff('brk').leverage, 8, 'bad updates leave saved overrides alone');

  // persisted across reload: read file directly
  const savedCfg = JSON.parse(fs.readFileSync(path.join(DIR, 'paper-config.json'), 'utf8'));
  assert.strictEqual(savedCfg.strategies.brk.leverage, 8);

  // paper summary reflects off
  let paper = await call('GET', '/api/paper');
  assert.strictEqual(paper.j.strategies.rev.off, true);
  assert.strictEqual(paper.j.strategies.brk.leverage, 8);

  // setting back to defaults removes overrides
  r = await call('PUT', '/api/paper/config', { strategies: { brk: { leverage: 10, marginUsd: 200, maxOpen: 4, stopMinPct: 1.5, stopMaxPct: 3.5, maxHoldH: 72 }, rev: { off: false } }, majors: 'BTC, ETH, SOL, BNB, XRP' });
  assert.strictEqual(r.status, 200, r.txt);
  assert.deepStrictEqual(r.j.strategies.brk.overrides, {});
  assert.strictEqual(r.j.strategies.rev.off, false);
  assert.deepStrictEqual(r.j.majors, ['BTC', 'ETH', 'SOL', 'BNB', 'XRP']);

  // ---- reset one strategy ----
  const S = require('./papertrade')._state();
  S.strategies.sqz.cash = 500; S.strategies.sqz.closed.push({ pnl: -500 });
  S.strategies.maj.cash = 777;
  r = await call('POST', '/api/paper/strategy/sqz/reset', {});
  assert.strictEqual(r.status, 200, r.txt);
  const S2 = require('./papertrade')._state();
  assert.strictEqual(S2.strategies.sqz.cash, 1000);
  assert.strictEqual(S2.strategies.sqz.closed.length, 0);
  assert.strictEqual(S2.strategies.maj.cash, 777, 'other strategies untouched');
  assert.strictEqual(S2.strategies.brk.cash, before.j.strategies.brk.cash, "other strategies untouched");
  assert.ok(fs.readdirSync(DIR).some(f => f.startsWith('papertrade.json.before-reset-sqz-')), 'backup kept before reset');
  r = await call('POST', '/api/paper/strategy/fresh/reset', {});
  assert.strictEqual(r.status, 404);

  srv.close();
  for (const t of global.__PAPER_TIMERS || []) clearInterval(t);
  fs.rmSync(DIR, { recursive: true, force: true });
  console.log('site settings studio: all tests passed');
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
