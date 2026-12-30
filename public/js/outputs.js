import { Emitter, toast } from './util.js';
import { Nv12Reader } from './nv12.js';
const pick = list => list.find(t => MediaRecorder.isTypeSupported(t));
const H264 = ['video/x-matroska;codecs=avc1.640028,opus', 'video/webm;codecs=h264,opus', 'video/x-matroska;codecs=avc1,opus'];
const VPX = ['video/webm;codecs=vp8,opus', 'video/webm;codecs=vp9,opus', 'video/webm'];

export class Outputs extends Emitter {
  constructor(engine, bridge, sources) {
    super(); Object.assign(this, { engine, bridge, sources }); this.feeds = {}; this.peers = new Map(); this.dests = []; this.status = new Map();
    this.opts = { kbps: 4500, reencode: false };
    bridge.on('dests', m => { this.dests = m.dests; m.status.forEach(s => this.status.set(s.id, s)); this.emit('change'); });
    bridge.on('dest-status', m => { this.status.set(m.status.id, m.status); this.#reap(); this.emit('change'); });
    bridge.on('feed-fail', m => { toast('Encoder berhenti: ' + m.error.split('\n').pop(), true); this.#closeFeed(m.canvas); this.dests.filter(d => d.canvas === m.canvas).forEach(d => bridge.send({ t: 'dest-stop', id: d.id })); });
    bridge.on('online', on => { if (!on) { Object.keys(this.feeds).forEach(k => this.#closeFeed(k)); this.status.forEach(s => { s.state = 'off'; }); this.peers.forEach((p, id) => this.#dropPeer(id)); this.emit('change'); } });
    this.vcam = { state: 'off', error: '' };
    bridge.on('vcam', m => { if (m.state !== 'live') this.#dropCam(); this.vcam = { state: m.state, error: m.error }; if (m.error) toast(m.error, true); this.emit('change'); });
    bridge.on('signal', m => this.#signal(m)); bridge.on('peer-gone', m => this.#dropPeer(m.peer));
  }
  active(d) { return !['off', 'error', undefined].includes(this.status.get(d.id)?.state); }
  get liveCount() { return this.dests.filter(d => this.status.get(d.id)?.state === 'live').length; }

  // ---- Streaming ----
  start(d) {
    if (!this.feeds[d.canvas] && !this.#openFeed(d.canvas)) return;
    this.status.set(d.id, { id: d.id, state: 'connecting' }); this.bridge.send({ t: 'dest-start', id: d.id }); this.emit('change');
  }
  stop(d) { this.bridge.send({ t: 'dest-stop', id: d.id }); }
  #openFeed(canvas) {
    const h264 = pick(H264), type = h264 || pick(VPX); if (!type) { toast('Browser ini tidak bisa merekam video', true); return false; }
    const cv = canvas === 'vertical' ? this.engine.vout : this.engine.out, fps = this.engine.set.fps, { kbps, reencode } = this.opts;
    const f = this.feeds[canvas] = { ws: this.bridge.socket('/ws/feed?canvas=' + canvas) };
    f.ws.onopen = () => {
      if (this.feeds[canvas] !== f) return f.ws.close();
      f.ws.send(JSON.stringify({ codec: h264 ? 'h264' : 'vpx', reencode, fps, width: cv.width, height: cv.height, kbps }));
      this.engine.use(canvas, 1); f.used = true;
      const r = f.rec = new MediaRecorder(this.engine.stream(canvas), { mimeType: type, videoBitsPerSecond: kbps * (h264 && !reencode ? 1000 : 1800), audioBitsPerSecond: 160000, videoKeyFrameIntervalDuration: 2000 });
      let q = Promise.resolve();
      r.ondataavailable = e => { if (e.data.size) q = q.then(async () => { const b = await e.data.arrayBuffer(); if (f.ws.readyState === 1) f.ws.send(b); }); };
      r.onerror = e => { toast('Rekaman untuk siaran gagal: ' + (e.error?.message || ''), true); this.#closeFeed(canvas); };
      r.start(100);
    };
    f.ws.onclose = () => { if (this.feeds[canvas] === f) this.#closeFeed(canvas); };
    return true;
  }
  #closeFeed(canvas) { const f = this.feeds[canvas]; if (!f) return; delete this.feeds[canvas]; if (f.used) this.engine.use(canvas, -1); if (f.rec?.state !== 'inactive') f.rec?.stop(); setTimeout(() => f.ws.close(), 300); this.emit('change'); }
  #reap() { for (const c of Object.keys(this.feeds)) if (!this.dests.some(d => d.canvas === c && this.active(d))) this.#closeFeed(c); }

  // ---- Kamera virtual ----
  startCam() {
    if (this.camWs) return; const cv = this.engine.out, fps = this.engine.set.fps; let rd;
    try { rd = new Nv12Reader(cv.width, cv.height); } catch (e) { return toast(e.message, true); }
    const ws = this.camWs = this.bridge.socket('/ws/vcam'); this.vcam = { state: 'connecting', error: '' }; this.camRd = rd; this.emit('change');
    ws.onopen = () => { ws.send(JSON.stringify({ width: cv.width, height: cv.height, fps }));
      this.engine.tap = c => { const f = rd.frame(c); if (f && ws.readyState === 1 && ws.bufferedAmount < f.length * 2) ws.send(f); }; };
    ws.onclose = () => { if (this.camWs === ws) { this.#dropCam(); if (this.vcam.state !== 'error') this.vcam = { state: 'off', error: '' }; this.emit('change'); } };
  }
  stopCam() { this.#dropCam(); this.vcam = { state: 'off', error: '' }; this.emit('change'); }
  #dropCam() { this.engine.tap = null; const w = this.camWs; this.camWs = null; w?.close(); this.camRd?.close(); this.camRd = null; }

  // ---- Rekam ----
  async record(canvas = 'main') {
    if (this.rec) { this.rec.r.stop(); return; }
    const type = pick(['video/mp4;codecs=avc1.640028,mp4a.40.2', 'video/webm;codecs=h264,opus', 'video/webm;codecs=vp9,opus', 'video/webm']);
    const ext = type.includes('mp4') ? 'mp4' : 'webm', name = `MixCast ${new Date().toLocaleString('sv').replace(/:/g, '.')}.${ext}`;
    let file = null, parts = [];
    if (window.showSaveFilePicker) { try { file = await (await showSaveFilePicker({ suggestedName: name, types: [{ accept: { [type.split(';')[0]]: ['.' + ext] } }] })).createWritable(); } catch (e) { if (e.name === 'AbortError') return; } }
    const r = new MediaRecorder(this.engine.stream(canvas), { mimeType: type, videoBitsPerSecond: Math.max(8e6, this.opts.kbps * 1500), audioBitsPerSecond: 192000 });
    this.engine.use(canvas, 1); this.rec = { r, start: Date.now() }; let q = Promise.resolve();
    r.ondataavailable = e => { if (file) q = q.then(() => file.write(e.data)).catch(x => { toast('Gagal menulis rekaman: ' + x.message, true); if (r.state !== 'inactive') r.stop(); }); else parts.push(e.data); };
    r.onstop = async () => {
      this.engine.use(canvas, -1); this.rec = null; this.emit('change');
      if (file) { await q; await file.close().catch(() => {}); toast('Rekaman tersimpan'); }
      else { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(parts, { type })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); toast('Rekaman diunduh'); }
    };
    r.start(1000); this.emit('change');
  }

  // ---- Jendela program (layar kedua, Zoom/Meet/Teams) ----
  async window(asTab, canvas = 'main') {
    let feat = asTab ? '' : 'popup,width=1280,height=720';
    if (!asTab && window.screen.isExtended && window.getScreenDetails) { try { const d = await getScreenDetails(), s = d.screens.find(x => x !== d.currentScreen); if (s) feat = `popup,left=${s.availLeft},top=${s.availTop},width=${s.availWidth},height=${s.availHeight}`; } catch {} }
    const w = open('/program.html', '_blank', feat); if (!w) return toast('Popup diblokir. Izinkan popup untuk halaman ini.', true);
    this.engine.use(canvas, 1); const s = this.engine.stream(canvas);
    window.mixcastStream = () => s;
    const t = setInterval(() => { if (w.closed) { clearInterval(t); this.engine.use(canvas, -1); this.emit('change'); } }, 1000);
  }

  // ---- WebRTC: kamera HP masuk, layar LAN keluar ----
  get viewers() { return [...this.peers.values()].filter(p => p.role === 'view').length; }
  async #signal({ peer, role, name, device, data }) {
    try {
      let p = this.peers.get(peer);
      const tx = d => this.bridge.send({ t: 'signal', peer, data: d });
      if (data.want || data.sdp?.type === 'offer') {
        if (p) this.#dropPeer(peer);
        const pc = new RTCPeerConnection(); p = { pc, role, device, ice: [] }; this.peers.set(peer, p);
        pc.onicecandidate = e => e.candidate && tx({ ice: e.candidate });
        pc.onconnectionstatechange = () => { if (pc.connectionState === 'failed') { this.#dropPeer(peer); tx({ restart: true }); } this.emit('change'); };
        if (role === 'view') {
          const c = data.canvas === 'vertical' ? 'vertical' : 'main'; p.canvas = c; this.engine.use(c, 1); const s = this.engine.stream(c);
          for (const t of s.getTracks()) { const snd = pc.addTrack(t, s); if (t.kind === 'video') { const q = snd.getParameters(); if (q.encodings?.[0]) { q.encodings[0].maxBitrate = 8e6; q.degradationPreference = 'maintain-resolution'; snd.setParameters(q).catch(() => {}); } } }
          await pc.setLocalDescription(); tx({ sdp: pc.localDescription }); return;
        }
        pc.ontrack = e => { if (e.track.kind === 'video') e.receiver.jitterBufferTarget = 40; p.src = this.sources.phone(device || peer, name, e.streams[0]).id; };
        await pc.setRemoteDescription(data.sdp); await pc.setLocalDescription(); tx({ sdp: pc.localDescription });
      } else if (data.sdp && p) await p.pc.setRemoteDescription(data.sdp);
      else if (data.ice && p) { if (p.pc.remoteDescription) await p.pc.addIceCandidate(data.ice); else p.ice.push(data.ice); return; }
      if (p?.pc.remoteDescription) for (const i of p.ice.splice(0)) await p.pc.addIceCandidate(i);
    } catch (e) { console.warn('WebRTC', e); }
  }
  #dropPeer(id) {
    const p = this.peers.get(id); if (!p) return; this.peers.delete(id); p.pc.close(); if (p.canvas) this.engine.use(p.canvas, -1);
    const s = p.src && this.sources.get(p.src), replaced = [...this.peers.values()].some(x => x.device === p.device && x.src);
    if (s && !replaced) { s.status = 'error'; s.error = 'HP terputus'; this.sources.emit('change'); } this.emit('change');
  }
}
