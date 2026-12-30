import { FFMPEG, run, stop, pickEncoder } from './ffmpeg.js';
import { FlvSplitter, FlvHub } from './flv.js';
import { ndi } from './ndi.js';
import { rtmpTarget, friendly, backoff, Chunker } from './util.js';

const MAX_QUEUE = 8 * 1024 * 1024;
const MAX_RETRY = 20;

// Satu Feed per kanvas (mendatar / tegak): menerima rekaman browser,
// menjadikannya FLV sekali saja, lalu membaginya ke semua tujuan.
export class Feed {
  constructor(canvas) { this.canvas = canvas; this.hub = new FlvHub(); this.proc = null; this.info = null; }

  open(info) {
    this.close();
    this.hub.reset();
    this.info = info;
    const copy = info.codec === 'h264' && !info.reencode;
    const kb = Math.min(50000, Math.max(300, info.kbps | 0)), fps = info.fps;
    let video = ['-c:v', 'copy'];
    if (!copy) {
      const enc = pickEncoder();
      this.encoder = enc.name;
      video = ['-vf', `fps=${fps},format=yuv420p`, '-c:v', enc.name, ...enc.opts, '-b:v', kb + 'k', '-maxrate', kb + 'k', '-bufsize', kb * 2 + 'k', '-g', String(fps * 2)];
      if (enc.name === 'libx264') video.push('-sc_threshold', '0');
    } else this.encoder = 'browser (H.264)';
    const p = this.proc = run(['-fflags', '+genpts+nobuffer', '-probesize', '1000000', '-analyzeduration', '1500000', '-i', 'pipe:0',
      '-map', '0:v:0', '-map', '0:a:0?', ...video,
      '-c:a', 'aac', '-b:a', '160k', '-ar', '48000', '-ac', '2', '-af', 'aresample=async=1000',
      '-flvflags', 'no_duration_filesize', '-flush_packets', '1', '-f', 'flv', 'pipe:1']);
    const split = new FlvSplitter(t => this.hub.tag(t));
    p.stdout.on('data', d => split.push(d));
    p.on('close', () => { if (this.proc === p) { this.proc = null; this.onFail?.(p.tail.trim()); } });
  }
  write(chunk) {
    if (!this.proc) return;
    // Membuang potongan WebM merusak stream, jadi hentikan dengan jelas bila encoder tak mengejar.
    if (this.proc.stdin.writableLength > 64 * 1024 * 1024) { const p = this.proc; this.proc = null; p.kill('SIGKILL'); this.onFail?.('Encoder tidak kuat mengejar. Turunkan resolusi atau fps.'); return; }
    this.proc.stdin.write(chunk);
  }
  close() { const p = this.proc; this.proc = null; this.info = null; stop(p); }
}

export class Destination {
  constructor(cfg, feed, onStatus) { this.cfg = cfg; this.feed = feed; this.onStatus = onStatus; this.wanted = false; this.tries = 0; this.set('off'); }
  set(state, error = '') { this.status = { id: this.cfg.id, state, error, kbps: this.status?.kbps || 0, since: state === 'live' ? (this.status?.since || Date.now()) : null }; this.onStatus(this.status); }

  start() {
    if (this.wanted) return;
    if (!FFMPEG) return this.set('error', 'ffmpeg tidak ditemukan');
    if (this.cfg.type === 'ndi' && !ndi.ok) return this.set('error', 'NDI tidak tersedia di komputer ini');
    this.wanted = true; this.tries = 0;
    this.#connect();
  }
  stop() { this.wanted = false; clearTimeout(this.timer); this.#drop(); this.status.kbps = 0; this.set('off'); }

  #drop() { this.unsub?.(); this.unsub = null; const p = this.proc; this.proc = null; stop(p); const s = this.ndiSender; this.ndiSender = null; if (s) setTimeout(() => s.destroy(), 300); }

  #pipe(p) {
    let bytes = 0, last = Date.now();
    this.unsub = this.feed.hub.subscribe(b => {
      if (p.stdin.writableLength > MAX_QUEUE) return false;
      bytes += b.length; p.stdin.write(b);
      const now = Date.now();
      if (now - last > 2000) { this.status.kbps = Math.round(bytes * 8 / (now - last)); bytes = 0; last = now; this.onStatus(this.status); }
      return true;
    });
  }

  #connect() {
    this.set(this.tries ? 'retry' : 'connecting', this.status.error);
    if (this.cfg.type === 'ndi') return this.#ndi();
    const target = this.cfg.type === 'rtmp' ? rtmpTarget(this.cfg) : this.cfg.url;
    const out = this.cfg.type === 'rtmp' ? ['-flvflags', 'no_duration_filesize', '-f', 'flv'] : ['-f', 'mpegts'];
    const p = this.proc = run(['-progress', 'pipe:1', '-stats_period', '1', '-f', 'flv', '-i', 'pipe:0', '-map', '0', '-c', 'copy', ...out, target]);
    p.stdout.on('data', d => {
      const m = /out_time_us=(\d+)/.exec(d);
      if (m && +m[1] > 0 && this.proc === p && this.status.state !== 'live') { this.tries = 0; this.set('live'); }
    });
    p.on('close', () => this.#ended(p));
    this.#pipe(p);
  }

  #ended(p) {
    if (this.proc !== p) return;
    this.#drop();
    if (!this.wanted) return;
    const err = friendly(p.tail, [this.cfg.key, this.cfg.url]);
    if (this.tries >= MAX_RETRY) { this.wanted = false; this.status.kbps = 0; return this.set('error', err); }
    this.set('retry', err);
    this.timer = setTimeout(() => this.#connect(), backoff(this.tries++));
  }

  async #ndi() {
    const info = this.feed.info;
    if (!info) { this.timer = setTimeout(() => this.wanted && this.#connect(), 500); return; }
    let sender;
    try { sender = await ndi.sender(this.cfg.name || 'MixCast'); }
    catch (e) { this.wanted = false; return this.set('error', 'NDI: ' + e.message); }
    if (!this.wanted) return void sender.destroy();
    this.ndiSender = sender;
    const { width: w, height: h, fps } = info;
    const p = this.proc = run(['-fflags', 'nobuffer', '-flags', 'low_delay', '-f', 'flv', '-i', 'pipe:0',
      '-map', '0:v:0', '-vf', `scale=${w}:${h},fps=${fps}`, '-pix_fmt', 'uyvy422', '-f', 'rawvideo', 'pipe:1',
      '-map', '0:a:0?', '-ar', '48000', '-ac', '2', '-f', 'f32le', 'pipe:3'], ['pipe', 'pipe', 'pipe', 'pipe']);
    let busy = false;
    const v = new Chunker(w * h * 2, async f => {
      if (this.status.state !== 'live' && this.proc === p) this.set('live');
      if (busy || this.ndiSender !== sender) return; // lebih baik lewat satu frame daripada menumpuk
      busy = true;
      try { await sender.video(ndi.videoFrame(Buffer.from(f), w, h, fps)); } catch {} busy = false;
    });
    const a = new Chunker(960 * 8, f => { if (this.ndiSender === sender) sender.audio(ndi.audioFrame(f)).catch(() => {}); });
    p.stdout.on('data', d => v.push(d));
    p.stdio[3].on('data', d => a.push(d));
    p.on('close', () => this.#ended(p));
    this.#pipe(p);
  }
}
