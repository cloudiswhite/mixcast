import { spawn, spawnSync } from 'node:child_process';

async function locate() {
  const works = p => p && spawnSync(p, ['-version'], { stdio: 'ignore', timeout: 8000 }).status === 0;
  if (works(process.env.MIXCAST_FFMPEG)) return process.env.MIXCAST_FFMPEG;
  if (works('ffmpeg')) return 'ffmpeg';
  try { const p = (await import('ffmpeg-static')).default; if (works(p)) return p; } catch {}
  return null;
}
export const FFMPEG = await locate();

export function run(args, stdio = ['pipe', 'pipe', 'pipe']) {
  const p = spawn(FFMPEG, ['-hide_banner', '-loglevel', 'error', ...args], { stdio, windowsHide: true });
  p.tail = '';
  p.stderr?.on('data', d => { p.tail = (p.tail + d).slice(-1500); });
  p.stdin?.on('error', () => {}); // EPIPE saat ffmpeg berhenti
  p.on('error', e => { p.tail += e.message; });
  return p;
}

export function stop(p) {
  if (!p || p.exitCode !== null) return;
  p.stdin?.end();
  setTimeout(() => { if (p.exitCode === null) p.kill('SIGKILL'); }, 2500).unref();
}

// Encoder perangkat keras dicoba sungguhan, karena terdaftar di ffmpeg
// belum tentu GPU-nya ada.
const CANDIDATES = [
  ['h264_nvenc', ['-preset', 'p4', '-tune', 'll']],
  ['h264_videotoolbox', ['-realtime', '1']],
  ['h264_qsv', ['-preset', 'veryfast']],
  ['h264_amf', ['-quality', 'speed']],
];
let encoder;
export function pickEncoder() {
  if (encoder) return encoder;
  for (const [name, opts] of CANDIDATES) {
    const r = spawnSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=s=640x360:d=0.2',
      '-pix_fmt', 'yuv420p', '-c:v', name, ...opts, '-f', 'null', '-'], { timeout: 6000, stdio: 'ignore' });
    if (r.status === 0) return (encoder = { name, opts });
  }
  return (encoder = { name: 'libx264', opts: ['-preset', 'veryfast', '-tune', 'zerolatency'] });
}
