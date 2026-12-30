// Kamera virtual Windows: menulis gambar langsung ke memori bersama yang dibaca
// driver "OBS Virtual Camera". OBS cukup terpasang, tidak perlu dibuka.
// Susunan memori mengikuti shared-memory-queue.c milik OBS Studio.
import { spawnSync } from 'node:child_process';
const NAME = 'OBSVirtualCamVideo', CLSID = '{A3FCE0F5-3493-419F-958A-ABA1250EC20B}';
const HEADER = 80, FRAME_HEADER = 32, STARTING = 1, READY = 2, STOPPING = 3;
const align = n => (n + 31) & ~31;

export function layout(w, h, fps) {
  const frame = w * h * 3 / 2, offsets = []; let size = align(HEADER);
  for (let i = 0; i < 3; i++) { offsets.push(size); size = align(size + frame + FRAME_HEADER); }
  const head = Buffer.alloc(HEADER);
  head.writeUInt32LE(STARTING, 8); offsets.forEach((o, i) => head.writeUInt32LE(o, 12 + i * 4));
  head.writeUInt32LE(w, 28); head.writeUInt32LE(h, 32); head.writeBigUInt64LE(BigInt(Math.round(1e7 / fps)), 40);
  return { frame, offsets, size, head };
}

let k32;
async function kernel() {
  if (k32) return k32;
  const koffi = (await import('koffi')).default, l = koffi.load('kernel32.dll');
  return (k32 = {
    open: l.func('uintptr_t __stdcall OpenFileMappingW(uint32_t access, int inherit, str16 name)'),
    create: l.func('uintptr_t __stdcall CreateFileMappingW(intptr_t file, void *attr, uint32_t protect, uint32_t hi, uint32_t lo, str16 name)'),
    map: l.func('uintptr_t __stdcall MapViewOfFile(uintptr_t handle, uint32_t access, uint32_t hi, uint32_t lo, size_t size)'),
    unmap: l.func('int __stdcall UnmapViewOfFile(uintptr_t addr)'),
    close: l.func('int __stdcall CloseHandle(uintptr_t handle)'),
    copy: l.func('void __stdcall RtlMoveMemory(uintptr_t dst, const uint8_t *src, size_t size)'),
  });
}

export function vcamStatus() {
  if (process.platform !== 'win32') return { ok: false, reason: 'platform' };
  for (const root of ['HKLM\\SOFTWARE\\Classes', 'HKCU\\SOFTWARE\\Classes'])
    if (spawnSync('reg', ['query', `${root}\\CLSID\\${CLSID}`], { stdio: 'ignore', windowsHide: true, timeout: 4000 }).status === 0) return { ok: true };
  return { ok: false, reason: 'driver' };
}

export class VirtualCamera {
  static async open(w, h, fps) {
    const k = await kernel(), v = new VirtualCamera(), other = k.open(4, 0, NAME);
    if (Number(other)) { k.close(other); throw new Error('Kamera virtual sedang dipakai OBS atau aplikasi lain. Matikan dulu di sana'); }
    const l = layout(w, h, fps), handle = k.create(-1, null, 4, 0, l.size, NAME);
    if (!Number(handle)) throw new Error('Windows menolak membuat kamera virtual');
    const base = k.map(handle, 0xf001f, 0, 0, 0);
    if (!Number(base)) { k.close(handle); throw new Error('Memori kamera virtual tidak bisa dibuka'); }
    Object.assign(v, l, { k, handle, base: BigInt(base), n: 0 });
    v.#put(0, l.head); return v;
  }
  #put(off, buf) { this.k.copy(this.base + BigInt(off), buf, buf.length); }
  #u32(off, val) { const b = Buffer.alloc(4); b.writeUInt32LE(val >>> 0); this.#put(off, b); }
  write(nv12) {
    if (!this.base || nv12.length !== this.frame) return false;
    const n = ++this.n, off = this.offsets[n % 3], ts = Buffer.alloc(8);
    this.#u32(0, n); ts.writeBigUInt64LE(process.hrtime.bigint()); this.#put(off, ts); this.#put(off + FRAME_HEADER, nv12);
    this.#u32(4, n); this.#u32(8, READY); return true; // indeks baca diubah terakhir supaya gambar tidak robek
  }
  close() { if (!this.base) return; this.#u32(8, STOPPING); this.k.unmap(this.base); this.k.close(this.handle); this.base = null; }
}
