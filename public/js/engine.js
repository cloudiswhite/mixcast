import { Emitter, clamp, ease } from './util.js';
import { drawOverlay } from './overlays.js';
export const TRANSITIONS = { mix: 'Mix', dip: 'Dip hitam', wipe: 'Wipe', slide: 'Geser', zoom: 'Zoom', iris: 'Iris' };
const canvas = (w, h) => Object.assign(document.createElement('canvas'), { width: w, height: h });

// Track video yang diisi manual: tetap jalan saat tab studio tidak terlihat.
class CanvasTrack {
  constructor(cv) {
    this.cv = cv;
    if ('MediaStreamTrackGenerator' in window) { this.track = new MediaStreamTrackGenerator({ kind: 'video' }); this.w = this.track.writable.getWriter(); }
    else { const s = cv.captureStream(0); this.track = s.getVideoTracks()[0]; }
  }
  push(us) {
    if (!this.w) return this.track.requestFrame?.();
    if (this.w.desiredSize <= 0) return;
    const f = new VideoFrame(this.cv, { timestamp: us, alpha: 'discard' }); this.w.write(f).catch(() => f.close());
  }
}

export class Engine extends Emitter {
  constructor(sources, audio) {
    super(); Object.assign(this, { sources, audio });
    this.set = { height: 720, fps: 30, vertical: false };
    this.pgm = null; this.pvw = null; this.trans = null; this.type = 'mix'; this.dur = 700; this.ftb = 0; this.ftbOn = false; this.overlays = [];
    this.out = canvas(1280, 720); this.vout = canvas(720, 1280); this.pv = canvas(640, 360); this.tmp = canvas(1280, 720); this.vtmp = canvas(720, 1280);
    this.outCtx = this.out.getContext('2d', { alpha: false }); this.vctx = this.vout.getContext('2d', { alpha: false }); this.pctx = this.pv.getContext('2d', { alpha: false });
    this.tiles = new Map(); this.users = { main: 0, vertical: 0 }; this.stats = { fps: 0, ms: 0, late: 0 };
    this.n = 0; this.last = 0; this.count = 0; this.cost = 0; this.mark = performance.now();
    sources.on('removed', id => { if (this.pvw === id) this.pvw = null; if (this.pgm === id) this.pgm = null; if (this.trans && [this.trans.from, this.trans.to].includes(id)) this.trans = null; this.changed(); });
    // Timer di Worker tidak diperlambat browser ketika tab di belakang.
    this.clock = new Worker(URL.createObjectURL(new Blob(['let i;onmessage=e=>{clearInterval(i);let n=performance.now();const d=1000/e.data;i=setInterval(()=>{const t=performance.now();if(t>=n){n+=d;if(t-n>200)n=t+d;postMessage(0)}},Math.max(2,d/5))}'], { type: 'text/javascript' })));
    this.clock.onmessage = () => this.frame(); this.clock.postMessage(this.set.fps);
  }
  configure(p) {
    Object.assign(this.set, p); const { height: H, fps } = this.set, W = Math.round(H * 16 / 9); this.sources.maxKey = W;
    for (const c of [this.out, this.tmp]) if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
    for (const c of [this.vout, this.vtmp]) if (c.width !== H || c.height !== W) { c.width = H; c.height = W; }
    this.clock.postMessage(fps); this.emit('config');
  }
  stream(which) {
    const k = which === 'vertical' ? 'vt' : 'mt'; this[k] ||= new CanvasTrack(which === 'vertical' ? this.vout : this.out);
    return new MediaStream([this[k].track, ...this.audio.dest.stream.getAudioTracks()]);
  }
  use(which, d) { this.users[which] = Math.max(0, this.users[which] + d); }

  changed() { this.audio.follow(this.live()); this.emit('bus'); }
  live(bus = 'pgm') {
    const ids = new Set(), walk = (id, d) => { if (!id || ids.has(id)) return; ids.add(id); const s = this.sources.get(id); if (s?.slots && d < 2) s.slots.forEach(x => walk(x, d + 1)); };
    if (bus === 'pvw') walk(this.pvw, 0); else { walk(this.pgm, 0); if (this.trans) walk(this.trans.to, 0); } return ids;
  }
  #cue(id) { const s = this.sources.get(id); if (s?.kind === 'media') { if (s.restart) s.el.currentTime = 0; s.el.play().catch(() => {}); } }
  preview(id) { if (!this.sources.get(id) || this.sources.get(id).kind === 'mic') return; this.pvw = id; const s = this.sources.get(id); if (s.kind === 'media' && !this.live().has(id)) { s.el.pause(); if (s.restart) s.el.currentTime = 0; } this.changed(); }
  program(id) { if (!this.sources.get(id) || this.sources.get(id).kind === 'mic' || id === this.pgm) return; this.trans = null; this.pvw = this.pgm || this.pvw; this.#cue(id); this.pgm = id; this.changed(); }
  cut() { if (this.trans) return this.#finish(); if (!this.pvw || this.pvw === this.pgm) return; const p = this.pgm; this.#cue(this.pvw); this.pgm = this.pvw; this.pvw = p; this.changed(); }
  auto() { if (this.trans) { if (this.trans.manual) { this.trans.manual = false; this.trans.start = performance.now() - this.trans.p * this.dur; } return; } if (!this.#begin()) return; this.trans.start = performance.now(); this.changed(); }
  #begin() { if (!this.pvw || this.pvw === this.pgm) return false; this.#cue(this.pvw); this.trans = { from: this.pgm, to: this.pvw, type: this.type, p: 0 }; return true; }
  bar(p) {
    if (!this.trans) { if (p <= 0 || !this.#begin()) return; this.changed(); }
    this.trans.manual = true; this.trans.p = p; if (p >= 1) this.#finish(); else if (p <= 0) { this.trans = null; this.changed(); }
  }
  #finish() { const { from, to } = this.trans; this.trans = null; this.pgm = to; this.pvw = from; this.changed(); }
  toggleFtb(on = !this.ftbOn) { this.ftbOn = on; this.emit('bus'); }

  #base(c, W, H, id, now) { c.fillStyle = '#000'; c.fillRect(0, 0, W, H); this.sources.draw(c, this.sources.get(id), 0, 0, W, H, now); }
  #compose(c, tmp, W, H, now) {
    const t = this.trans; if (!t) return this.#base(c, W, H, this.pgm, now);
    const p = ease(clamp(t.p, 0, 1));
    if (t.type === 'dip') { this.#base(c, W, H, p < .5 ? t.from : t.to, now); c.globalAlpha = 1 - Math.abs(p * 2 - 1); c.fillStyle = '#000'; c.fillRect(0, 0, W, H); c.globalAlpha = 1; return; }
    this.#base(c, W, H, t.from, now); this.#base(tmp.getContext('2d', { alpha: false }), W, H, t.to, now);
    c.save();
    if (t.type === 'mix') c.globalAlpha = p;
    if (t.type === 'wipe') { c.beginPath(); c.rect(0, 0, W * p, H); c.clip(); }
    if (t.type === 'slide') c.translate(W * (1 - p), 0);
    if (t.type === 'zoom') { c.globalAlpha = p; const s = 1.35 - .35 * p; c.translate(W / 2, H / 2); c.scale(s, s); c.translate(-W / 2, -H / 2); }
    if (t.type === 'iris') { c.beginPath(); c.arc(W / 2, H / 2, Math.hypot(W, H) / 2 * p, 0, 7); c.clip(); }
    c.drawImage(tmp, 0, 0); c.restore();
  }
  #finishFrame(c, W, H, now) {
    for (const o of this.overlays) if (o.p > 0) drawOverlay(c, W, H, o, now, o.p);
    if (this.ftb > 0) { c.globalAlpha = this.ftb; c.fillStyle = '#000'; c.fillRect(0, 0, W, H); c.globalAlpha = 1; }
  }
  frame() {
    const now = performance.now(), dt = Math.min(100, now - this.last), step = 1000 / this.set.fps;
    if (now - this.last < step * .4) { this.stats.late++; return; } // pesan menumpuk: lewati
    this.last = now; this.n++;
    if (this.trans && !this.trans.manual) { this.trans.p = (now - this.trans.start) / this.dur; if (this.trans.p >= 1) this.#finish(); }
    this.ftb = clamp(this.ftb + (this.ftbOn ? dt : -dt) / 800, 0, 1);
    for (const o of this.overlays) o.p = clamp((o.p || 0) + (o.on ? dt : -dt) / 450, 0, 1);
    const { out, vout } = this;
    this.#compose(this.outCtx, this.tmp, out.width, out.height, now); this.#finishFrame(this.outCtx, out.width, out.height, now);
    if (this.mt && this.users.main) this.mt.push(now * 1000);
    this.tap?.(this.out);
    if (this.set.vertical || this.users.vertical) {
      this.#compose(this.vctx, this.vtmp, vout.width, vout.height, now); this.#finishFrame(this.vctx, vout.width, vout.height, now);
      if (this.vt && this.users.vertical) this.vt.push(now * 1000);
    }
    if (!document.hidden) { // monitor operator tidak perlu fps penuh
      const slow = Math.max(2, Math.round(this.set.fps / 10));
      if (this.n % 2 === 0) this.#base(this.pctx, 640, 360, this.pvw, now);
      let i = 0; for (const [id, cv] of this.tiles) if ((this.n + i++) % slow === 0) { const c = cv.ctx ||= cv.getContext('2d', { alpha: false }); this.#base(c, cv.width, cv.height, id, now); }
    }
    this.cost += performance.now() - now; this.count++;
    if (now - this.mark > 1000) { this.stats = { fps: this.count * 1000 / (now - this.mark), ms: this.cost / this.count, late: this.stats.late }; this.count = this.cost = 0; this.mark = now; this.emit('stats', this.stats); }
  }
}
