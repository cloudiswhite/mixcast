import http from 'node:http';
import https from 'node:https';
import { readFile, mkdir, writeFile, rename, copyFile, constants } from 'node:fs/promises';
import { networkInterfaces, homedir } from 'node:os';
import { randomBytes, randomUUID } from 'node:crypto';
import { join, extname, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import QRCode from 'qrcode';
import * as selfsigned from 'selfsigned';
import { FFMPEG } from './ffmpeg.js';
import { ndi } from './ndi.js';
import { Feed, Destination } from './egress.js';
import { Ingest } from './ingest.js';
import { VirtualCamera, vcamStatus } from './vcam.js';
import { validOutput, validInput, isLocalHost, safeEqual } from './util.js';

const PORT = +(process.env.PORT || 8787), LAN_PORT = +(process.env.LAN_PORT || PORT + 1);
const PUBLIC = fileURLToPath(new URL('../public/', import.meta.url));
const DATA = process.env.MIXCAST_DATA || join(homedir(), '.mixcast');
const FILE = join(DATA, 'settings.json');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2', '.png': 'image/png' };
// Halaman yang boleh dibuka perangkat lain di jaringan. Studio tidak termasuk.
const LAN_PAGES = { '/cam': 'cam.html', '/view': 'view.html', '/remote': 'remote.html' };
const LAN_ASSETS = /^\/(lan\.css|fonts\/[\w-]+\.woff2|img\/[\w-]+\.png|js\/lan\.js)$/;
const COMMANDS = new Set(['cut', 'auto', 'preview', 'program', 'ftb', 'overlay', 'transition', 'record']);

// ---------- Pengaturan ----------
await mkdir(DATA, { recursive: true });
// Versi pertama bernama CastDeck: bawa tujuan dan stream key-nya.
if (!process.env.MIXCAST_DATA) await copyFile(join(homedir(), '.castdeck', 'settings.json'), FILE, constants.COPYFILE_EXCL).catch(() => {});
let settings = { destinations: [], apiToken: randomBytes(18).toString('base64url'), lanToken: randomBytes(9).toString('base64url') };
try { settings = { ...settings, ...JSON.parse(await readFile(FILE, 'utf8')) }; }
catch (e) { if (e.code !== 'ENOENT') { await rename(FILE, FILE + '.rusak').catch(() => {}); console.warn('Pengaturan tidak terbaca, disimpan sebagai settings.json.rusak'); } }
let saving = Promise.resolve();
const save = () => (saving = saving.then(async () => {
  await writeFile(FILE + '.tmp', JSON.stringify(settings, null, 2), { mode: 0o600 });
  await rename(FILE + '.tmp', FILE);
}).catch(e => console.error('Gagal menyimpan pengaturan:', e.message)));
await save();

// Halaman web yang boleh mengendalikan bridge ini, selain studio lokal (lihat package.json).
const ORIGINS = new Set((process.env.MIXCAST_ORIGINS?.split(',') || JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).mixcast?.origins || []).map(s => s.trim()));

// ---------- State ----------
let studio = null, state = { sources: [], pgm: null, pvw: null };
const peers = new Map(), apis = new Set(), ingests = new Map(), expected = new Map();
const feeds = { main: new Feed('main'), vertical: new Feed('vertical') };
const dests = new Map();
const send = (ws, m) => { if (ws?.readyState === 1) ws.send(JSON.stringify(m)); };
const toStudio = m => send(studio, m);
const listen = () => { for (const p of peers.values()) if (p.role !== 'view') send(p.ws, { t: 'state', state }); for (const a of apis) send(a, { t: 'state', state }); };
const makeDest = d => dests.set(d.id, new Destination(d, feeds[d.canvas], s => toStudio({ t: 'dest-status', status: s })));
settings.destinations.forEach(makeDest);
for (const f of Object.values(feeds)) f.onFail = e => toStudio({ t: 'feed-fail', canvas: f.canvas, error: e || 'Encoder berhenti' });
const publicDest = d => ({ id: d.id, name: d.name, platform: d.platform, type: d.type, url: d.url, canvas: d.canvas, hasKey: !!d.key });
const destList = () => toStudio({ t: 'dests', dests: settings.destinations.map(publicDest), status: [...dests.values()].map(d => d.status) });

function lanAddress() {
  const all = Object.entries(networkInterfaces()).flatMap(([n, l]) => l.filter(a => a.family === 'IPv4' && !a.internal).map(a => ({ n, ip: a.address })));
  const score = a => (/^192\.168\./.test(a.ip) ? 0 : /^10\./.test(a.ip) ? 1 : 2) + (/docker|veth|vEthernet|vmnet|virtual|br-/i.test(a.n) ? 5 : 0);
  return all.sort((a, b) => score(a) - score(b))[0]?.ip || '127.0.0.1';
}
const lanUrl = page => `https://${lanAddress()}:${LAN_PORT}/${page}?k=${settings.lanToken}`;

function command(m) {
  if (!COMMANDS.has(m?.cmd)) return 'Perintah tidak dikenal';
  if (!studio) return 'Studio belum dibuka';
  toStudio({ t: 'cmd', cmd: m.cmd, id: m.id === undefined ? undefined : String(m.id).slice(0, 80), on: typeof m.on === 'boolean' ? m.on : undefined });
  return null;
}

// ---------- HTTP ----------
async function file(res, name) {
  const p = normalize(join(PUBLIC, name));
  if (!p.startsWith(normalize(PUBLIC)) || p.split(sep).some(x => x.startsWith('.') && x.length > 1)) return res.writeHead(404).end();
  try {
    const b = await readFile(p);
    res.writeHead(200, { 'content-type': MIME[extname(p)] || 'application/octet-stream', 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' }).end(b);
  } catch { res.writeHead(404, { 'content-type': 'text/plain' }).end('Tidak ditemukan'); }
}
const json = (res, code, body) => res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(body));
async function body(req) { let s = ''; for await (const c of req) { s += c; if (s.length > 1e5) throw new Error('Terlalu besar'); } return s ? JSON.parse(s) : {}; }

const local = http.createServer(async (req, res) => {
  if (!isLocalHost(req.headers.host)) return res.writeHead(403).end(); // cegah DNS rebinding
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname.startsWith('/api/')) {
      res.setHeader('access-control-allow-origin', '*');
      res.setHeader('access-control-allow-headers', 'authorization, content-type');
      if (req.method === 'OPTIONS') return res.writeHead(204, { 'access-control-allow-private-network': 'true' }).end();
      if (!safeEqual((req.headers.authorization || '').replace(/^Bearer /, ''), settings.apiToken)) return json(res, 401, { error: 'Token API salah' });
      if (url.pathname === '/api/state' && req.method === 'GET') return json(res, 200, state);
      if (url.pathname === '/api/command' && req.method === 'POST') { const e = command(await body(req)); return json(res, e ? 400 : 200, e ? { error: e } : { ok: true }); }
      return json(res, 404, { error: 'Tidak ditemukan' });
    }
    if (req.method !== 'GET') return res.writeHead(405).end();
    return file(res, url.pathname === '/' ? 'index.html' : url.pathname === '/program' ? 'program.html' : decodeURIComponent(url.pathname));
  } catch (e) { json(res, 400, { error: e.message }); }
});

const cert = await (async () => {
  if (settings.cert?.until > Date.now() + 864e5) return settings.cert;
  const c = await selfsigned.generate([{ name: 'commonName', value: 'MixCast' }], { keySize: 2048, days: 365, algorithm: 'sha256' });
  settings.cert = { key: c.private, cert: c.cert, until: Date.now() + 360 * 864e5 };
  await save();
  return settings.cert;
})();
const lan = https.createServer({ key: cert.key, cert: cert.cert }, (req, res) => {
  const { pathname } = new URL(req.url, 'https://lan');
  if (req.method === 'GET' && LAN_PAGES[pathname]) return file(res, LAN_PAGES[pathname]);
  if (req.method === 'GET' && LAN_ASSETS.test(pathname)) return file(res, pathname);
  res.writeHead(404).end();
});

// ---------- WebSocket ----------
const wss = new WebSocketServer({ noServer: true, maxPayload: 32 * 1024 * 1024 });
const upgrade = (req, sock, head, fn) => wss.handleUpgrade(req, sock, head, ws => { ws.on('error', () => {}); fn(ws); });
const deny = sock => { sock.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); };
const onJson = (ws, fn) => ws.on('message', (d, bin) => { if (bin) return; let m; try { m = JSON.parse(d); } catch { return; } Promise.resolve(fn(m)).catch(e => send(ws, { t: 'error', error: e.message })); });

local.on('upgrade', (req, sock, head) => {
  if (!isLocalHost(req.headers.host)) return deny(sock);
  const url = new URL(req.url, 'http://localhost'), q = url.searchParams;
  if (url.pathname === '/ws/api') return safeEqual(q.get('token'), settings.apiToken) ? upgrade(req, sock, head, onApi) : deny(sock);
  // Selain API ber-token, hanya halaman studio sendiri yang boleh tersambung.
  if (req.headers.origin !== 'http://' + req.headers.host && !ORIGINS.has(req.headers.origin)) return deny(sock);
  if (url.pathname === '/ws/studio') return upgrade(req, sock, head, onStudio);
  if (url.pathname === '/ws/feed' && feeds[q.get('canvas')]) return upgrade(req, sock, head, ws => onFeed(ws, feeds[q.get('canvas')]));
  if (url.pathname === '/ws/vcam') return upgrade(req, sock, head, onVcam);
  if (url.pathname === '/ws/source' && expected.has(q.get('id'))) return upgrade(req, sock, head, ws => onSource(ws, expected.get(q.get('id'))));
  deny(sock);
});
lan.on('upgrade', (req, sock, head) => {
  const q = new URL(req.url, 'https://lan').searchParams;
  if (!req.url.startsWith('/ws/lan') || !safeEqual(q.get('k'), settings.lanToken) || !['cam', 'view', 'remote'].includes(q.get('role'))) return deny(sock);
  upgrade(req, sock, head, ws => onPeer(ws, q.get('role'), (q.get('name') || '').slice(0, 40), (q.get('device') || '').slice(0, 40)));
});

function onApi(ws) {
  apis.add(ws); ws.on('close', () => apis.delete(ws));
  send(ws, { t: 'state', state });
  onJson(ws, m => { const e = command(m); if (e) send(ws, { t: 'error', error: e }); });
}

function onPeer(ws, role, name, device) {
  const id = randomUUID();
  peers.set(id, { ws, role });
  send(ws, { t: 'hello', studio: !!studio });
  if (role !== 'view') send(ws, { t: 'state', state });
  onJson(ws, m => {
    if (m.t === 'signal' && role !== 'remote') toStudio({ t: 'signal', peer: id, role, name, device, data: m.data });
    if (m.t === 'cmd' && role === 'remote') command(m);
  });
  ws.on('close', () => { peers.delete(id); toStudio({ t: 'peer-gone', peer: id }); });
}

function onFeed(ws, feed) {
  let opened = false;
  ws.on('message', (d, bin) => {
    if (bin) { if (opened) feed.write(d); return; }
    if (opened) return;
    const m = JSON.parse(d), int = (v, a, b, def) => (Number.isInteger(v) && v >= a && v <= b ? v : def);
    feed.open({ codec: m.codec === 'h264' ? 'h264' : 'vpx', reencode: !!m.reencode, fps: int(m.fps, 10, 60, 30), width: int(m.width, 160, 3840, 1280), height: int(m.height, 160, 3840, 720), kbps: int(m.kbps, 300, 50000, 4500) });
    opened = true; feed.ws = ws;
    toStudio({ t: 'feed-open', canvas: feed.canvas, encoder: feed.encoder });
  });
  ws.on('close', () => { if (feed.ws === ws) feed.close(); });
}

let vcam = null;
function onVcam(ws) {
  let cam = null, opening = false; const say = (state, error = '') => { if (vcam === ws || state === 'error') toStudio({ t: 'vcam', state, error }); };
  vcam?.close(); vcam = ws;
  ws.on('message', async (d, bin) => {
    if (bin) { cam?.write(d); return; }
    if (opening) return; opening = true;
    try {
      const m = JSON.parse(d), ok = v => Number.isInteger(v) && v >= 160 && v <= 3840 && v % 4 === 0;
      if (!ok(m.width) || !ok(m.height) || !(m.fps >= 10 && m.fps <= 60)) throw new Error('Ukuran kamera virtual tidak valid');
      const st = vcamStatus(); if (!st.ok) throw new Error(st.reason === 'driver' ? 'Driver kamera virtual belum terpasang' : 'Kamera virtual langsung hanya ada di Windows');
      const c = await VirtualCamera.open(m.width, m.height, m.fps);
      if (ws.readyState !== 1) return c.close(); cam = c; say('live');
    } catch (e) { say('error', e.message); ws.close(); }
  });
  ws.on('close', () => { cam?.close(); cam = null; say('off'); if (vcam === ws) vcam = null; });
}

function onSource(ws, cfg) {
  ingests.get(cfg.id)?.close();
  const ing = new Ingest(cfg, ws, s => toStudio({ t: 'ingest-status', status: s }));
  ingests.set(cfg.id, ing);
  ws.on('close', () => { ing.close(); if (ingests.get(cfg.id) === ing) ingests.delete(cfg.id); });
}

function onStudio(ws) {
  if (studio) { send(studio, { t: 'replaced' }); studio.close(); }
  studio = ws;
  send(ws, { t: 'hello', ffmpeg: !!FFMPEG, ndi: { ok: ndi.ok, version: ndi.version, reason: ndi.reason }, vcam: vcamStatus(), apiToken: settings.apiToken, api: `http://localhost:${PORT}/api` });
  destList();
  for (const p of peers.values()) send(p.ws, { t: 'studio', on: true });
  ws.on('close', () => {
    if (studio !== ws) return;
    studio = null; dests.forEach(d => d.stop());
    for (const p of peers.values()) send(p.ws, { t: 'studio', on: false });
  });
  onJson(ws, async m => {
    switch (m.t) {
      case 'state': state = m.state; listen(); break;
      case 'signal': send(peers.get(m.peer)?.ws, { t: 'signal', data: m.data }); break;
      case 'vcam-check': toStudio({ t: 'vcam-info', info: vcamStatus() }); break;
      case 'ndi-list': toStudio({ t: 'ndi-sources', sources: (await ndi.sources()).map(s => s.name) }); break;
      case 'ingest': {
        const c = { id: String(m.id), kind: m.kind === 'ndi' ? 'ndi' : 'url', url: String(m.url || ''), listen: !!m.listen, fps: 30 };
        if (c.kind === 'url' && !validInput(c.url)) return toStudio({ t: 'ingest-status', status: { id: c.id, state: 'error', error: 'Alamat tidak valid. Pakai rtsp://, rtmp://, srt://, atau http(s)://' } });
        expected.set(c.id, c); toStudio({ t: 'ingest-ready', id: c.id }); break;
      }
      case 'ingest-drop': expected.delete(m.id); ingests.get(m.id)?.close(); break;
      case 'qr': {
        if (!LAN_PAGES['/' + m.page]) return;
        const url = lanUrl(m.page);
        toStudio({ t: 'qr', page: m.page, url, svg: await QRCode.toString(url, { type: 'svg', margin: 1 }) }); break;
      }
      case 'dest-save': {
        const i = m.dest, old = settings.destinations.find(d => d.id === i.id);
        const d = { id: old?.id || randomUUID(), name: String(i.name || 'Tujuan').slice(0, 60), platform: String(i.platform || 'custom').slice(0, 20),
          type: ['rtmp', 'srt', 'ndi'].includes(i.type) ? i.type : 'rtmp', url: String(i.url || '').trim(), key: i.key ? String(i.key).trim() : old?.key || '', canvas: i.canvas === 'vertical' ? 'vertical' : 'main' };
        if (d.type !== 'ndi' && !validOutput(d.type, d.url)) throw new Error(d.type === 'srt' ? 'Alamat harus diawali srt://' : 'Alamat harus diawali rtmp:// atau rtmps://');
        if (/[\s|]/.test(d.key)) throw new Error('Stream key tidak boleh berisi spasi');
        dests.get(d.id)?.stop();
        if (old) settings.destinations[settings.destinations.indexOf(old)] = d; else settings.destinations.push(d);
        makeDest(d); await save(); destList(); break;
      }
      case 'dest-delete': dests.get(m.id)?.stop(); dests.delete(m.id); settings.destinations = settings.destinations.filter(d => d.id !== m.id); await save(); destList(); break;
      case 'dest-start': dests.get(m.id)?.start(); break;
      case 'dest-stop': dests.get(m.id)?.stop(); break;
      case 'lan-reset': settings.lanToken = randomBytes(9).toString('base64url'); await save(); for (const p of peers.values()) p.ws.close(); toStudio({ t: 'lan-reset' }); break;
    }
  });
}

// Jaga koneksi HP tetap terdeteksi hidup/mati
setInterval(() => { for (const p of peers.values()) { if (p.ws.dead) { p.ws.terminate(); continue; } p.ws.dead = true; p.ws.once('pong', () => { p.ws.dead = false; }); p.ws.ping(); } }, 10000).unref();

const fail = e => { console.error(e.code === 'EADDRINUSE' ? `Port ${e.port} sedang dipakai. Jalankan dengan PORT=9000 npm start` : e.message); process.exit(1); };
local.on('error', fail); lan.on('error', fail);
local.listen(PORT, '127.0.0.1', () => {
  console.log(`\n  MixCast siap:  http://localhost:${PORT}\n`);
  console.log(`  ffmpeg : ${FFMPEG ? 'ada' : 'TIDAK ADA (streaming dan input jaringan nonaktif)'}`);
  console.log(`  NDI    : ${ndi.ok ? ndi.version : 'tidak aktif (' + ndi.reason + ')'}`);
});
lan.listen(LAN_PORT, '0.0.0.0', () => console.log(`  HP/TV  : ${lanUrl('').split('/?')[0]}  (buka lewat QR di studio)\n`));
const bye = () => { vcam?.close(); dests.forEach(d => d.stop()); ingests.forEach(i => i.close()); setTimeout(() => { ndi.shutdown(); process.exit(0); }, 400); };
process.on('SIGINT', bye); process.on('SIGTERM', bye);
