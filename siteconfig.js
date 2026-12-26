// Site settings studio: server-saved appearance, branding, tab visibility, custom pages and uploaded photos.
// Stored next to the other saved data (outside the app folder, so redeploys keep it):
//   ~/cipher-data/site-config.json   and   ~/cipher-data/uploads/
// Every route here is mounted after the sign-in middleware in server.js, so all of them need a login.
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const express = require('express');

const DATA_DIR = process.env.SITE_DATA_DIR || path.dirname(process.env.PAPER_FILE || process.env.ALERTS_FILE || path.join(os.homedir(), 'cipher-data', 'papertrade.json'));
const CONFIG_FILE = path.join(DATA_DIR, 'site-config.json');
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_PAGES = 50, MAX_BLOCKS = 100;

const BUILTIN_TABS = ['overview', 'markets', 'breakout', 'analyze', 'paper', 'nfts', 'history', 'alerts', 'portfolio', 'wallet'];
const PRESETS = ['midnight', 'emerald', 'amber', 'ocean', 'light', 'custom'];
const HEX = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

const DEFAULTS = () => ({
  version: 1,
  branding: { siteName: 'CIPHER', tagline: '', logoUrl: '', bannerUrl: '' },
  theme: { preset: 'midnight', colors: {} },
  sizing: { fontScale: 100, density: 'comfortable' },
  tabs: { hidden: [], defaultTab: 'overview' },
  pages: [],
});

class Bad extends Error { constructor(msg) { super(msg); this.status = 400; } }
const str = (v, max, label) => {
  if (v == null) return '';
  if (typeof v !== 'string') throw new Bad(label + ' must be text');
  const s = v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim();
  if (s.length > max) throw new Bad(label + ' is too long (max ' + max + ' characters)');
  return s;
};
// Links: http(s) only, or a path on this site ("/..." but not "//host").
function safeUrl(v, label, allowEmpty = true) {
  const s = str(v, 2000, label);
  if (!s) { if (allowEmpty) return ''; throw new Bad(label + ' is required'); }
  if (/^\/(?!\/)/.test(s)) return s;
  if (/^https?:\/\/[^\s]+$/i.test(s)) return s;
  throw new Bad(label + ' must start with http://, https:// or /');
}
const slugify = s => String(s || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'page';
const newId = p => p + '-' + crypto.randomBytes(6).toString('hex');

function readJson(f, fallback) { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return fallback; } }
function writeJsonAtomic(f, obj) {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const tmp = f + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 1));
  fs.renameSync(tmp, f);
}
function load() {
  const saved = readJson(CONFIG_FILE, null);
  const d = DEFAULTS();
  if (!saved || typeof saved !== 'object') return d;
  return {
    version: 1,
    branding: { ...d.branding, ...(saved.branding || {}) },
    theme: { ...d.theme, ...(saved.theme || {}), colors: { ...((saved.theme || {}).colors || {}) } },
    sizing: { ...d.sizing, ...(saved.sizing || {}) },
    tabs: { ...d.tabs, ...(saved.tabs || {}) },
    pages: Array.isArray(saved.pages) ? saved.pages : [],
  };
}
const save = cfg => writeJsonAtomic(CONFIG_FILE, cfg);

// ---------- media ----------
const MEDIA_NAME = /^[a-z0-9][a-z0-9-]{0,80}\.(png|jpg|webp|gif)$/;
const TYPES = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };
function sniff(buf) {
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 && buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a) return 'png';
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.length >= 12 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  if (buf.length >= 6 && /^GIF8[79]a$/.test(buf.toString('latin1', 0, 6))) return 'gif';
  return null;
}
function listMedia() {
  let names = [];
  try { names = fs.readdirSync(UPLOAD_DIR); } catch (e) { return []; }
  return names.filter(n => MEDIA_NAME.test(n)).map(n => {
    const st = fs.statSync(path.join(UPLOAD_DIR, n));
    const meta = readJson(path.join(UPLOAD_DIR, n + '.json'), {});
    return { id: n, url: '/api/site/media/' + n, name: meta.name || n, type: TYPES[n.split('.').pop()], size: st.size, uploadedAt: meta.uploadedAt || st.mtimeMs };
  }).sort((a, b) => b.uploadedAt - a.uploadedAt);
}
function decodeUpload(body) {
  if (!body || typeof body !== 'object') throw new Bad('No photo received');
  let data = body.data;
  if (typeof data !== 'string' || !data) throw new Bad('No photo data received');
  const m = data.match(/^data:([a-z0-9.+/-]+);base64,(.*)$/i);
  let declared = null;
  if (m) { declared = m[1].toLowerCase(); data = m[2]; }
  data = data.replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(data)) throw new Bad('Photo data is not valid base64');
  if (data.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4 + 4) throw new Bad('Photo is too large (max 8 MB)');
  const buf = Buffer.from(data, 'base64');
  if (!buf.length) throw new Bad('Photo is empty');
  if (buf.length > MAX_IMAGE_BYTES) throw new Bad('Photo is too large (max 8 MB)');
  const kind = sniff(buf);
  if (!kind) throw new Bad('Only PNG, JPEG, WebP and GIF photos are allowed');
  if (declared && declared !== TYPES[kind] && !(kind === 'jpg' && declared === 'image/jpg')) throw new Bad('Photo type does not match its contents');
  return { buf, kind };
}

// ---------- validation ----------
function cleanAppearance(body, cur) {
  const next = { branding: { ...cur.branding }, theme: { preset: cur.theme.preset, colors: { ...cur.theme.colors } }, sizing: { ...cur.sizing }, tabs: { hidden: [...cur.tabs.hidden], defaultTab: cur.tabs.defaultTab } };
  if (body.branding !== undefined) {
    const b = body.branding; if (!b || typeof b !== 'object') throw new Bad('Bad branding');
    if (b.siteName !== undefined) next.branding.siteName = str(b.siteName, 40, 'Site name') || 'CIPHER';
    if (b.tagline !== undefined) next.branding.tagline = str(b.tagline, 120, 'Tagline');
    if (b.logoUrl !== undefined) next.branding.logoUrl = safeUrl(b.logoUrl, 'Logo');
    if (b.bannerUrl !== undefined) next.branding.bannerUrl = safeUrl(b.bannerUrl, 'Banner');
  }
  if (body.theme !== undefined) {
    const t = body.theme; if (!t || typeof t !== 'object') throw new Bad('Bad theme');
    if (t.preset !== undefined) { if (!PRESETS.includes(t.preset)) throw new Bad('Unknown theme preset'); next.theme.preset = t.preset; }
    if (t.colors !== undefined) {
      if (!t.colors || typeof t.colors !== 'object') throw new Bad('Bad colours');
      const c = {};
      for (const k of ['bg', 'surface', 'accent', 'text', 'muted']) {
        const v = t.colors[k];
        if (v === undefined || v === null || v === '') continue;
        if (typeof v !== 'string' || !HEX.test(v.trim())) throw new Bad('Colour ' + k + ' must look like #7c8cff');
        c[k] = v.trim().toLowerCase();
      }
      next.theme.colors = c;
    }
  }
  if (body.sizing !== undefined) {
    const s = body.sizing; if (!s || typeof s !== 'object') throw new Bad('Bad sizing');
    if (s.fontScale !== undefined) { const n = Number(s.fontScale); if (!Number.isFinite(n) || n < 85 || n > 125) throw new Bad('Text size must be between 85% and 125%'); next.sizing.fontScale = Math.round(n); }
    if (s.density !== undefined) { if (!['compact', 'comfortable', 'spacious'].includes(s.density)) throw new Bad('Unknown density'); next.sizing.density = s.density; }
  }
  if (body.tabs !== undefined) {
    const t = body.tabs; if (!t || typeof t !== 'object') throw new Bad('Bad tabs');
    if (t.hidden !== undefined) {
      if (!Array.isArray(t.hidden)) throw new Bad('Hidden tabs must be a list');
      next.tabs.hidden = [...new Set(t.hidden.filter(x => BUILTIN_TABS.includes(x)))];
    }
    if (t.defaultTab !== undefined) {
      const v = String(t.defaultTab || 'overview');
      if (!BUILTIN_TABS.includes(v) && v !== 'settings' && !/^page\/[a-z0-9-]{1,60}$/.test(v)) throw new Bad('Unknown start page');
      next.tabs.defaultTab = v;
    }
  }
  if (next.tabs.hidden.includes(next.tabs.defaultTab)) next.tabs.defaultTab = BUILTIN_TABS.find(t => !next.tabs.hidden.includes(t)) || 'settings';
  return next;
}

function cleanBlocks(blocks) {
  if (blocks === undefined) return [];
  if (!Array.isArray(blocks)) throw new Bad('Blocks must be a list');
  if (blocks.length > MAX_BLOCKS) throw new Bad('Too many blocks (max ' + MAX_BLOCKS + ')');
  return blocks.map((b, i) => {
    if (!b || typeof b !== 'object') throw new Bad('Bad block ' + (i + 1));
    const id = typeof b.id === 'string' && /^[a-z0-9-]{1,40}$/.test(b.id) ? b.id : newId('b');
    switch (b.type) {
      case 'heading': return { id, type: 'heading', text: str(b.text, 200, 'Heading') };
      case 'text': return { id, type: 'text', text: str(b.text, 10000, 'Text') };
      case 'callout': return { id, type: 'callout', text: str(b.text, 2000, 'Callout') };
      case 'image': {
        const size = ['small', 'medium', 'full'].includes(b.size) ? b.size : 'medium';
        return { id, type: 'image', url: safeUrl(b.url, 'Photo link'), caption: str(b.caption, 300, 'Caption'), size };
      }
      case 'link': return { id, type: 'link', label: str(b.label, 100, 'Link label') || 'Open link', url: safeUrl(b.url, 'Link', false) };
      case 'divider': return { id, type: 'divider' };
      default: throw new Bad('Unknown block type: ' + String(b.type).slice(0, 20));
    }
  });
}
function uniqueSlug(pages, want, selfId) {
  let base = slugify(want), s = base, n = 2;
  while (pages.some(p => p.slug === s && p.id !== selfId)) s = base + '-' + n++;
  return s;
}
function cleanPage(body, cur, pages) {
  const p = cur ? { ...cur } : { id: newId('p'), slug: '', title: '', icon: '', subtitle: '', showInNav: true, blocks: [], createdAt: Date.now() };
  if (!cur || body.title !== undefined) p.title = str(body.title, 80, 'Page title');
  if (!p.title) throw new Bad('Page title is required');
  if (body.subtitle !== undefined) p.subtitle = str(body.subtitle, 200, 'Subtitle');
  if (body.icon !== undefined) p.icon = str(body.icon, 8, 'Icon');
  if (body.showInNav !== undefined) p.showInNav = !!body.showInNav;
  if (body.blocks !== undefined) p.blocks = cleanBlocks(body.blocks);
  if (!cur || body.slug !== undefined || body.title !== undefined) {
    const want = body.slug !== undefined && String(body.slug).trim() ? body.slug : (cur && body.title === undefined ? cur.slug : p.title);
    p.slug = uniqueSlug(pages, want, p.id);
  }
  p.updatedAt = Date.now();
  return p;
}

function publicConfig(cfg) {
  return { ok: true, branding: cfg.branding, theme: cfg.theme, sizing: cfg.sizing, tabs: cfg.tabs, pages: cfg.pages, media: listMedia(), builtinTabs: BUILTIN_TABS, presets: PRESETS };
}

function mount(app) {
  const fail = (res, e, what) => { if (!(e instanceof Bad)) console.error('[site] ' + what + ':', e.message); res.status(e.status || 500).json({ ok: false, error: e instanceof Bad ? e.message : 'Could not ' + what }); };

  app.get('/api/site/config', (req, res) => res.json(publicConfig(load())));

  app.put('/api/site/config', (req, res) => {
    try {
      const cur = load();
      const next = { ...cur, ...cleanAppearance(req.body || {}, cur) };
      save(next);
      res.json(publicConfig(next));
    } catch (e) { fail(res, e, 'save settings'); }
  });

  app.post('/api/site/config/reset', (req, res) => {
    try {
      const cur = load(), d = DEFAULTS();
      const next = { ...cur, branding: d.branding, theme: d.theme, sizing: d.sizing, tabs: d.tabs };
      save(next);
      res.json(publicConfig(next));
    } catch (e) { fail(res, e, 'reset settings'); }
  });

  // Pages
  app.post('/api/site/pages', (req, res) => {
    try {
      const cfg = load();
      if (cfg.pages.length >= MAX_PAGES) throw new Bad('Too many pages (max ' + MAX_PAGES + ')');
      const p = cleanPage(req.body || {}, null, cfg.pages);
      cfg.pages.push(p); save(cfg);
      res.json({ ok: true, page: p, pages: cfg.pages });
    } catch (e) { fail(res, e, 'create page'); }
  });
  app.post('/api/site/pages/reorder', (req, res) => {
    try {
      const ids = req.body && req.body.ids;
      if (!Array.isArray(ids)) throw new Bad('ids must be a list');
      const cfg = load();
      const byId = new Map(cfg.pages.map(p => [p.id, p]));
      const out = [];
      for (const id of ids) if (byId.has(id)) { out.push(byId.get(id)); byId.delete(id); }
      for (const p of cfg.pages) if (byId.has(p.id)) out.push(p);
      cfg.pages = out; save(cfg);
      res.json({ ok: true, pages: cfg.pages });
    } catch (e) { fail(res, e, 'reorder pages'); }
  });
  app.put('/api/site/pages/:id', (req, res) => {
    try {
      const cfg = load();
      const i = cfg.pages.findIndex(p => p.id === req.params.id);
      if (i < 0) return res.status(404).json({ ok: false, error: 'Page not found' });
      cfg.pages[i] = cleanPage(req.body || {}, cfg.pages[i], cfg.pages); save(cfg);
      res.json({ ok: true, page: cfg.pages[i], pages: cfg.pages });
    } catch (e) { fail(res, e, 'save page'); }
  });
  app.delete('/api/site/pages/:id', (req, res) => {
    try {
      const cfg = load();
      const before = cfg.pages.length;
      cfg.pages = cfg.pages.filter(p => p.id !== req.params.id);
      if (cfg.pages.length === before) return res.status(404).json({ ok: false, error: 'Page not found' });
      save(cfg);
      res.json({ ok: true, pages: cfg.pages });
    } catch (e) { fail(res, e, 'delete page'); }
  });

  // Photos
  app.get('/api/site/media', (req, res) => res.json({ ok: true, media: listMedia() }));
  app.post('/api/site/media', express.json({ limit: '12mb' }), (req, res) => {
    try {
      const { buf, kind } = decodeUpload(req.body);
      fs.mkdirSync(UPLOAD_DIR, { recursive: true });
      const id = 'img-' + Date.now().toString(36) + '-' + crypto.randomBytes(5).toString('hex') + '.' + kind;
      const f = path.join(UPLOAD_DIR, id);
      fs.writeFileSync(f + '.tmp', buf); fs.renameSync(f + '.tmp', f);
      const name = str(req.body.name, 120, 'Photo name').replace(/[\\/]/g, '_') || id;
      writeJsonAtomic(f + '.json', { name, uploadedAt: Date.now() });
      res.json({ ok: true, media: { id, url: '/api/site/media/' + id, name, type: TYPES[kind], size: buf.length }, list: listMedia() });
    } catch (e) { fail(res, e, 'upload photo'); }
  });
  app.get('/api/site/media/:filename', (req, res) => {
    const n = String(req.params.filename || '');
    if (!MEDIA_NAME.test(n)) return res.status(404).json({ ok: false, error: 'Not found' });
    const f = path.resolve(UPLOAD_DIR, n);
    if (path.dirname(f) !== path.resolve(UPLOAD_DIR) || !fs.existsSync(f)) return res.status(404).json({ ok: false, error: 'Not found' });
    res.set('Content-Type', TYPES[n.split('.').pop()]);
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Content-Security-Policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox");
    res.set('Cache-Control', 'private, max-age=86400');
    fs.createReadStream(f).pipe(res);
  });
  app.delete('/api/site/media/:id', (req, res) => {
    const n = String(req.params.id || '');
    if (!MEDIA_NAME.test(n)) return res.status(404).json({ ok: false, error: 'Photo not found' });
    const f = path.resolve(UPLOAD_DIR, n);
    if (path.dirname(f) !== path.resolve(UPLOAD_DIR) || !fs.existsSync(f)) return res.status(404).json({ ok: false, error: 'Photo not found' });
    try { fs.unlinkSync(f); try { fs.unlinkSync(f + '.json'); } catch (e) {} res.json({ ok: true, media: listMedia() }); }
    catch (e) { fail(res, e, 'delete photo'); }
  });
  // Oversized upload bodies
  app.use((err, req, res, next) => {
    if (err && err.type === 'entity.too.large' && req.path === '/api/site/media') return res.status(413).json({ ok: false, error: 'Photo is too large (max 8 MB)' });
    next(err);
  });
}

module.exports = mount;
module.exports._internals = { load, DEFAULTS, cleanAppearance, cleanBlocks, cleanPage, decodeUpload, sniff, safeUrl, slugify, DATA_DIR, CONFIG_FILE, UPLOAD_DIR, MEDIA_NAME };
