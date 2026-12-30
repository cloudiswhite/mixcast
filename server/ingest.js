import { FFMPEG, run, stop } from './ffmpeg.js';
import { ndi } from './ndi.js';
import { JpegSplitter, Chunker, backoff, friendly } from './util.js';

const VIDEO = Buffer.from([1, 0, 0, 0]), AUDIO = Buffer.from([2, 0, 0, 0]);
const MAX_WS = 4 * 1024 * 1024;

// Input jaringan (RTSP/SRT/RTMP/HLS/NDI) dikirim ke browser sebagai JPEG + PCM.
export class Ingest {
  constructor(cfg, ws, onStatus) {
    this.cfg = cfg; this.ws = ws; this.onStatus = onStatus; this.alive = true; this.tries = 0; this.audio = true;
    this.status('connecting');
    if (!FFMPEG) this.status('error', 'ffmpeg tidak ditemukan');
    else cfg.kind === 'ndi' ? this.#ndi() : this.#url();
  }
  status(state, error = '') { if (this.state === state && !error) return; this.state = state; this.onStatus({ id: this.cfg.id, state, error }); }
  #video(jpg) { this.status('live'); this.tries = 0; if (this.ws.bufferedAmount < MAX_WS) this.ws.send(Buffer.concat([VIDEO, jpg])); }
  #pcm(b) { if (this.ws.bufferedAmount < MAX_WS) this.ws.send(Buffer.concat([AUDIO, b])); }
  #jpegArgs() { return ['-vf', "scale='min(1920,iw)':-2", '-pix_fmt', 'yuvj420p', '-q:v', '4', '-flush_packets', '1', '-f', 'mjpeg', 'pipe:1']; }

  #url() {
    const { url, listen } = this.cfg;
    // Tanpa 'nobuffer': opsi itu membuang paket awal, sehingga gambar baru muncul di keyframe berikutnya.
    const pre = ['-flags', 'low_delay', '-probesize', '1000000', '-analyzeduration', '1000000', '-protocol_whitelist', 'rtsp,rtsps,rtmp,rtmps,srt,http,https,tcp,udp,rtp,tls,crypto,hls'];
    if (/^rtsp/.test(url)) pre.push('-rtsp_transport', 'tcp');
    if (/^rtmp/.test(url) && listen) pre.push('-listen', '1');
    const args = [...pre, '-i', url, '-map', '0:v:0', '-r', String(this.cfg.fps || 30), ...this.#jpegArgs()];
    if (this.audio) args.push('-map', '0:a:0', '-ar', '48000', '-ac', '2', '-f', 'f32le', 'pipe:3');
    const p = this.proc = run(args, ['ignore', 'pipe', 'pipe', 'pipe']);
    const j = new JpegSplitter(f => this.#video(f)), a = new Chunker(960 * 8, b => this.#pcm(b));
    p.stdout.on('data', d => j.push(d));
    p.stdio[3].on('data', d => a.push(d));
    p.on('close', () => {
      if (!this.alive || this.proc !== p) return;
      if (this.audio && /matches no streams/.test(p.tail) && /0:a:0/.test(p.tail)) { this.audio = false; return this.#url(); }
      this.status('retry', friendly(p.tail, [this.cfg.url]));
      this.timer = setTimeout(() => this.#url(), backoff(Math.min(4, this.tries++)));
    });
  }

  async #ndi() {
    if (!ndi.ok) return this.status('error', 'NDI tidak tersedia: ' + ndi.reason);
    while (this.alive && !this.rx) {
      const src = (await ndi.sources()).find(s => s.name === this.cfg.url);
      if (src) this.rx = await ndi.receiver(src);
      else { this.status('retry', 'Menunggu sumber NDI muncul di jaringan'); await new Promise(r => setTimeout(r, 1500)); }
    }
    const rx = this.rx;
    let shape = '', p = null, misses = 0;
    const audioLoop = (async () => {
      while (this.alive) {
        try { const f = await rx.audio(ndi.INTERLEAVED, 500); if (f?.data) this.#pcm(this.#stereo48(f)); } catch { await new Promise(r => setTimeout(r, 20)); }
      }
    })();
    while (this.alive) {
      try {
        const f = await rx.video(1000);
        if (!f?.data || !this.alive) continue;
        misses = 0;
        const fmt = ndi.isUYVY(f) ? 'uyvy422' : 'bgra', key = [f.xres, f.yres, fmt].join();
        if (key !== shape) {
          shape = key; stop(p);
          const fps = Math.round(f.frameRateN / f.frameRateD) || 30;
          p = this.proc = run(['-f', 'rawvideo', '-pix_fmt', fmt, '-s', `${f.xres}x${f.yres}`, '-r', String(fps), '-i', 'pipe:0', ...this.#jpegArgs()]);
          const j = new JpegSplitter(x => this.#video(x));
          p.stdout.on('data', d => j.push(d));
        }
        const row = f.xres * (fmt === 'bgra' ? 4 : 2);
        if (p.stdin.writableLength > row * f.yres * 3) continue;
        if (f.lineStrideBytes === row) p.stdin.write(f.data.subarray(0, row * f.yres));
        else for (let y = 0; y < f.yres; y++) p.stdin.write(f.data.subarray(y * f.lineStrideBytes, y * f.lineStrideBytes + row));
      } catch { if (++misses === 4) this.status('retry', 'Tidak ada gambar dari sumber NDI'); await new Promise(r => setTimeout(r, 30)); }
    }
    stop(p); await audioLoop;
    try { rx.destroy(); } catch {}
  }
  #stereo48(f) {
    const ch = f.channels, inp = new Float32Array(f.data.buffer.slice(f.data.byteOffset, f.data.byteOffset + f.samples * ch * 4));
    const n = Math.round(f.samples * 48000 / f.sampleRate), out = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) {
      const s = Math.min(f.samples - 1, Math.floor(i * f.samples / n)) * ch;
      out[i * 2] = inp[s]; out[i * 2 + 1] = inp[s + (ch > 1 ? 1 : 0)];
    }
    return Buffer.from(out.buffer);
  }
  close() { this.alive = false; clearTimeout(this.timer); if (this.cfg.kind !== 'ndi') this.proc?.kill('SIGKILL'); }
}
