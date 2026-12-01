// Captures only the new copied store visual variations (never overwrites existing PNGs).
// Run: node scripts/store-shots/shoot-variants.js [outDir] [optional filter...]
const { spawn } = require('child_process'), fs = require('fs'), path = require('path'), http = require('http');
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 9337, HTTP_PORT = 5192;
const here = __dirname, root = path.join(here, '..', '..');
const out = process.argv[2] || path.join(root, 'docs', 'store', 'screenshots');
const sleep = ms => new Promise(r => setTimeout(r, ms));

const mock = fs.readFileSync(path.join(here, 'mock.js'));
const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.woff2': 'font/woff2', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml' };

const startServer = () => new Promise(resolve => {
  const srv = http.createServer((req, res) => {
    const u = decodeURIComponent(req.url.split('?')[0]);
    if (u === '/__mock.js') { res.setHeader('content-type', 'text/javascript'); return res.end(mock); }
    const f = u.startsWith('/h/') ? path.join(here, u) : path.join(root, u);
    fs.readFile(f, (e, b) => {
      if (e) { res.statusCode = 404; return res.end('nf'); }
      res.setHeader('content-type', types[path.extname(f)] || 'application/octet-stream');
      if (u.endsWith('.html')) b = Buffer.from(b.toString().replace(/<script src="[^"]*src\/core\/lang\.js">/, m => '<script src="/__mock.js"></script>' + m));
      res.end(b);
    });
  });
  srv.listen(HTTP_PORT, '127.0.0.1', () => resolve(srv));
});

const BASE = `http://127.0.0.1:${HTTP_PORT}`;

const SHOTS = [
  { file: 'promo-tile-440x280-v1-quiz.png', url: `${BASE}/h/tile-v1-quiz.html`, vp: [440, 280], wait: 400 },
  { file: 'promo-tile-440x280-v2-prep.png', url: `${BASE}/h/tile-v2-prep.html`, vp: [440, 280], wait: 400 },
  { file: 'promo-tile-440x280-v3-master.png', url: `${BASE}/h/tile-v3-master.html`, vp: [440, 280], wait: 400 },
  { file: 'promo-tile-440x280-v4-platforms.png', url: `${BASE}/h/tile-v4-platforms.html`, vp: [440, 280], wait: 400 },
  { file: 'promo-tile-440x280-v5-platforms-dark.png', url: `${BASE}/h/tile-v5-platforms-dark.html`, vp: [440, 280], wait: 400 },
  { file: 'promo-tile-440x280-v6-paper-platforms.png', url: `${BASE}/h/tile-v6-paper-platforms.html`, vp: [440, 280], wait: 400 },
  { file: 'promo-tile-440x280-v7-product-ui.png', url: `${BASE}/h/tile-v7-product-ui.html`, vp: [440, 280], wait: 400 },
  { file: 'promo-tile-440x280-v8-previd-quiz.png', url: `${BASE}/h/tile-v8-previd-quiz.html`, vp: [440, 280], wait: 400 },
  { file: 'promo-tile-440x280-dark-a.png', url: `${BASE}/h/tile-dark-a.html`, vp: [440, 280], wait: 400 },
  { file: 'promo-tile-440x280-dark-b.png', url: `${BASE}/h/tile-dark-b.html`, vp: [440, 280], wait: 400 },
  { file: 'promo-tile-440x280-light-a.png', url: `${BASE}/h/tile-light-a.html`, vp: [440, 280], wait: 400 },
  { file: 'promo-tile-440x280-light-b.png', url: `${BASE}/h/tile-light-b.html`, vp: [440, 280], wait: 400 },
  {
    file: '02-tip-en-platforms.png',
    url: `${BASE}/h/shot-02-tip-platforms.html?set=en`,
    vp: [1280, 800],
    click: [754, 558],
    wait: 700,
  },
];

(async () => {
  fs.mkdirSync(out, { recursive: true });
  const srv = await startServer();
  const proc = spawn(CHROME, [
    '--headless=new',
    `--remote-debugging-port=${PORT}`,
    '--user-data-dir=' + path.join(process.env.TEMP, 'shoot-profile-variants'),
    '--hide-scrollbars',
    '--force-device-scale-factor=1',
    '--no-first-run',
    'about:blank'
  ], { stdio: 'ignore' });

  let ws;
  for (let i = 0; i < 40; i++) {
    try {
      const t = await (await fetch(`http://127.0.0.1:${PORT}/json/new?about:blank`, { method: 'PUT' })).json();
      ws = new WebSocket(t.webSocketDebuggerUrl);
      break;
    } catch { await sleep(250); }
  }
  await new Promise(r => ws.addEventListener('open', r));
  let id = 0; const pending = new Map();
  ws.addEventListener('message', e => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } });
  const send = (method, params = {}) => new Promise(r => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  await send('Page.enable');

  const clickAt = async (x, y) => {
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
      await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
    }
  };

  const filter = process.argv.slice(3);
  const list = filter.length ? SHOTS.filter(s => filter.some(f => s.file.includes(f))) : SHOTS;
  for (const s of list) {
    await send('Emulation.setDeviceMetricsOverride', { width: s.vp[0], height: s.vp[1], deviceScaleFactor: 1, mobile: false });
    await send('Page.navigate', { url: s.url });
    await sleep(1600);
    if (s.click) await clickAt(s.click[0], s.click[1]);
    await sleep(s.wait || 500);
    const r = await send('Page.captureScreenshot', { format: 'png' });
    const dest = path.join(out, s.file);
    const buf = Buffer.from(r.result.data, 'base64');
    for (let attempt = 0; attempt < 5; attempt++) {
      try { fs.writeFileSync(dest, buf); break; }
      catch (err) { if (attempt === 4) throw err; await sleep(300); }
    }
    console.log('saved', s.file);
  }

  ws.close();
  proc.kill();
  srv.close();
})();
