import { Emitter } from './util.js';
export class AudioMixer extends Emitter {
  constructor() {
    super();
    const c = this.ctx = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' });
    this.master = c.createGain();
    this.limiter = new DynamicsCompressorNode(c, { threshold: -3, knee: 0, ratio: 20, attack: .002, release: .12 });
    this.meter = c.createAnalyser(); this.meter.fftSize = 1024;
    this.dest = c.createMediaStreamDestination();
    this.monitor = new GainNode(c, { gain: 0 });
    this.master.connect(this.limiter).connect(this.meter).connect(this.dest);
    this.limiter.connect(this.monitor).connect(c.destination);
    // Nada senyap menjaga jalur audio tetap mengalir, supaya encoder tidak menunggu audio.
    const s = c.createConstantSource(); s.offset.value = 0; s.connect(this.master); s.start();
    this.vmic = null; this.ch = new Map(); this.buf = new Float32Array(1024);
    addEventListener('pointerdown', () => c.resume(), { capture: true }); addEventListener('keydown', () => c.resume(), { capture: true });
  }
  add(id, node, saved = {}) {
    this.remove(id);
    const c = this.ctx, ch = { node, vol: 1, mode: 'on', delay: 0, solo: false, ...saved };
    ch.d = c.createDelay(2); ch.gain = c.createGain(); ch.bus = new GainNode(c, { gain: 0 }); ch.an = c.createAnalyser(); ch.an.fftSize = 1024;
    node?.connect(ch.d); ch.d.connect(ch.gain); ch.gain.connect(ch.an); ch.gain.connect(ch.bus).connect(this.master);
    this.ch.set(id, ch); this.apply(); this.emit('change');
  }
  input(id, node) { const ch = this.ch.get(id); if (!ch) return this.add(id, node); try { ch.node?.disconnect(ch.d); } catch {} ch.node = node; node.connect(ch.d); }
  remove(id) { const ch = this.ch.get(id); if (!ch) return; try { ch.node?.disconnect(); } catch {} ch.bus.disconnect(); this.ch.delete(id); this.emit('change'); }
  set(id, p) { Object.assign(this.ch.get(id) || {}, p); this.apply(); }
  follow(ids) { this.live = ids; this.apply(); }
  apply() {
    const t = this.ctx.currentTime, solo = [...this.ch.values()].some(c => c.solo);
    for (const [id, c] of this.ch) {
      c.open = solo ? c.solo : c.mode === 'on' || (c.mode === 'afv' && !!this.live?.has(id));
      c.gain.gain.setTargetAtTime(c.vol, t, .015); c.bus.gain.setTargetAtTime(c.open ? 1 : 0, t, .06); c.d.delayTime.setTargetAtTime(c.delay / 1000, t, .02);
    }
  }
  // Mikrofon virtual: program diputar ke kabel audio virtual, lalu aplikasi meeting memakainya sebagai mikrofon.
  async virtualMic(deviceId, delay = 0) {
    this.stopMic(); if (!deviceId) return;
    const c = this.ctx, d = new DelayNode(c, { maxDelayTime: 1, delayTime: delay / 1000 }), out = c.createMediaStreamDestination(), el = new Audio();
    this.limiter.connect(d).connect(out); el.srcObject = out.stream; this.vmic = { d, out, el, deviceId };
    try { await el.setSinkId(deviceId); await el.play(); } catch (e) { this.stopMic(); throw e; }
  }
  stopMic() { const m = this.vmic; if (!m) return; this.vmic = null; m.el.pause(); m.el.srcObject = null; this.limiter.disconnect(m.d); m.d.disconnect(); }
  micDelay(ms) { this.vmic?.d.delayTime.setTargetAtTime(ms / 1000, this.ctx.currentTime, .02); }
  level(an) { an.getFloatTimeDomainData(this.buf); let m = 0; for (const v of this.buf) m = Math.max(m, Math.abs(v)); return m ? Math.max(-60, 20 * Math.log10(m)) : -60; }
}
// Pemutar PCM dari bridge dengan penyangga pendek
export function pcmPlayer(ctx) {
  const out = ctx.createGain(); let next = 0;
  return { node: out, push(buf) {
    const f = new Float32Array(buf), n = f.length / 2, t = ctx.currentTime;
    if (ctx.state !== 'running' || !n) return;
    if (next < t + .01) next = t + .12; else if (next > t + .6) return;
    const b = ctx.createBuffer(2, n, 48000), l = b.getChannelData(0), r = b.getChannelData(1);
    for (let i = 0; i < n; i++) { l[i] = f[i * 2]; r[i] = f[i * 2 + 1]; }
    const s = ctx.createBufferSource(); s.buffer = b; s.connect(out); s.start(next); next += b.duration;
  } };
}
