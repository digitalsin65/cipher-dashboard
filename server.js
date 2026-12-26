// ============================================================
//  CIPHER Dashboard — API Proxy Server
//
//  ▼▼▼  ENTER YOUR KEYS BELOW  ▼▼▼
// ============================================================

// Load local secrets from .env (gitignored). Built into Node 20.12+.
try { process.loadEnvFile(require('path').join(__dirname, '.env')); } catch (e) { /* no .env file, use real environment */ }
const CMC_API_KEY     = process.env.CMC_API_KEY     || 'PASTE_YOUR_CMC_KEY_HERE';
const ALCHEMY_API_KEY = process.env.ALCHEMY_API_KEY || 'PASTE_YOUR_ALCHEMY_KEY_HERE';
const OPENSEA_API_KEY = process.env.OPENSEA_API_KEY || 'PASTE_YOUR_OPENSEA_KEY_HERE';
const WALLET_ADDRESS  = '0x0e78641A5aa08b44c3c33b4Ea085c82749f06cda';
// ============================================================
//  Don't touch anything below unless you know what you're doing
// ============================================================

const express = require('express');
const cors    = require('cors');
const https   = require('https');
const path    = require('path');
const { createProxyMiddleware } = require('http-proxy-middleware');

const app  = express();
const PORT = Number(process.env.PORT || 3000);
const BREAKOUT_PORT = Number(process.env.BREAKOUT_PORT || 3847);
const BREAKOUT_TARGET = `http://127.0.0.1:${BREAKOUT_PORT}`;

app.use(cors());
// Photo uploads carry base64 images, so that one route parses its own larger body (see siteconfig.js).
app.use((req, res, next) => (req.method === 'POST' && req.path === '/api/site/media') ? next() : express.json()(req, res, next));

// ---- Sign-in. Required in production; set DASH_USER and DASH_PASSWORD on the host. ----
const DASH_USER = process.env.DASH_USER || 'mike';
const DASH_PASSWORD = process.env.DASH_PASSWORD || '';
if (process.env.NODE_ENV === 'production' && !DASH_PASSWORD) {
  console.error('DASH_PASSWORD is not set. Refusing to start a public dashboard without a sign-in.');
  process.exit(1);
}
// Sign-in with a login page and a signed cookie (12h). Log out clears the cookie.
const crypto = require('crypto');
const SESSION_SECRET = crypto.createHash('sha256').update('cipher-session:' + DASH_USER + ':' + DASH_PASSWORD).digest();
const SESSION_HOURS = 12;
const safeEq = (a, b) => {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
};
const signSession = (exp) => exp + '.' + crypto.createHmac('sha256', SESSION_SECRET).update(String(exp)).digest('hex');
const validSession = (v) => {
  const [exp, sig] = String(v || '').split('.');
  if (!exp || !sig || Date.now() > Number(exp)) return false;
  return safeEq(sig, signSession(exp).split('.')[1]);
};
const getCookie = (req, name) => {
  const m = (req.headers.cookie || '').split(/;\s*/).find(c => c.startsWith(name + '='));
  return m ? decodeURIComponent(m.slice(name.length + 1)) : '';
};
const secureFlag = (req) => (req.secure || req.headers['x-forwarded-proto'] === 'https') ? '; Secure' : '';
const loginPage = (msg) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="theme-color" content="#07090f"><title>CIPHER sign in</title>
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=Space+Grotesk:wght@600;700&display=swap" rel="stylesheet">
<style>*{box-sizing:border-box}body{margin:0;min-height:100vh;min-height:100dvh;display:flex;align-items:center;justify-content:center;padding:20px;background:radial-gradient(900px 480px at 80% -10%,rgba(124,140,255,.14),transparent 60%),#07090f;color:#e7eaf3;font-family:Inter,system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;-webkit-font-smoothing:antialiased}
form{background:#0f141f;border:1px solid rgba(148,163,184,.14);border-radius:18px;padding:32px 28px 28px;width:100%;max-width:360px;display:flex;flex-direction:column;gap:12px;box-shadow:0 24px 60px rgba(0,0,0,.45)}
.brand{display:flex;align-items:center;gap:10px;margin-bottom:2px}.brand svg{width:30px;height:30px}h1{margin:0;font-family:'Space Grotesk',Inter,sans-serif;font-size:20px;font-weight:700;letter-spacing:.22em;color:#e7eaf3}
p{margin:0 0 10px;color:#a3acbf;font-size:13px}label{font-size:12px;font-weight:600;color:#a3acbf;margin-bottom:-6px}
input{background:#0b0f18;border:1px solid rgba(148,163,184,.2);color:#e7eaf3;border-radius:10px;padding:12px 14px;font:inherit;font-size:16px;outline:none}input:focus{border-color:#7c8cff;box-shadow:0 0 0 3px rgba(124,140,255,.2)}
button{margin-top:6px;background:#7c8cff;color:#0b0e1a;border:0;border-radius:10px;padding:13px;font:inherit;font-weight:700;font-size:15px;cursor:pointer;box-shadow:0 8px 22px rgba(124,140,255,.25)}button:hover{background:#95a2ff}
.m{color:#f6465d;font-size:13px;min-height:16px}.f{margin-top:4px;color:#7b8499;font-size:11.5px;text-align:center}</style></head>
<body><form method="post" action="/login"><div class="brand"><svg viewBox="0 0 32 32" fill="none" aria-hidden="true"><polygon points="16,2 30,10 30,22 16,30 2,22 2,10" stroke="#7c8cff" stroke-width="1.5" fill="rgba(124,140,255,0.10)"/><polygon points="16,8 24,13 24,19 16,24 8,19 8,13" stroke="#7c8cff" stroke-width="1" fill="rgba(124,140,255,0.16)"/><circle cx="16" cy="16" r="3" fill="#7c8cff"/></svg><h1>CIPHER</h1></div><p>Sign in to your crypto dashboard.</p>
<label for="u">Username</label><input id="u" name="username" placeholder="Username" autocomplete="username" autocapitalize="none" spellcheck="false" required autofocus>
<label for="p">Password</label><input id="p" name="password" type="password" placeholder="Password" autocomplete="current-password" required><div class="m">${msg || ''}</div><button>Sign in</button><div class="f">Paper trading only. No real trades.</div></form></body></html>`;

app.get('/logout', (req, res) => {
  res.set('Set-Cookie', 'cipher_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0' + secureFlag(req));
  res.redirect('/login');
});

if (DASH_PASSWORD) {
  const tries = new Map();
  app.get('/login', (req, res) => res.send(loginPage('')));
  app.post('/login', express.urlencoded({ extended: false }), (req, res) => {
    const ip = req.headers['x-forwarded-for'] || req.ip;
    const t = tries.get(ip) || { n: 0, at: Date.now() };
    if (Date.now() - t.at > 15 * 60000) { t.n = 0; t.at = Date.now(); }
    if (t.n >= 10) return res.status(429).send(loginPage('Too many attempts. Try again in 15 minutes.'));
    const { username = '', password = '' } = req.body || {};
    if (safeEq(username, DASH_USER) & safeEq(password, DASH_PASSWORD)) {
      tries.delete(ip);
      const exp = Date.now() + SESSION_HOURS * 3600000;
      res.set('Set-Cookie', 'cipher_session=' + encodeURIComponent(signSession(exp)) + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + SESSION_HOURS * 3600 + secureFlag(req));
      return res.redirect('/');
    }
    t.n++; tries.set(ip, t);
    res.status(401).send(loginPage('Wrong username or password.'));
  });
  app.use((req, res, next) => {
    if (validSession(getCookie(req, 'cipher_session'))) return next();
    if (req.path.startsWith('/api/')) return res.status(401).json({ ok: false, error: 'Signed out' });
    res.redirect('/login');
  });
} else {
  app.get('/login', (req, res) => res.redirect('/'));
}

// Allow our own scripts to run (overrides wallet extension CSP interference)
app.use((req, res, next) => {
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; connect-src 'self'; img-src * data: blob:; frame-src 'self';"
  );
  next();
});


// ── Proxy Breakout Score API (same paths the React client uses) ───────────
// Runs on :3847; CIPHER mounts them on :3000 so the iframe is same-origin.
function breakoutOnError(err, _req, res) {
  console.error('[breakout-proxy]', err.message);
  if (!res.headersSent) {
    res.writeHead(502, { 'Content-Type': 'application/json' });
  }
  res.end(JSON.stringify({
    ok: false,
    error: 'Breakout API unavailable — is the breakout server running on ' + BREAKOUT_PORT + '?',
  }));
}

if (global.__BREAKOUT_ROUTER) {
  // In-process engine (hosted)
  app.use(global.__BREAKOUT_ROUTER);
  app.use('/api/breakout', (req, res, next) => { req.url = '/api' + req.url; global.__BREAKOUT_ROUTER(req, res, next); });
} else {
// Context-as-filter form keeps full paths (/api/scores → :3847/api/scores)
app.use(createProxyMiddleware(
  ['/api/scores', '/api/config', '/api/refresh', '/api/health'],
  {
    target: BREAKOUT_TARGET,
    changeOrigin: true,
    logLevel: 'warn',
    onError: breakoutOnError,
  }
));
// Prefixed aliases
app.use(createProxyMiddleware('/api/breakout', {
  target: BREAKOUT_TARGET,
  changeOrigin: true,
  pathRewrite: { '^/api/breakout': '/api' },
  logLevel: 'warn',
  onError: breakoutOnError,
}));
}

// 7-day sparklines from Binance public data (4h candles), cached 10 min
const SPARK_CACHE = new Map();
app.get('/api/sparks', async (req, res) => {
  const syms = String(req.query.symbols || '').toUpperCase().split(',').filter(x => /^[A-Z0-9]{1,15}$/.test(x)).slice(0, 120);
  const out = {}; const now = Date.now(); const todo = [];
  for (const sym of syms) { const c = SPARK_CACHE.get(sym); if (c && now - c.t < 600000) out[sym] = c.d; else todo.push(sym); }
  let i = 0;
  async function worker() {
    while (i < todo.length) {
      const sym = todo[i++];
      let d = null;
      if (sym === 'USDT') d = null;
      else try {
        const r = await fetch('https://data-api.binance.vision/api/v3/klines?symbol=' + sym + 'USDT&interval=4h&limit=42');
        if (r.ok) { const k = await r.json(); if (Array.isArray(k) && k.length > 2) d = k.map(x => +x[4]); }
      } catch {}
      SPARK_CACHE.set(sym, { t: Date.now(), d }); out[sym] = d;
    }
  }
  await Promise.all(Array.from({ length: 8 }, worker));
  res.json({ ok: true, data: out });
});

// ---- Price alerts, shared across devices. Stored outside the app folder so redeploys keep them. ----
const ALERTS_FILE = process.env.ALERTS_FILE || path.join(require('os').homedir(), 'cipher-data', 'alerts.json');
app.get('/api/alerts', (req, res) => {
  try {
    const j = JSON.parse(require('fs').readFileSync(ALERTS_FILE, 'utf8'));
    res.json({ ok: true, alerts: Array.isArray(j.alerts) ? j.alerts : [], saved: true });
  } catch (e) {
    res.json({ ok: true, alerts: [], saved: false });
  }
});
app.put('/api/alerts', (req, res) => {
  const list = req.body && req.body.alerts;
  if (!Array.isArray(list) || list.length > 500) return res.status(400).json({ ok: false, error: 'Bad alert list' });
  try {
    const fsx = require('fs');
    fsx.mkdirSync(path.dirname(ALERTS_FILE), { recursive: true });
    const tmp = ALERTS_FILE + '.tmp';
    fsx.writeFileSync(tmp, JSON.stringify({ alerts: list, updated: Date.now() }));
    fsx.renameSync(tmp, ALERTS_FILE);
    res.json({ ok: true });
  } catch (e) {
    console.error('alerts save error:', e.message);
    res.status(500).json({ ok: false, error: 'Could not save alerts' });
  }
});

// ---- Coin Analyze tab: /api/analyze/:symbol and /api/analyze-weights ----
require('./analyze')(app, { CMC_API_KEY, ALCHEMY_API_KEY });

// ---- Paper Trading tab: simulated Solana meme coin trades with fake money ----
require('./papertrade')(app);

// ---- Settings studio: appearance, custom pages, photo library (saved in the same data folder as paper trades) ----
require('./siteconfig')(app);

// Serve the dashboard HTML + built Breakout UI at /breakout/
app.use(express.static(path.join(__dirname, 'public')));

// SPA fallback for Breakout client routes under /breakout/
app.get('/breakout/*', (req, res, next) => {
  if (req.path.includes('.')) return next();
  res.sendFile(path.join(__dirname, 'public', 'breakout', 'index.html'), (err) => {
    if (err) next();
  });
});

// ── Helper: fetch from CoinMarketCap ──────────────────────────────────────
function cmcFetch(endpoint, params = {}) {
  return new Promise((resolve, reject) => {
    const query = new URLSearchParams(params).toString();
    const options = {
      hostname: 'pro-api.coinmarketcap.com',
      path: `/v1/${endpoint}?${query}`,
      method: 'GET',
      headers: {
        'X-CMC_PRO_API_KEY': CMC_API_KEY,
        'Accept': 'application/json',
      },
    };

    const req = https.request(options, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try { resolve(JSON.parse(data)); }
        catch (e) { reject(new Error('Invalid JSON from CMC')); }
      });
    });

    req.on('error', reject);
    req.end();
  });
}

// ── Route: Live prices for ticker + portfolio ─────────────────────────────
// GET /api/prices?symbols=BTC,ETH,SOL,MATIC,AVAX,LINK,DOT,ADA,DOGE
app.get('/api/prices', async (req, res) => {
  try {
    const symbols = req.query.symbols || 'BTC,ETH,SOL,MATIC,AVAX,LINK,DOT,ADA,DOGE';
    const data = await cmcFetch('cryptocurrency/quotes/latest', {
      symbol: symbols,
      convert: 'USD',
    });

    // CMC returns each symbol as an array — take the first (highest market cap)
    const result = {};
    for (const [sym, infoRaw] of Object.entries(data.data || {})) {
      const info = Array.isArray(infoRaw) ? infoRaw[0] : infoRaw;
      const q = info?.quote?.USD || {};
      result[sym] = {
        name:         info.name,
        symbol:       sym,
        price:        q.price,
        change_1h:    q.percent_change_1h,
        change_24h:   q.percent_change_24h,
        change_7d:    q.percent_change_7d,
        volume_24h:   q.volume_24h,
        market_cap:   q.market_cap,
        last_updated: q.last_updated,
      };
    }
    console.log('[CMC] Prices fetched:', Object.keys(result).join(', '));

    res.json({ ok: true, data: result });
  } catch (err) {
    console.error('CMC /prices error:', err.message);
    res.status(500).json({ ok: false, error: err.message });
  }
});

// ── Route: Global market stats ────────────────────────────────────────────
// GET /api/global
app.get('/api/global', async (req, res) => {
  try {
    const data = await cmcFetch('global-metrics/quotes/latest', { convert: 'USD' });
    const q    = data.data?.quote?.USD || {};
    res.json({
      ok: true,
      data: {
        total_market_cap:     q.total_market_cap,
        total_volume_24h:     q.total_volume_24h,
        btc_dominance:        data.data?.btc_dominance,
        eth_dominance:        data.data?.eth_dominance,
        active_cryptocurrencies: data.data?.active_cryptocurrencies,
      },
    });
  } catch (err) {
    console.error('CMC /global error:', err.message);
    res.status(500).json({ ok: false, error: err.message });
  }
});

// ── Route: Top 20 by market cap (for markets page later) ─────────────────
// GET /api/listings?limit=20
app.get('/api/listings', async (req, res) => {
  try {
    const limit = Math.min(parseInt(req.query.limit) || 20, 100);
    const data  = await cmcFetch('cryptocurrency/listings/latest', {
      limit,
      convert: 'USD',
      sort: 'market_cap',
    });

    const result = (data.data || []).map(coin => {
      const q = coin.quote?.USD || {};
      return {
        rank:       coin.cmc_rank,
        name:       coin.name,
        symbol:     coin.symbol,
        price:      q.price,
        change_1h:  q.percent_change_1h,
        change_24h: q.percent_change_24h,
        change_7d:  q.percent_change_7d,
        volume_24h: q.volume_24h,
        market_cap: q.market_cap,
      };
    });

    res.json({ ok: true, data: result });
  } catch (err) {
    console.error('CMC /listings error:', err.message);
    res.status(500).json({ ok: false, error: err.message });
  }
});

// ── Helper: generic HTTPS fetch ──────────────────────────────────────────
// Wallet address: settings page may override it with ?address=0x...
const pickAddr = (req) => /^0x[0-9a-fA-F]{40}$/.test(req.query.address || '') ? req.query.address : WALLET_ADDRESS;

function httpsFetch(hostname, path, headers = {}) {
  return new Promise((resolve, reject) => {
    const options = { hostname, path, method: 'GET', headers: { 'Accept': 'application/json', ...headers } };
    const req = https.request(options, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try { resolve(JSON.parse(data)); }
        catch (e) { reject(new Error('Invalid JSON response')); }
      });
    });
    req.on('error', reject);
    req.end();
  });
}

// ── Route: NFTs owned by wallet (Alchemy) ────────────────────────────────
// GET /api/nfts
app.get('/api/nfts', async (req, res) => {
  try {
    if (ALCHEMY_API_KEY === 'PASTE_YOUR_ALCHEMY_KEY_HERE') {
      return res.json({ ok: false, error: 'Alchemy API key not set in server.js' });
    }
    if (WALLET_ADDRESS === 'PASTE_YOUR_0x_WALLET_ADDRESS_HERE') {
      return res.json({ ok: false, error: 'Wallet address not set in server.js' });
    }

    const path = `/nft/v3/${ALCHEMY_API_KEY}/getNFTsForOwner?owner=${pickAddr(req)}&withMetadata=true&pageSize=100`;
    const data = await httpsFetch('eth-mainnet.g.alchemy.com', path);

    const nfts = (data.ownedNfts || []).map(nft => ({
      tokenId:        nft.tokenId,
      name:           nft.name || nft.contract?.name + ' #' + nft.tokenId,
      collection:     nft.contract?.name || 'Unknown',
      contractAddress: nft.contract?.address,
      image:          nft.image?.cachedUrl || nft.image?.originalUrl || nft.image?.pngUrl || null,
      description:    nft.description || null,
      traits:         (nft.raw?.metadata?.attributes || []).map(a => ({ trait: a.trait_type, value: a.value })),
      tokenType:      nft.contract?.tokenType,
      floorPrice:     nft.contract?.openSeaMetadata?.floorPrice || null,
      floorCurrency:  'ETH',
      openseaUrl:     nft.contract?.openSeaMetadata?.collectionSlug
                        ? `https://opensea.io/collection/${nft.contract.openSeaMetadata.collectionSlug}`
                        : null,
      collectionSlug: nft.contract?.openSeaMetadata?.collectionSlug || null,
      collectionImg:  nft.contract?.openSeaMetadata?.imageUrl || null,
      safelistStatus: nft.contract?.openSeaMetadata?.safelistRequestStatus || null,
    }));

    console.log(`[Alchemy] Found ${nfts.length} NFTs for wallet`);
    res.json({ ok: true, data: nfts, total: nfts.length });
  } catch (err) {
    console.error('Alchemy /nfts error:', err.message);
    res.status(500).json({ ok: false, error: err.message });
  }
});

// ── Route: Collection stats from OpenSea ─────────────────────────────────
// GET /api/nft/collection/:slug
app.get('/api/nft/collection/:slug', async (req, res) => {
  try {
    if (OPENSEA_API_KEY === 'PASTE_YOUR_OPENSEA_KEY_HERE') {
      return res.json({ ok: false, error: 'OpenSea API key not set in server.js' });
    }

    const slug = req.params.slug;
    const [statsData, collData] = await Promise.all([
      httpsFetch('api.opensea.io', `/api/v2/collections/${slug}/stats`, { 'X-API-KEY': OPENSEA_API_KEY }),
      httpsFetch('api.opensea.io', `/api/v2/collections/${slug}`,       { 'X-API-KEY': OPENSEA_API_KEY }),
    ]);

    const s = statsData.total || {};
    res.json({
      ok: true,
      data: {
        name:             collData.name,
        slug,
        description:      collData.description,
        image:            collData.image_url,
        bannerImage:      collData.banner_image_url,
        floorPrice:       statsData.intervals?.[0]?.floor_price || s.floor_price || 0,
        floorCurrency:    'ETH',
        volume24h:        statsData.intervals?.find(i => i.interval === 'one_day')?.volume || 0,
        volume7d:         statsData.intervals?.find(i => i.interval === 'seven_day')?.volume || 0,
        volumeTotal:      s.volume || 0,
        sales24h:         statsData.intervals?.find(i => i.interval === 'one_day')?.sales || 0,
        averagePrice:     s.average_price || 0,
        marketCap:        s.market_cap || 0,
        numOwners:        collData.total_supply || 0,
        totalSupply:      collData.total_supply || 0,
        openseaUrl:       `https://opensea.io/collection/${slug}`,
      },
    });
  } catch (err) {
    console.error('OpenSea /collection error:', err.message);
    res.status(500).json({ ok: false, error: err.message });
  }
});

// ── Route: Specific NFT sale history from OpenSea ────────────────────────
// GET /api/nft/history/:contract/:tokenId
app.get('/api/nft/history/:contract/:tokenId', async (req, res) => {
  try {
    if (OPENSEA_API_KEY === 'PASTE_YOUR_OPENSEA_KEY_HERE') {
      return res.json({ ok: false, error: 'OpenSea API key not set' });
    }
    const { contract, tokenId } = req.params;
    const data = await httpsFetch(
      'api.opensea.io',
      `/api/v2/events/chain/ethereum/contract/${contract}/nfts/${tokenId}?event_type=sale&limit=10`,
      { 'X-API-KEY': OPENSEA_API_KEY }
    );

    const events = (data.asset_events || []).map(e => ({
      eventType:   e.event_type,
      date:        e.closing_date ? new Date(e.closing_date * 1000).toLocaleDateString() : null,
      salePrice:   e.payment ? (parseInt(e.payment.quantity) / 1e18).toFixed(4) : null,
      currency:    e.payment?.symbol || 'ETH',
      seller:      e.seller,
      buyer:       e.buyer,
      marketplace: 'OpenSea',
    }));

    res.json({ ok: true, data: events });
  } catch (err) {
    console.error('OpenSea /history error:', err.message);
    res.status(500).json({ ok: false, error: err.message });
  }
});

// ── Route: Search NFT collection by contract address ─────────────────────
// GET /api/nft/search-contract/:address
app.get('/api/nft/search-contract/:address', async (req, res) => {
  try {
    if (OPENSEA_API_KEY === 'PASTE_YOUR_OPENSEA_KEY_HERE') {
      return res.json({ ok: false, error: 'OpenSea API key not set' });
    }
    // First get the collection slug from the contract
    const contractData = await httpsFetch(
      'api.opensea.io',
      `/api/v2/chain/ethereum/contract/${req.params.address}`,
      { 'X-API-KEY': OPENSEA_API_KEY }
    );
    const slug = contractData.collection;
    if (!slug) return res.json({ ok: false, error: 'No collection found for this contract' });

    // Then reuse the collection route logic
    const [coll, stats] = await Promise.all([
      httpsFetch('api.opensea.io', `/api/v2/collections/${slug}`,       { 'X-API-KEY': OPENSEA_API_KEY }),
      httpsFetch('api.opensea.io', `/api/v2/collections/${slug}/stats`, { 'X-API-KEY': OPENSEA_API_KEY }),
    ]);
    const s = stats.total || {};
    const dayInterval = (stats.intervals || []).find(i => i.interval === 'one_day') || {};
    res.json({
      ok: true,
      data: {
        name: coll.name, slug, description: coll.description,
        image: coll.image_url, bannerImage: coll.banner_image_url,
        floorPrice: dayInterval.floor_price || s.floor_price || 0,
        volume24h:  dayInterval.volume || 0,
        volume7d:   (stats.intervals || []).find(i => i.interval === 'seven_day')?.volume || 0,
        volumeTotal: s.volume || 0,
        sales24h:   dayInterval.sales || 0,
        averagePrice: s.average_price || 0,
        marketCap:  s.market_cap || 0,
        openseaUrl: `https://opensea.io/collection/${slug}`,
      },
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// ── Route: Trending NFT collections (OpenSea) ───────────────────────────
// GET /api/nft/trending
// Fetches stats for the top collections in parallel
app.get('/api/nft/trending', async (req, res) => {
  try {
    if (OPENSEA_API_KEY === 'PASTE_YOUR_OPENSEA_KEY_HERE') {
      return res.json({ ok: false, error: 'OpenSea API key not set' });
    }

    const TOP_SLUGS = [
      'boredapeyachtclub', 'pudgypenguins', 'azuki', 'doodles-official',
      'clonex', 'cryptopunks', 'proof-moonbirds', 'mutant-ape-yacht-club',
      'the-sandbox', 'lilpudgys'
    ];

    // Fetch all in parallel
    const results = await Promise.allSettled(
      TOP_SLUGS.map(slug =>
        Promise.all([
          httpsFetch('api.opensea.io', `/api/v2/collections/${slug}`,       { 'X-API-KEY': OPENSEA_API_KEY }),
          httpsFetch('api.opensea.io', `/api/v2/collections/${slug}/stats`, { 'X-API-KEY': OPENSEA_API_KEY }),
        ])
      )
    );

    const data = results
      .filter(r => r.status === 'fulfilled')
      .map(r => {
        const [coll, stats] = r.value;
        const dayInterval = (stats.intervals || []).find(i => i.interval === 'one_day') || {};
        const floor  = dayInterval.floor_price || stats.total?.floor_price || 0;
        const vol24h = dayInterval.volume || 0;
        const chg24h = dayInterval.floor_price_percentage_change || 0;
        return {
          name:       coll.name,
          slug:       coll.collection,
          image:      coll.image_url,
          floor,
          volume24h:  vol24h,
          change24h:  chg24h,
          openseaUrl: `https://opensea.io/collection/${coll.collection}`,
        };
      })
      .filter(c => c.name) // drop any that failed to parse
      .sort((a, b) => b.volume24h - a.volume24h); // sort by volume

    console.log('[OpenSea] Trending fetched:', data.length, 'collections');
    res.json({ ok: true, data });
  } catch (err) {
    console.error('OpenSea /trending error:', err.message);
    res.status(500).json({ ok: false, error: err.message });
  }
});

// ── Route: Recent whale sales (OpenSea events) ────────────────────────────
// GET /api/nft/whales
app.get('/api/nft/whales', async (req, res) => {
  try {
    if (OPENSEA_API_KEY === 'PASTE_YOUR_OPENSEA_KEY_HERE') {
      return res.json({ ok: false, error: 'OpenSea API key not set' });
    }
    const data = await httpsFetch(
      'api.opensea.io',
      '/api/v2/events/chain/ethereum?event_type=sale&limit=20',
      { 'X-API-KEY': OPENSEA_API_KEY }
    );
    const result = (data.asset_events || [])
      .filter(e => {
        const eth = e.payment ? parseInt(e.payment.quantity) / 1e18 : 0;
        return eth >= 2; // only sales >= 2 ETH
      })
      .slice(0, 8)
      .map(e => {
        const eth  = e.payment ? (parseInt(e.payment.quantity) / 1e18).toFixed(3) : '—';
        const mins = e.closing_date ? Math.floor((Date.now()/1000 - e.closing_date) / 60) : 0;
        const time = mins < 60 ? mins + 'm ago' : Math.floor(mins/60) + 'h ago';
        const wallet = e.buyer ? e.buyer.slice(0,4) + '…' + e.buyer.slice(-3) : '—';
        return {
          name:   e.nft?.name || e.nft?.identifier ? (e.nft.collection + ' #' + e.nft.identifier) : 'Unknown NFT',
          image:  e.nft?.image_url || null,
          price:  eth,
          type:   'buy',
          qty:    1,
          wallet,
          time,
        };
      });
    console.log('[OpenSea] Whale sales fetched:', result.length);
    res.json({ ok: true, data: result });
  } catch (err) {
    console.error('OpenSea /whales error:', err.message);
    res.status(500).json({ ok: false, error: err.message });
  }
});

// ── Route: NFT news (via RSS proxy) ──────────────────────────────────────
// GET /api/nft/news
app.get('/api/nft/news', async (req, res) => {
  try {
    // Use RSS2JSON free service to parse NFT-related RSS feeds
    const feed = await httpsFetch(
      'api.rss2json.com',
      '/v1/api.json?rss_url=https%3A%2F%2Fdecrypt.co%2Ffeed&count=10'
    );
    const items = (feed.items || [])
      .filter(item => {
        const text = (item.title + ' ' + (item.description || '')).toLowerCase();
        return text.includes('nft') || text.includes('opensea') || text.includes('blur') || text.includes('collection');
      })
      .slice(0, 6)
      .map(item => {
        const published = new Date(item.pubDate);
        const diffH     = Math.floor((Date.now() - published) / 3600000);
        const time      = diffH < 1 ? 'Just now' : diffH < 24 ? diffH + 'h ago' : Math.floor(diffH/24) + 'd ago';
        return { title: item.title, url: item.link, source: 'Decrypt', time };
      });
    res.json({ ok: true, data: items });
  } catch (err) {
    console.error('News /nft/news error:', err.message);
    res.status(500).json({ ok: false, error: err.message });
  }
});

// ── Route: latest crypto news (CoinDesk RSS, cached 5 min) ────────────────
// GET /api/news
const NEWS_FEED_URL = 'https://www.coindesk.com/arc/outboundfeeds/rss';
const NEWS_CACHE_MS = 5 * 60 * 1000;
let newsCache = { items: null, fetchedAt: 0 };

function newsDecodeEntities(s) {
  return String(s || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => {
      const code = Number(n);
      return (code >= 0 && code <= 0x10ffff) ? String.fromCodePoint(code) : '';
    })
    .replace(/&#x([0-9a-fA-F]+);/g, (_, n) => {
      const code = parseInt(n, 16);
      return (code >= 0 && code <= 0x10ffff) ? String.fromCodePoint(code) : '';
    });
}

function newsXmlTag(block, tag) {
  const re = new RegExp('<' + tag + '(?:\\s[^>]*)?>\\s*(?:<!\\[CDATA\\[([\\s\\S]*?)\\]\\]>|([\\s\\S]*?))\\s*</' + tag + '>', 'i');
  const m = block.match(re);
  if (!m) return '';
  return newsDecodeEntities(m[1] != null ? m[1] : (m[2] || '')).replace(/\s+/g, ' ').trim();
}

function newsStripHtml(s) {
  return newsDecodeEntities(String(s || '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}

function newsIsCoinDeskUrl(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && (u.hostname === 'www.coindesk.com' || u.hostname === 'coindesk.com');
  } catch (e) {
    return false;
  }
}

function newsPickCategory(block) {
  const cats = [];
  const re = /<category([^>]*)>(?:\s*<!\[CDATA\[([\s\S]*?)\]\]>|\s*([\s\S]*?))<\/category>/gi;
  let m;
  while ((m = re.exec(block))) {
    const attrs = m[1] || '';
    const text = newsDecodeEntities(m[2] != null ? m[2] : (m[3] || '')).replace(/\s+/g, ' ').trim();
    if (!text || /^news$/i.test(text)) continue;
    const domain = (attrs.match(/domain="([^"]*)"/) || [])[1] || '';
    cats.push({ text, domain });
  }
  const section = cats.find(c => /coindesk\.com\/.+/i.test(c.domain) && !/\/tag/i.test(c.domain));
  if (section) return section.text;
  const notTag = cats.find(c => c.domain !== 'tag');
  return (notTag || cats[0] || {}).text || '';
}

function parseCoinDeskRss(xml) {
  const items = [];
  const re = /<item>([\s\S]*?)<\/item>/gi;
  let m;
  while ((m = re.exec(xml)) && items.length < 20) {
    const block = m[1];
    const title = newsXmlTag(block, 'title');
    let link = newsXmlTag(block, 'link');
    if (!link) {
      const g = block.match(/<guid[^>]*isPermaLink="true"[^>]*>([\s\S]*?)<\/guid>/i);
      if (g) link = newsDecodeEntities(g[1]).trim();
    }
    if (!title || !newsIsCoinDeskUrl(link)) continue;
    const publishedRaw = newsXmlTag(block, 'pubDate');
    const publishedDate = publishedRaw ? new Date(publishedRaw) : null;
    const published = publishedDate && !isNaN(publishedDate.getTime()) ? publishedDate.toISOString() : null;
    let description = newsStripHtml(newsXmlTag(block, 'description'));
    if (description.length > 220) description = description.slice(0, 217).replace(/\s+\S*$/, '') + '\u2026';
    const category = newsPickCategory(block);
    const item = { title, link, published };
    if (description) item.description = description;
    if (category) item.category = category;
    items.push(item);
  }
  return items;
}

async function fetchCoinDeskNews() {
  const now = Date.now();
  if (newsCache.items && now - newsCache.fetchedAt < NEWS_CACHE_MS) {
    return {
      ok: true,
      cached: true,
      stale: false,
      fetchedAt: new Date(newsCache.fetchedAt).toISOString(),
      source: 'CoinDesk',
      items: newsCache.items,
    };
  }
  try {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 12000);
    const r = await fetch(NEWS_FEED_URL, {
      signal: ac.signal,
      redirect: 'follow',
      headers: {
        'User-Agent': 'CIPHER-Dashboard/1.0 (crypto news panel; +https://cryptodash.io)',
        'Accept': 'application/rss+xml, application/xml, text/xml, */*',
      },
    });
    clearTimeout(timer);
    if (!r.ok) throw new Error('CoinDesk RSS HTTP ' + r.status);
    const xml = await r.text();
    const items = parseCoinDeskRss(xml);
    if (!items.length) throw new Error('CoinDesk RSS had no items');
    newsCache = { items, fetchedAt: Date.now() };
    return {
      ok: true,
      cached: false,
      stale: false,
      fetchedAt: new Date(newsCache.fetchedAt).toISOString(),
      source: 'CoinDesk',
      items,
    };
  } catch (err) {
    if (newsCache.items) {
      return {
        ok: true,
        cached: true,
        stale: true,
        error: 'Could not refresh CoinDesk news',
        fetchedAt: new Date(newsCache.fetchedAt).toISOString(),
        source: 'CoinDesk',
        items: newsCache.items,
      };
    }
    throw err;
  }
}

app.get('/api/news', async (req, res) => {
  try {
    const payload = await fetchCoinDeskNews();
    res.json(payload);
  } catch (err) {
    console.error('News /api/news error:', err.message);
    res.status(502).json({ ok: false, error: 'Could not load CoinDesk news' });
  }
});

// ── Catch-all: serve dashboard (skip API + breakout assets) ───────────────
// -- Route: USD to AUD exchange rate (free, no key; cached 1 hour) --
let fxCache = { rate: null, at: 0 };
app.get('/api/fx', async (req, res) => {
  try {
    if (!fxCache.rate || Date.now() - fxCache.at > 3600000) {
      const r = await fetch('https://open.er-api.com/v6/latest/USD');
      const j = await r.json();
      if (j.result !== 'success' || !j.rates || !j.rates.AUD) throw new Error('FX source unavailable');
      fxCache = { rate: j.rates.AUD, at: Date.now() };
    }
    res.json({ ok: true, base: 'USD', AUD: fxCache.rate, updated: new Date(fxCache.at).toISOString() });
  } catch (err) {
    if (fxCache.rate) return res.json({ ok: true, base: 'USD', AUD: fxCache.rate, stale: true });
    res.status(502).json({ ok: false, error: err.message });
  }
});

// -- Route: wallet activity (Alchemy asset transfers, in + out) --
app.get('/api/wallet/history', async (req, res) => {
  try {
    if (ALCHEMY_API_KEY === 'PASTE_YOUR_ALCHEMY_KEY_HERE') return res.json({ ok: false, error: 'Alchemy API key not set' });
    const url = 'https://eth-mainnet.g.alchemy.com/v2/' + ALCHEMY_API_KEY;
    const call = async (dir) => {
      const params = { fromBlock: '0x0', category: ['external', 'erc20', 'erc721', 'erc1155'], withMetadata: true, excludeZeroValue: true, maxCount: '0x64', order: 'desc' };
      params[dir] = pickAddr(req);
      const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: 1, jsonrpc: '2.0', method: 'alchemy_getAssetTransfers', params: [params] }) });
      const j = await r.json();
      if (j.error) throw new Error(j.error.message);
      return (j.result.transfers || []).map(t => ({
        hash: t.hash, dir: dir === 'toAddress' ? 'in' : 'out', category: t.category,
        asset: t.asset || (t.category === 'erc721' || t.category === 'erc1155' ? 'NFT' : '?'),
        value: t.value, tokenId: t.erc721TokenId || (t.erc1155Metadata && t.erc1155Metadata[0] && t.erc1155Metadata[0].tokenId) || null,
        counterparty: dir === 'toAddress' ? t.from : t.to, time: t.metadata && t.metadata.blockTimestamp,
      }));
    };
    const [ins, outs] = await Promise.all([call('toAddress'), call('fromAddress')]);
    const all = [...ins, ...outs].sort((a, b) => new Date(b.time) - new Date(a.time)).slice(0, 150);
    res.json({ ok: true, wallet: pickAddr(req), data: all });
  } catch (err) {
    res.status(502).json({ ok: false, error: err.message });
  }
});

// -- Route: connection status (never returns keys) --
app.get('/api/status', async (req, res) => {
  const set = v => !!v && !String(v).startsWith('PASTE_');
  const out = {
    auth: !!DASH_PASSWORD, user: DASH_PASSWORD ? DASH_USER : null, wallet: WALLET_ADDRESS,
    services: {
      coinmarketcap: { set: set(CMC_API_KEY) }, opensea: { set: set(OPENSEA_API_KEY) },
      alchemy: { set: set(ALCHEMY_API_KEY) }, coinspot: { set: !!(process.env.COINSPOT_API_KEY && process.env.COINSPOT_API_SECRET) },
    },
  };
  if (req.query.test) {
    const t = async (name, fn) => { if (!out.services[name].set) return; try { out.services[name].ok = await fn(); } catch (e) { out.services[name].ok = false; out.services[name].error = e.message; } };
    await Promise.all([
      t('coinmarketcap', async () => { const j = await cmcFetch('key/info'); return !!(j && j.data); }),
      t('opensea', async () => { const j = await httpsFetch('api.opensea.io', '/api/v2/collections/sappy-seals', { 'X-API-KEY': OPENSEA_API_KEY }); return !!(j && j.collection); }),
      t('alchemy', async () => { const r = await fetch('https://eth-mainnet.g.alchemy.com/v2/' + ALCHEMY_API_KEY, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: 1, jsonrpc: '2.0', method: 'eth_blockNumber' }) }); const j = await r.json(); return !!j.result; }),
      t('coinspot', async () => { const body = JSON.stringify({ nonce: Date.now() }); const sign = require('crypto').createHmac('sha512', process.env.COINSPOT_API_SECRET).update(body).digest('hex'); const r = await fetch('https://www.coinspot.com.au/api/v2/ro/status', { method: 'POST', headers: { 'Content-Type': 'application/json', key: process.env.COINSPOT_API_KEY, sign }, body }); const j = await r.json(); return j.status === 'ok'; }),
    ]);
  }
  res.json({ ok: true, ...out });
});

// -- Route: CoinSpot completed trades (read-only API key) --
app.get('/api/coinspot/trades', async (req, res) => {
  try {
    const key = process.env.COINSPOT_API_KEY, secret = process.env.COINSPOT_API_SECRET;
    if (!key || !secret) return res.json({ ok: false, error: 'CoinSpot key not set in .env' });
    const body = JSON.stringify({ nonce: Date.now() });
    const sign = require('crypto').createHmac('sha512', secret).update(body).digest('hex');
    const r = await fetch('https://www.coinspot.com.au/api/v2/ro/my/orders/completed', { method: 'POST', headers: { 'Content-Type': 'application/json', key, sign }, body });
    const j = await r.json();
    if (j.status !== 'ok') throw new Error(j.message || 'CoinSpot error');
    const map = (o, side) => ({ id: 'cs-' + side + '-' + o.coin + '-' + (o.solddate || o.created) + '-' + o.amount, side, sym: String(o.coin).toUpperCase(), market: o.market, qty: Number(o.amount), rate: Number(o.rate), total: Number(o.total), audtotal: Number(o.audtotal), fee: Number(o.audfeeExGst || 0) + Number(o.audGst || 0), created: o.solddate || o.created });
    res.json({ ok: true, data: [...(j.buyorders || []).map(o => map(o, 'buy')), ...(j.sellorders || []).map(o => map(o, 'sell'))] });
  } catch (err) {
    res.status(502).json({ ok: false, error: err.message });
  }
});

app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api') || req.path.startsWith('/breakout')) return next();
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// ── Start ─────────────────────────────────────────────────────────────────
app.listen(PORT, () => {
  console.log(`\n✅  CIPHER proxy running at http://localhost:${PORT}`);
  console.log(`    Dashboard → http://localhost:${PORT}`);
  console.log(`    Breakout  → http://localhost:${PORT}/breakout/`);
  console.log(`    Prices API → http://localhost:${PORT}/api/prices`);
  console.log(`    Scores API → http://localhost:${PORT}/api/scores (proxied → :${BREAKOUT_PORT})`);
  console.log(`    Global API → http://localhost:${PORT}/api/global\n`);

  if (!process.env.CMC_API_KEY) {
    console.warn('ℹ️  Using embedded CMC API key fallback. Set CMC_API_KEY in the environment to override.\n');
  }

  const missing = [];
  if (CMC_API_KEY     === 'PASTE_YOUR_CMC_KEY_HERE')           missing.push('CMC_API_KEY');
  if (ALCHEMY_API_KEY === 'PASTE_YOUR_ALCHEMY_KEY_HERE')       missing.push('ALCHEMY_API_KEY');
  if (OPENSEA_API_KEY === 'PASTE_YOUR_OPENSEA_KEY_HERE')       missing.push('OPENSEA_API_KEY');
  if (WALLET_ADDRESS  === 'PASTE_YOUR_0x_WALLET_ADDRESS_HERE') missing.push('WALLET_ADDRESS');
  if (missing.length) {
    console.warn('⚠️  Missing keys in server.js:', missing.join(', '));
    console.warn('   Open server.js and fill in the placeholders at the top.\n');
  } else {
    console.log('✅  All API keys configured\n');
  }
});
