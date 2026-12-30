// NDI bersifat opsional: bila modul native tidak ada, fitur lain tetap jalan.
let g = null, reason = '';
try {
  g = (await import('grandi')).default;
  if (!g.isSupportedCPU()) throw new Error('CPU tidak didukung NDI');
  g.initialize();
} catch (e) { g = null; reason = e.message.split('\n')[0]; }

let finder = null;
export const ndi = {
  get ok() { return !!g; },
  get reason() { return reason; },
  get version() { return g ? g.version() : null; },
  async sources() {
    if (!g) return [];
    if (!finder) { finder = await g.find({ showLocalSources: true, extraIPs: process.env.MIXCAST_NDI_IPS || undefined }); await finder.wait(1500); }
    return finder.sources();
  },
  async sender(name) { return g.send({ name, clockVideo: false, clockAudio: false }); },
  async receiver(source) {
    return g.receive({ source, colorFormat: g.ColorFormat.UYVY_BGRA, bandwidth: g.Bandwidth.Highest, allowVideoFields: false, name: 'MixCast' });
  },
  videoFrame(data, w, h, fps) {
    return { xres: w, yres: h, frameRateN: fps * 1000, frameRateD: 1000, pictureAspectRatio: w / h,
      fourCC: g.FourCC.UYVY, frameFormatType: g.FrameType.Progressive, lineStrideBytes: w * 2, data };
  },
  audioFrame(interleaved) { // f32le stereo interleaved -> planar
    const n = interleaved.length / 8, out = Buffer.allocUnsafe(interleaved.length);
    for (let i = 0; i < n; i++) {
      interleaved.copy(out, i * 4, i * 8, i * 8 + 4);
      interleaved.copy(out, (n + i) * 4, i * 8 + 4, i * 8 + 8);
    }
    return { sampleRate: 48000, channels: 2, samples: n, channelStrideBytes: n * 4, fourCC: g.FourCC.FLTp, data: out };
  },
  get INTERLEAVED() { return { audioFormat: g.AudioFormat.Float32Interleaved }; },
  isUYVY(f) { return f.fourCC === g.FourCC.UYVY || f.fourCC === g.FourCC.UYVA; },
  shutdown() { try { finder?.destroy(); g?.destroy(); } catch {} },
};
