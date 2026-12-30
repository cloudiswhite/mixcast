// Pemecah FLV: memisahkan stream jadi tag supaya satu hasil encode bisa dibagi
// ke banyak tujuan, dan tujuan yang masuk belakangan tetap mulai dari keyframe.
export const FLV_HEADER = Buffer.from([0x46, 0x4c, 0x56, 1, 5, 0, 0, 0, 9, 0, 0, 0, 0]);

export class FlvSplitter {
  constructor(onTag) {
    this.onTag = onTag;
    this.buf = Buffer.alloc(0);
    this.started = false;
  }
  push(chunk) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    let o = 0;
    if (!this.started) {
      if (this.buf.length < 13) return;
      o = this.buf.readUInt32BE(5) + 4;
      if (this.buf.length < o) return;
      this.started = true;
    }
    while (this.buf.length - o >= 11) {
      const size = this.buf.readUIntBE(o + 1, 3);
      const total = 11 + size + 4;
      if (this.buf.length - o < total) break;
      this.onTag(describeTag(this.buf.subarray(o, o + total)));
      o += total;
    }
    this.buf = this.buf.subarray(o);
  }
}

export function describeTag(data) {
  const type = data[0] & 0x1f;
  const size = data.readUIntBE(1, 3);
  const b0 = size > 0 ? data[11] : 0;
  const b1 = size > 1 ? data[12] : 0;
  const video = type === 9, audio = type === 8;
  return {
    data, type, video, audio,
    script: type === 18,
    // AVC/AAC sequence header: wajib dikirim lebih dulu ke tiap tujuan
    config: (video && (b0 & 15) === 7 && b1 === 0) || (audio && b0 >> 4 === 10 && b1 === 0),
    key: video && b0 >> 4 === 1 && b1 === 1,
    ts: data.readUIntBE(4, 3) | (data[7] << 24),
  };
}

export function withTimestamp(tag, ts) {
  const out = Buffer.from(tag.data);
  ts = Math.max(0, ts) >>> 0;
  out.writeUIntBE(ts & 0xffffff, 4, 3);
  out[7] = ts >>> 24;
  return out;
}

// Menyimpan header terakhir dan membagi tag ke para pelanggan.
export class FlvHub {
  constructor() { this.subs = new Set(); this.reset(); }
  reset() { this.meta = this.vcfg = this.acfg = null; for (const s of this.subs) s.base = null; }
  tag(t) {
    if (t.script) this.meta = t;
    else if (t.config && t.video) this.vcfg = t;
    else if (t.config && t.audio) this.acfg = t;
    for (const s of this.subs) this.#send(s, t);
  }
  // write(buffer) -> false berarti antrean penuh: lewati sampai keyframe berikut
  subscribe(write) {
    const s = { write, base: null };
    this.subs.add(s);
    return () => this.subs.delete(s);
  }
  #send(s, t) {
    if (s.base === null) {
      if (!t.key || !this.vcfg) return;
      s.base = t.ts;
      if (!s.sentHeader) { s.write(FLV_HEADER); s.sentHeader = true; if (this.meta) s.write(withTimestamp(this.meta, 0)); }
      s.write(withTimestamp(this.vcfg, s.offset || 0));
      if (this.acfg) s.write(withTimestamp(this.acfg, s.offset || 0));
      s.start = s.offset || 0;
    }
    if (t.script || (t.config && t.ts <= s.base)) return;
    const ts = t.ts - s.base + s.start;
    if (ts < s.start) return; // audio lebih tua dari keyframe pertama
    s.offset = ts + 1;
    if (s.write(withTimestamp(t, ts)) === false) s.base = null;
  }
}
