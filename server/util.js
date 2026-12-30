import { timingSafeEqual } from 'node:crypto';

const OUT = { rtmp: ['rtmp:', 'rtmps:'], srt: ['srt:'] };
const IN = ['rtsp:', 'rtsps:', 'rtmp:', 'rtmps:', 'srt:', 'http:', 'https:', 'udp:', 'rtp:'];

function parse(url) {
  // Tolak spasi/karakter kontrol dan pemisah milik ffmpeg
  if (typeof url !== 'string' || url.length > 2000 || /[\s\x00-\x1f|]/.test(url)) return null;
  try { return new URL(url); } catch { return null; }
}
export function validOutput(type, url) { const u = parse(url); return !!u && (OUT[type] || []).includes(u.protocol); }
export function validInput(url) { const u = parse(url); return !!u && IN.includes(u.protocol); }

export function rtmpTarget({ url, key }) {
  if (!key) return url;
  return url.replace(/\/+$/, '') + '/' + key.replace(/^\/+/, '');
}

// Stream key tidak boleh muncul di log atau pesan error.
export function redact(text, secrets) {
  let out = String(text);
  for (const s of secrets) if (s && s.length > 3) out = out.split(s).join('•••');
  return out;
}

export function safeEqual(a, b) {
  const x = Buffer.from(String(a || '')), y = Buffer.from(String(b || ''));
  return x.length === y.length && timingSafeEqual(x, y);
}

export const isLocalHost = host => /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host || '');

export const backoff = n => Math.min(30000, 1000 * 2 ** n);

// Memecah aliran MJPEG jadi gambar JPEG utuh (FFD8 … FFD9).
export class JpegSplitter {
  constructor(onFrame) { this.onFrame = onFrame; this.buf = Buffer.alloc(0); this.scan = 0; }
  push(chunk) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    for (;;) {
      const end = this.buf.indexOf(EOI, this.scan);
      if (end < 0) { this.scan = Math.max(0, this.buf.length - 1); return; }
      this.onFrame(this.buf.subarray(0, end + 2));
      this.buf = this.buf.subarray(end + 2);
      this.scan = 0;
    }
  }
}
const EOI = Buffer.from([0xff, 0xd9]);

// Mengiris aliran byte jadi blok berukuran tetap.
export class Chunker {
  constructor(size, onChunk) { this.size = size; this.onChunk = onChunk; this.parts = []; this.len = 0; }
  push(chunk) {
    this.parts.push(chunk); this.len += chunk.length;
    if (this.len < this.size) return;
    let all = Buffer.concat(this.parts), o = 0;
    while (all.length - o >= this.size) { this.onChunk(all.subarray(o, o + this.size)); o += this.size; }
    all = all.subarray(o);
    this.parts = all.length ? [all] : []; this.len = all.length;
  }
}

// Pesan ffmpeg diterjemahkan ke kalimat yang bisa ditindaklanjuti operator.
const REASONS = [
  [/refused/i, 'Server menolak koneksi. Periksa alamat dan port'],
  [/resolve|Name or service|No such host/i, 'Alamat server tidak ditemukan'],
  [/timed? ?out/i, 'Server tidak menjawab'],
  [/401|403|unauthorized|forbidden|publish.*(denied|rejected)|Not ?Authorized/i, 'Ditolak server. Periksa stream key atau kata sandi'],
  [/404|not found/i, 'Alamat stream tidak ditemukan'],
  [/broken pipe|reset by peer|input\/output|end of file|error number -/i, 'Koneksi terputus oleh server'],
];
export function friendly(tail, secrets) {
  const line = tail.trim().split('\n').pop() || '';
  return REASONS.find(([r]) => r.test(tail))?.[1] || redact(line.replace(/^(\[[^\]]*\]\s*)+/, ''), secrets) || 'Koneksi terputus';
}
