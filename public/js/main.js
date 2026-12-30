import { $, h, toast, uid, hms, clamp, pad } from './util.js';
import { AudioMixer } from './audio.js';
import { Bridge } from './bridge.js';
import { Sources, FX, LAYOUTS, KIND } from './sources.js';
import { Engine, TRANSITIONS } from './engine.js';
import { Outputs } from './outputs.js';
import { TYPES } from './overlays.js';

const bridge = new Bridge(), audio = new AudioMixer(), sources = new Sources(audio, bridge), engine = new Engine(sources, audio), out = new Outputs(engine, bridge, sources);
let saved = {}; try { saved = JSON.parse(localStorage.getItem('mixcast.v1') || localStorage.getItem('castdeck.v1')) || {}; } catch {}
const vm = { deviceId: '', delay: 0, list: null, ...saved.vmic, list: null };
const ui = { tab: 'live', sel: null, ov: null, app: saved.app || { name: 'MixMotion', url: '' }, qr: null, ready: false };
Object.assign(out.opts, saved.opts); engine.configure(saved.set || {}); engine.type = saved.type || 'mix'; engine.dur = saved.dur || 700;
engine.overlays = (saved.overlays || []).filter(o => TYPES[o.type]).map(o => ({ ...o, on: false, p: 0 }));
window.mixcast = { bridge, audio, sources, engine, out };

let saveT; function save() {
  if (!ui.ready) return; clearTimeout(saveT);
  saveT = setTimeout(() => { try { localStorage.setItem('mixcast.v1', JSON.stringify({ set: engine.set, type: engine.type, dur: engine.dur, opts: out.opts, app: ui.app, vmic: { deviceId: vm.deviceId, delay: vm.delay }, overlays: engine.overlays.map(({ p, on, ...o }) => o), sources: sources.save(), pgm: engine.pgm, pvw: engine.pvw })); } catch { toast('Penyimpanan browser penuh. Kecilkan jumlah gambar overlay.', true); } }, 400);
}
let pubT; function publish() {
  clearTimeout(pubT); pubT = setTimeout(() => { const l = engine.live(), p = engine.live('pvw');
    bridge.send({ t: 'state', state: { sources: sources.video.map(s => ({ id: s.id, name: s.name, kind: s.kind, device: s.device, live: l.has(s.id), preview: p.has(s.id) })), pgm: engine.pgm, pvw: engine.pvw, ftb: engine.ftbOn, live: out.liveCount, recording: !!out.rec, transition: engine.type, transitions: TRANSITIONS, overlays: engine.overlays.map(o => ({ id: o.id, name: o.name, on: o.on })) } }); }, 30);
}

// ---------- Monitor dan switcher ----------
$('#m-pvw').append(engine.pv); $('#m-pgm').append(engine.out);
$('#ttype').append(...Object.entries(TRANSITIONS).map(([v, t]) => h('option', { value: v }, t))); $('#ttype').value = engine.type; $('#tdur').value = engine.dur;
$('#ttype').onchange = e => { engine.type = e.target.value; e.target.blur(); save(); publish(); };
$('#tdur').onchange = e => { engine.dur = e.target.value = clamp(+e.target.value || 700, 100, 5000); save(); };
$('#b-cut').onclick = () => engine.cut(); $('#b-auto').onclick = () => engine.auto(); $('#b-ftb').onclick = () => engine.toggleFtb();
const tbar = $('#tbar'); let flip = false;
tbar.oninput = () => { const v = tbar.value / 100, p = flip ? 1 - v : v; engine.bar(p); if (p >= 1) flip = !flip; };
const onBus = () => {
  $('#n-pvw').textContent = sources.get(engine.pvw)?.name || 'Klik sumber di bawah'; $('#n-pgm').textContent = (sources.get(engine.pgm)?.name || 'Kosong') + (engine.ftbOn ? ' (hitam)' : '');
  $('#b-ftb').classList.toggle('on', engine.ftbOn); const l = engine.live(), p = engine.live('pvw');
  for (const [id, w] of tileEls) { w.firstChild.classList.toggle('l', l.has(id)); w.firstChild.classList.toggle('p', !l.has(id) && p.has(id)); }
  $('#b-cut').disabled = $('#b-auto').disabled = !engine.pvw; publish(); save();
};
engine.on('bus', onBus);
engine.on('stats', s => { $('#stats').textContent = `${s.fps.toFixed(0)} fps, ${s.ms.toFixed(1)} ms`; $('#stats').style.color = s.fps < engine.set.fps * .85 ? 'var(--amber)' : ''; });

const tileEls = new Map(); let clickT;
function tiles() {
  const box = $('#tiles'), list = sources.video;
  for (const id of [...tileEls.keys()]) if (!sources.get(id)) { tileEls.delete(id); engine.tiles.delete(id); }
  list.forEach((s, i) => {
    let w = tileEls.get(s.id);
    if (!w) {
      const cv = h('canvas', { width: 256, height: 144 }); engine.tiles.set(s.id, cv);
      w = h('div.wrap', {}, h('button.tile', { title: 'Klik: preview. Klik dua kali: langsung tayang', onclick: () => engine.preview(s.id), ondblclick: () => engine.program(s.id) }, cv, h('div.cap', {}, h('b'), h('span'))),
        h('button.edit', { onclick: () => { ui.sel = s.id; tab('source'); } }, 'Atur')); tileEls.set(s.id, w);
    }
    $('.cap b', w).textContent = i < 9 ? i + 1 : ''; $('.cap span', w).textContent = s.name; $('.tile', w).setAttribute('aria-label', `${s.name}, ${KIND[s.kind]}`);
    $('.bad', w)?.remove(); if (s.status !== 'live') $('.tile', w).append(h('div.bad', {}, s.error || 'Menyambung…'));
  });
  const add = $('.addtile', box) || h('button.addtile', { onclick: addDialog }, '+ Tambah sumber');
  const want = [...list.map(s => tileEls.get(s.id)), add];
  if (want.length !== box.children.length || want.some((e, i) => box.children[i] !== e)) box.replaceChildren(...want);
}
sources.on('change', () => { tiles(); onBus(); if (ui.tab === 'source' && !sources.get(ui.sel)) panel(); mixer(); });

// ---------- Audio ----------
const meters = [];
const fader = v => v ? (20 * Math.log10(v)).toFixed(1) : '-∞';
function mixer() {
  meters.length = 0; const els = [];
  const strip = (name, an, vol, onvol, extra, cls = '') => {
    const i = h('i'), db = h('span.db', {}, fader(vol)), r = h('input', { type: 'range', min: 0, max: 1.5, step: .01, 'aria-label': 'Volume ' + name }); r.value = vol;
    r.oninput = () => { onvol(+r.value); db.textContent = fader(+r.value); }; r.ondblclick = () => { r.value = 1; r.oninput(); };
    const e = h('div.ch' + cls, {}, h('div', {}, h('span.nm', { title: name }, name), extra), h('div.vu', {}, i), h('div', {}, r, db)); meters.push({ an, i, e }); els.push(e); return e;
  };
  for (const s of sources.list) { const c = audio.ch.get(s.id); if (!c) continue;
    const m = h('select', { 'aria-label': 'Mode audio ' + s.name, title: 'Ikut gambar: suara hanya masuk saat sumbernya tayang', onchange: e => { audio.set(s.id, { mode: e.target.value }); save(); } }, ...[['on', 'Nyala'], ['afv', 'Ikut gambar'], ['off', 'Mati']].map(([v, t]) => h('option', { value: v }, t))); m.value = c.mode;
    const so = h(c.solo ? 'button.on' : 'button', { title: 'Hanya sumber ini', onclick: () => { audio.set(s.id, { solo: !c.solo }); so.classList.toggle('on', c.solo); } }, 'Solo');
    strip(s.name, c.an, c.vol, v => { audio.set(s.id, { vol: v }); save(); }, [m, so]).chan = c;
  }
  const mon = h(audio.monitor.gain.value ? 'button.on' : 'button', { title: 'Dengarkan hasil akhir. Pakai headphone supaya tidak mendengung', onclick: () => { audio.monitor.gain.value = audio.monitor.gain.value ? 0 : 1; mon.classList.toggle('on'); } }, 'Dengar');
  strip('Master', audio.meter, audio.master.gain.value, v => { audio.master.gain.value = v; }, mon, '.master');
  $('#mixer').replaceChildren(...els);
}
setInterval(() => { if (document.hidden) return; for (const m of meters) { const v = (audio.level(m.an) + 60) / 60; m.v = Math.max(v, (m.v || 0) - .05); m.i.style.transform = `scaleX(${1 - clamp(m.v, 0, 1)})`; if (m.e.chan) m.e.classList.toggle('shut', !m.e.chan.open); } }, 66);

// ---------- Panel kanan ----------
const TABS = { live: 'Siaran', overlay: 'Overlay', source: 'Sumber', link: 'Koneksi' };
$('#tabs').append(...Object.entries(TABS).map(([k, t]) => h('button', { role: 'tab', id: 'tab-' + k, onclick: () => tab(k) }, t)));
function tab(k) { ui.tab = k; panel(); }
function panel() { for (const k in TABS) $('#tab-' + k).setAttribute('aria-selected', k === ui.tab); $('#panel').replaceChildren(...[PANELS[ui.tab]()].flat(9).filter(Boolean)); }
const field = (label, el) => h('label.f', {}, label, el);
const check = (label, v, fn) => h('label.c', {}, h('input', { type: 'checkbox', checked: v, onchange: e => fn(e.target.checked) }), label);
const input = (v, fn, p = {}) => h('input', { value: v ?? '', oninput: e => fn(e.target.value), ...p });
const select = (v, opts, fn) => { const s = h('select', { onchange: e => fn(e.target.value) }, ...opts.map(([a, b]) => h('option', { value: a }, b))); s.value = v; return s; };
const slider = (label, v, min, max, step, fn, fmt = x => x) => { const o = h('output', {}, fmt(v)), r = h('input', { type: 'range', min, max, step, oninput: () => { o.textContent = fmt(+r.value); fn(+r.value); } }); r.value = v; return h('label.sl', {}, label, r, o); };
const ZIP = 'https://github.com/cloudiswhite/mixcast/archive/refs/heads/main.zip';
const noBridge = () => h('div.item', {}, h('b', {}, 'Bridge belum tersambung'), h('p', {}, 'Switcher, overlay, rekam, dan bagikan ke meeting sudah bisa dipakai. Siaran RTMP/SRT, NDI, kamera HP, dan kamera virtual butuh bridge di komputer ini.'),
  h('ol', {}, h('li', {}, h('a', { href: ZIP }, 'Unduh MixCast'), ' lalu ekstrak.'), h('li', {}, 'Klik dua kali MixCast.bat (Windows), atau jalankan "npm install" dan "npm start".'), bridge.hosted ? h('li', {}, 'Klik tombol di bawah dan izinkan akses jaringan lokal bila browser bertanya.') : h('li', {}, 'Halaman ini tersambung sendiri.')),
  bridge.hosted && h('button.main', { onclick: () => bridge.pair() }, 'Sambungkan ke bridge'));
bridge.on('pair-fail', () => toast('Bridge tidak ditemukan. Pastikan MixCast.bat sedang berjalan dan akses jaringan lokal diizinkan.', true));

const PLATFORMS = {
  youtube: ['YouTube Live', 'rtmps://a.rtmps.youtube.com/live2', 'main', 'Stream key ada di YouTube Studio, menu Live.'],
  facebook: ['Facebook Live', 'rtmps://live-api-s.facebook.com:443/rtmp/', 'main', 'Stream key ada di Facebook Live Producer.'],
  tiktok: ['TikTok Live / Shop', '', 'vertical', 'Salin URL server dan stream key dari TikTok. Akun harus sudah mendapat akses siaran lewat RTMP.'],
  instagram: ['Instagram Live', '', 'vertical', 'Salin URL dan stream key dari Instagram Live Producer di komputer.'],
  shopee: ['Shopee Live', '', 'vertical', 'Buat sesi di dashboard Shopee Live, lalu salin URL RTMP dan stream key. Akun penjual harus punya izin siaran.'],
  lazada: ['Lazada / marketplace lain', '', 'vertical', 'Salin URL RTMP dan stream key dari dashboard live marketplace.'],
  twitch: ['Twitch', 'rtmp://live.twitch.tv/app', 'main', 'Stream key ada di Twitch Creator Dashboard.'],
  custom: ['RTMP lain', '', 'main', 'Zoom, Teams, dan webinar juga bisa menerima RTMP pada paket tertentu.'],
  srt: ['SRT', '', 'main', 'Contoh: srt://server:9000?streamid=abc'],
  ndi: ['Output NDI', '', 'main', 'Program muncul sebagai sumber NDI di jaringan. Dengan NDI Tools (Webcam) bisa jadi webcam di Zoom, Meet, dan Teams.'],
};
const STATE = { off: 'Mati', connecting: 'Menyambung…', live: 'Tayang', retry: 'Menyambung ulang', error: 'Gagal' };
const destText = s => STATE[s.state] + (s.state === 'live' && s.kbps ? `, ${s.kbps.toLocaleString('id-ID')} kbps` : '') + (s.error && s.state !== 'live' && s.state !== 'off' ? ': ' + s.error : '');
// Bangun ulang panel hanya bila keadaan berubah. Angka bitrate cukup ditimpa, supaya tombol tidak hilang saat diklik.
let liveSig = '';
function refreshLive() {
  const sig = JSON.stringify([out.vcam, out.dests, out.dests.map(d => { const s = out.status.get(d.id); return [s?.state, s?.error]; })]);
  if (sig !== liveSig) { liveSig = sig; badge(); if (ui.tab === 'live') panel(); publish(); return; }
  for (const d of out.dests) { const e = document.getElementById('st-' + d.id), s = out.status.get(d.id); if (e && s) e.textContent = destText(s); }
}
const PANELS = {
  live() {
    if (!bridge.online) return [noBridge(), virtual(), meeting()];
    const need = engine.set.vertical || out.dests.some(d => d.canvas === 'vertical');
    return [h('div.row', {}, h('h2.g', {}, 'Tujuan siaran'), h('button', { onclick: () => destDialog() }, '+ Tujuan')),
      out.dests.length ? out.dests.map(d => { const s = out.status.get(d.id) || { state: 'off' }, on = out.active(d);
        return h(on ? 'div.item.live' : 'div.item', {}, h('div.row', {}, h('b.g', {}, d.name), h('span', { style: { color: 'var(--dim)' } }, d.canvas === 'vertical' ? '9:16' : '16:9')),
          h('div.st' + (s.state === 'live' ? '.live' : ['retry', 'error'].includes(s.state) ? '.warn' : ''), { id: 'st-' + d.id }, destText(s)),
          h('div.row', {}, h(on ? 'button.on.g' : 'button.g', { onclick: () => on ? out.stop(d) : out.start(d) }, on ? 'Hentikan' : 'Mulai siaran'), h('button', { disabled: on, onclick: () => destDialog(d) }, 'Ubah'))); })
        : h('p', {}, 'Belum ada tujuan. Tambahkan YouTube, TikTok, Shopee, NDI, atau alamat RTMP/SRT lain. Beberapa tujuan bisa tayang bersamaan.'),
      out.dests.length > 1 && h('button', { onclick: () => out.dests.forEach(d => { if (!out.active(d)) out.start(d); }) }, 'Mulai semua'),
      check('Tampilkan preview vertikal 9:16', engine.set.vertical, v => { engine.configure({ vertical: v }); save(); panel(); }),
      engine.set.vertical ? h('div.vprev', {}, engine.vout) : need && h('p', {}, 'Tujuan 9:16 memakai versi tegak dari program. Nyalakan preview untuk mengecek komposisinya.'), virtual(), meeting()];
  },
  overlay() {
    const o = engine.overlays.find(x => x.id === ui.ov);
    return [h('div.row', {}, h('h2.g', {}, 'Overlay'), select('', [['', '+ Tambah'], ...Object.entries(TYPES).map(([k, t]) => [k, t.label])], k => { if (!k) return; const n = { id: uid(), type: k, name: TYPES[k].label, on: false, p: 0, ...TYPES[k].make() }; engine.overlays.push(n); ui.ov = n.id; changedOv(); panel(); })),
      engine.overlays.length ? engine.overlays.map(x => h(x.on ? 'div.item.live' : 'div.item', {}, h('div.row', {}, h('b.g', {}, x.name), h(x.on ? 'button.on' : 'button', { onclick: () => toggleOv(x) }, x.on ? 'Turunkan' : 'Tayangkan'), h('button', { 'aria-expanded': x === o, onclick: () => { ui.ov = x === o ? null : x.id; panel(); } }, x === o ? 'Tutup' : 'Ubah')),
        x.type === 'product' && x.items.length > 1 && h('button', { onclick: () => { x.index = (x.index + 1) % x.items.length; changedOv(); panel(); } }, `Produk berikutnya (${x.index + 1}/${x.items.length})`), x === o && ovForm(x)))
        : h('p', {}, 'Tambahkan nama pembicara, kartu produk, teks berjalan, hitung mundur, jam, atau logo. Semuanya tampil di 16:9 dan 9:16.')];
  },
  source() {
    const s = sources.get(ui.sel) || sources.list[0]; if (!s) return h('p', {}, 'Tambahkan sumber dulu, lalu atur gambar dan suaranya di sini.'); ui.sel = s.id;
    const f = s.fx, a = audio.ch.get(s.id), pic = !['mic', 'color', 'bars', 'layout'].includes(s.kind), set = k => v => { f[k] = v; save(); };
    return [field('Sumber', select(s.id, sources.list.map(x => [x.id, x.name]), v => { ui.sel = v; panel(); })), field('Nama', input(s.name, v => { s.name = v || KIND[s.kind]; tiles(); mixer(); onBus(); })),
      s.kind === 'media' && [h('div.row', {}, h('button.g', { onclick: () => s.el.paused ? s.el.play() : s.el.pause() }, 'Putar / jeda'), h('button.g', { onclick: () => { s.el.currentTime = 0; } }, 'Dari awal')), check('Ulang terus', s.el.loop, v => { s.el.loop = v; }), check('Mulai dari awal saat tayang', s.restart, v => { s.restart = v; })],
      s.kind === 'color' && field('Warna', h('input', { type: 'color', value: s.color, oninput: e => { s.color = e.target.value; save(); } })),
      s.kind === 'layout' && [field('Susunan', select(s.preset, Object.entries(LAYOUTS).map(([k, l]) => [k, l.label]), v => { s.preset = v; while (s.slots.length < LAYOUTS[v].n) s.slots.push(null); save(); panel(); })),
        ...Array.from({ length: LAYOUTS[s.preset].n }, (_, i) => field('Kotak ' + (i + 1), select(s.slots[i] || '', [['', 'Kosong'], ...sources.video.filter(x => x.kind !== 'layout').map(x => [x.id, x.name])], v => { s.slots[i] = v || null; engine.changed(); }))), field('Warna latar', h('input', { type: 'color', value: s.bg, oninput: e => { s.bg = e.target.value; save(); } }))],
      pic && [h('h2', {}, 'Gambar'), field('Ukuran', select(f.fit, [['cover', 'Penuhi layar'], ['blur', 'Utuh, latar buram'], ['contain', 'Utuh, latar hitam']], set('fit'))),
        slider('Zoom', f.zoom, 1, 4, .01, set('zoom'), v => v.toFixed(2) + '×'), slider('Geser X', f.panX, -1, 1, .01, set('panX'), v => Math.round(v * 100)), slider('Geser Y', f.panY, -1, 1, .01, set('panY'), v => Math.round(v * 100)),
        slider('Terang', f.bright, .3, 2, .01, set('bright'), v => Math.round(v * 100)), slider('Kontras', f.contrast, .3, 2, .01, set('contrast'), v => Math.round(v * 100)), slider('Saturasi', f.sat, 0, 2, .01, set('sat'), v => Math.round(v * 100)),
        check('Cermin', f.mirror, set('mirror')), check('Chroma key (green screen)', f.key, v => { set('key')(v); panel(); }),
        f.key && [field('Warna layar', h('input', { type: 'color', value: f.keyColor, oninput: e => set('keyColor')(e.target.value) })), slider('Toleransi', f.keySim, .02, .5, .005, set('keySim'), v => Math.round(v * 200)), slider('Kehalusan', f.keySmooth, 0, .3, .005, set('keySmooth'), v => Math.round(v * 333)), slider('Buang pantulan', f.keySpill, 0, .4, .005, set('keySpill'), v => Math.round(v * 250)), h('p', {}, 'Area transparan terlihat hitam bila tayang sendiri. Pakai di kotak depan tata letak untuk melihat latarnya.')],
        h('button', { onclick: () => { Object.assign(f, FX, { fit: f.fit }); save(); panel(); } }, 'Kembalikan gambar')],
      a && [h('h2', {}, 'Suara'), slider('Tunda', a.delay, 0, 1000, 5, v => { audio.set(s.id, { delay: v }); save(); }, v => v + ' ms'), h('p', {}, 'Tambah tunda bila suara lebih dulu daripada gambar.')],
      h('div.row', {}, h('button.g', { onclick: () => sources.move(s.id, -1) }, 'Geser kiri'), h('button.g', { onclick: () => sources.move(s.id, 1) }, 'Geser kanan')),
      h('button', { onclick: e => { if (engine.live().has(s.id) && !e.target.sure) { e.target.sure = true; e.target.textContent = 'Sedang tayang. Tetap hapus?'; return; } sources.remove(s.id); ui.sel = null; panel(); } }, 'Hapus sumber')];
  },
  link() {
    if (!bridge.online) return [noBridge(), appLink()];
    const i = bridge.info, q = (page, title, text) => h('div.item', {}, h('b', {}, title), h('p', {}, text), ui.qr?.page === page ? [h('div.qr', { innerHTML: ui.qr.svg }), h('div.mono', {}, ui.qr.url), h('div.row', {}, copy(ui.qr.url), h('button', { onclick: () => { ui.qr = null; panel(); } }, 'Tutup'))] : h('button', { onclick: () => bridge.send({ t: 'qr', page }) }, 'Tampilkan QR'));
    return [h('h2', {}, 'HP, tablet, dan TV'), h('p', {}, 'Sambungkan ke Wi-Fi yang sama. Browser akan memberi peringatan sertifikat sekali, karena sertifikatnya dibuat oleh komputer ini. Pilih lanjutkan.'),
      q('cam', 'HP jadi kamera', 'Kamera HP masuk sebagai sumber, lengkap dengan lampu tally.'), q('remote', 'Remote operator', 'Pindah kamera dan nyalakan overlay dari HP atau tablet.'), q('view', 'Cast ke TV atau layar lain', 'Buka alamat ini di browser smart TV atau perangkat lain untuk menonton program.'),
      h('p', {}, `${out.viewers} layar sedang menonton.`), h('button', { onclick: () => { bridge.send({ t: 'lan-reset' }); ui.qr = null; } }, 'Ganti kode akses dan putuskan semua'),
      appLink(), h('h2', {}, 'NDI'), h('p', {}, i.ndi.ok ? `Aktif (${/\d+\.\d+\.\d+/.exec(i.ndi.version.split(' ').pop())?.[0] || i.ndi.version}). Tambah sumber NDI lewat "Tambah sumber", dan output NDI lewat tab Siaran.` : 'Tidak aktif: ' + i.ndi.reason)];
  },
};
const link = (t, u) => h('a', { href: u, target: '_blank', rel: 'noopener' }, t);
const CABLE = /cable input|voicemeeter.*input|blackhole|virtual/i;
async function findCables() {
  const d = await attempt(() => devices('audioinput')); if (!d) return; // nama perangkat baru terlihat setelah izin mikrofon
  vm.list = d.filter(x => x.kind === 'audiooutput' && !['default', 'communications'].includes(x.deviceId)).sort((a, b) => CABLE.test(b.label) - CABLE.test(a.label));
  if (!vm.list.some(x => x.deviceId === vm.deviceId)) vm.deviceId = vm.list.find(x => CABLE.test(x.label))?.deviceId || ''; panel();
}
function virtual() {
  const c = out.vcam, on = ['live', 'connecting'].includes(c.state), i = bridge.info?.vcam, m = audio.vmic;
  const cam = !bridge.online ? h('p', {}, 'Kamera virtual butuh bridge.')
    : i?.ok ? h(on ? 'button.on' : 'button.main', { onclick: () => on ? out.stopCam() : out.startCam() }, on ? 'Matikan kamera virtual' : 'Nyalakan kamera virtual')
    : i?.reason === 'driver' ? [h('p', {}, 'Butuh driver dari OBS Studio. Pasang sekali, buka OBS dan klik Start Virtual Camera sekali, lalu tutup OBS. Setelah itu OBS tidak perlu dibuka lagi.'), h('div.row', {}, link('Unduh OBS Studio', 'https://obsproject.com/download'), h('div.g'), h('button', { onclick: () => bridge.send({ t: 'vcam-check' }) }, 'Cek lagi'))]
    : h('p', {}, 'Kamera virtual langsung hanya ada di Windows. Di macOS, pakai tujuan "Output NDI" dengan NDI Tools.');
  const hasCable = vm.list?.some(x => CABLE.test(x.label));
  const mic = vm.list === null ? h('button', { onclick: findCables }, 'Siapkan mikrofon virtual')
    : [!hasCable && h('p', {}, 'Kabel audio virtual belum ditemukan. Pasang VB-CABLE, mulai ulang Windows, lalu cari lagi. ', link('Unduh VB-CABLE', 'https://vb-audio.com/Cable/')),
      field('Kirim suara program ke', select(vm.deviceId, [['', 'Pilih perangkat'], ...vm.list.map(x => [x.deviceId, x.label])], v => { vm.deviceId = v; audio.stopMic(); save(); panel(); })),
      vm.deviceId && !hasCable && h('p', {}, 'Perangkat ini speaker biasa, jadi aplikasi meeting tidak akan menerimanya sebagai mikrofon.'),
      slider('Tunda', vm.delay, 0, 500, 5, v => { vm.delay = v; audio.micDelay(v); save(); }, v => v + ' ms'),
      h('div.row', {}, h((m ? 'button.on' : 'button.main') + '.g', { disabled: !vm.deviceId, onclick: async () => { if (m) audio.stopMic(); else await attempt(() => audio.virtualMic(vm.deviceId, vm.delay)); panel(); badge(); } }, m ? 'Matikan mikrofon virtual' : 'Nyalakan mikrofon virtual'), h('button', { onclick: findCables }, 'Cari lagi'))];
  return h('div.item' + (c.state === 'live' || m ? '.live' : ''), {}, h('b', {}, 'Kamera dan mikrofon virtual'), cam, c.state === 'live' && h('p', {}, 'Di Zoom, Meet, atau Teams pilih kamera "OBS Virtual Camera".'), h('hr'), mic, m && h('p', {}, 'Di aplikasi meeting pilih mikrofon "CABLE Output", dan matikan peredam bising bila memutar musik.'));
}
const badge = () => { const t = [out.vcam.state === 'live' && 'kamera', audio.vmic && 'mikrofon'].filter(Boolean).join(' + '); $('#virt').hidden = !t; $('#virt').textContent = 'Virtual: ' + t; };
bridge.on('vcam-info', m => { bridge.info.vcam = m.info; if (!m.info.ok) toast('Driver belum ditemukan', true); panel(); });
function meeting() {
  return h('div.item', {}, h('b', {}, 'Atau bagikan layar ke meeting'), h('ol', {}, h('li', {}, 'Buka program di tab atau jendela.'), h('li', {}, 'Di aplikasi meeting, pilih bagikan layar lalu pilih tab atau jendela itu.'), h('li', {}, 'Nyalakan "bagikan audio tab" supaya suara ikut.')),
    h('div.row', {}, h('button.g', { onclick: () => out.window(true) }, 'Buka di tab'), h('button.g', { onclick: () => out.window(false) }, 'Buka jendela')));
}
function copy(t) { return h('button', { onclick: () => navigator.clipboard.writeText(t).then(() => toast('Disalin')) }, 'Salin'); }
function appLink() {
  const a = ui.app, i = bridge.info;
  return [h('h2', {}, a.name || 'Aplikasi visual'), h('div.two', {}, field('Nama aplikasi', input(a.name, v => { a.name = v; save(); })), field('Alamat web', input(a.url, v => { a.url = v.trim(); save(); }, { placeholder: 'https://…', type: 'url' }))),
    h('p', {}, 'Buka aplikasinya, lalu tangkap tab atau jendela output-nya sebagai sumber. Suaranya ikut bila yang dipilih adalah tab.'),
    h('div.row', {}, h('button.g', { onclick: () => { if (!/^https?:\/\//.test(a.url)) return toast('Isi alamat web yang diawali http:// atau https://', true); open(a.url, '_blank', 'noopener'); } }, 'Buka'), h('button.g', { onclick: () => attempt(() => sources.screen({ name: a.name, app: true })) }, 'Tangkap sebagai sumber')),
    bridge.online && h('details', {}, h('summary', {}, 'API kontrol untuk aplikasi lain'), h('div', { style: { display: 'grid', gap: '8px', marginTop: '8px' } }, h('p', {}, 'Aplikasi di komputer ini bisa membaca tally dan memindah sumber lewat HTTP atau WebSocket.'),
      h('pre.mono', {}, `POST ${i.api}/command\nAuthorization: Bearer <token>\n{"cmd":"program","id":"<id sumber>"}\n\nGET ${i.api}/state\nWS  ws://${bridge.host}/ws/api?token=<token>\n\ncmd: cut, auto, preview, program,\noverlay, ftb, transition, record`), h('div.row', {}, h('span.g', {}, 'Token rahasia'), copy(i.apiToken))))];
}
function toggleOv(o, on = !o.on) { o.on = on; if (o.type === 'timer' && on) o.end = Date.now() + o.mins * 60000; changedOv(); if (ui.tab === 'overlay') panel(); }
const changedOv = () => { save(); publish(); };
const pickImage = cb => h('input', { type: 'file', accept: 'image/*', onchange: async e => { const f = e.target.files[0]; if (!f) return; try { const b = await createImageBitmap(f), s = Math.min(1, 700 / Math.max(b.width, b.height)), c = h('canvas', { width: Math.round(b.width * s), height: Math.round(b.height * s) }); c.getContext('2d').drawImage(b, 0, 0, c.width, c.height); cb(c.toDataURL('image/webp', .9)); save(); } catch { toast('Gambar tidak bisa dibuka', true); } } });
function ovForm(o) {
  const t = (k, l, p) => field(l, input(o[k], v => { o[k] = v; changedOv(); }, p)), col = field('Warna', h('input', { type: 'color', value: o.color || '#000000', oninput: e => { o.color = e.target.value; save(); } }));
  const body = {
    lower: () => [t('title', 'Nama'), t('sub', 'Keterangan'), col], ticker: () => [t('text', 'Teks'), slider('Kecepatan', o.speed, .3, 3, .1, v => { o.speed = v; save(); }), col], clock: () => [col],
    timer: () => [t('title', 'Judul'), field('Lama (menit)', h('input', { type: 'number', min: 1, max: 600, value: o.mins, onchange: e => { o.mins = clamp(+e.target.value || 5, 1, 600); o.end = 0; save(); } })), col, h('p', {}, 'Hitungan mulai saat ditayangkan.')],
    logo: () => [field('Gambar', pickImage(v => { o.img = v; })), field('Posisi', select(o.pos, ['kiri atas', 'kanan atas', 'kiri bawah', 'kanan bawah'].map(x => [x, x]), v => { o.pos = v; save(); })), slider('Ukuran', o.size, 4, 50, 1, v => { o.size = v; save(); }), slider('Kepekatan', o.opacity, .1, 1, .05, v => { o.opacity = v; save(); }, v => Math.round(v * 100))],
    product: () => [t('note', 'Ajakan'), col, o.items.map((it, i) => h('div.item', {}, h('div.row', {}, h('b.g', {}, 'Produk ' + (i + 1)), i !== o.index && h('button', { onclick: () => { o.index = i; changedOv(); panel(); } }, 'Pilih'), o.items.length > 1 && h('button', { onclick: () => { o.items.splice(i, 1); o.index = 0; changedOv(); panel(); } }, 'Hapus')),
      field('Nama', input(it.name, v => { it.name = v; save(); })), h('div.two', {}, field('Harga', input(it.price, v => { it.price = v; save(); }, { inputMode: 'numeric' })), field('Harga coret', input(it.was, v => { it.was = v; save(); }, { inputMode: 'numeric' }))), field('Foto', pickImage(v => { it.img = v; })))),
      h('button', { onclick: () => { o.items.push({ name: 'Nama produk', price: '', was: '', img: '' }); changedOv(); panel(); } }, '+ Produk')],
  }[o.type]();
  return [field('Label di panel', input(o.name, v => { o.name = v; changedOv(); })), body, h('button', { onclick: () => { engine.overlays = engine.overlays.filter(x => x !== o); changedOv(); panel(); } }, 'Hapus overlay')];
}

// ---------- Dialog ----------
const dlg = $('#dlg'); const show = (...k) => { dlg.replaceChildren(h('div', {}, ...k)); if (!dlg.open) dlg.showModal(); };
const close = () => dlg.close(); dlg.addEventListener('click', e => { if (e.target === dlg) close(); });
const ERR = { NotAllowedError: 'Izin ditolak. Izinkan kamera atau layar di pengaturan browser.', NotFoundError: 'Perangkat tidak ditemukan.', NotReadableError: 'Perangkat sedang dipakai aplikasi lain.', OverconstrainedError: 'Perangkat tidak lagi tersedia.' };
async function attempt(fn) { try { const s = await fn(); if (s && !engine.pvw && s.kind !== 'mic') engine.preview(s.id); return s; } catch (e) { toast(ERR[e.name] || e.message, true); } }
const foot = (label, go) => h('div.row.end', {}, h('button', { onclick: addDialog }, 'Kembali'), h('button.main', { onclick: async () => { if (await go() !== false) close(); } }, label));
function addDialog() {
  const k = (t, d, fn, off) => h('button', { onclick: fn, disabled: off }, h('b', {}, t), h('span', {}, d)), nb = !bridge.online;
  show(h('h2', {}, 'Tambah sumber'), h('div.kinds', {}, k('Kamera / capture card', 'Webcam, HDMI, SDI, kamera USB', camDialog), k('Kamera HP', 'Lewat QR, tanpa kabel', () => { close(); tab('link'); bridge.send({ t: 'qr', page: 'cam' }); }, nb),
    k('NDI', nb ? 'Butuh bridge' : 'Kamera dan aplikasi NDI di jaringan', ndiDialog, nb || !bridge.info?.ndi.ok), k('RTSP / SRT / RTMP / HLS', 'IP camera, drone, encoder', urlDialog, nb),
    k('Layar, jendela, atau tab', 'Presentasi, game, meeting', () => { close(); attempt(() => sources.screen()); }), k(ui.app.name || 'Aplikasi visual', 'Tangkap tab output aplikasinya', () => { close(); attempt(() => sources.screen({ name: ui.app.name, app: true })); }),
    k('Video, gambar, atau musik', 'File dari komputer', () => { const i = h('input', { type: 'file', multiple: true, accept: 'video/*,image/*,audio/*', onchange: () => { [...i.files].forEach(f => attempt(() => sources.file(f))); close(); } }); i.click(); }), k('Mikrofon / line-in', 'Hanya suara', micDialog),
    k('Tata letak', 'PiP, berdampingan, empat kotak', () => { const s = sources.video.filter(x => x.kind !== 'layout').map(x => x.id), n = sources.layout('pip', [s[0] || null, s[1] || null]); ui.sel = n.id; close(); tab('source'); }), k('Warna atau pola uji', 'Latar polos, color bars', () => show(h('h2', {}, 'Warna atau pola uji'), h('div.row', {}, h('button.g', { onclick: () => { attempt(() => sources.color('#1f2937')); close(); } }, 'Warna polos'), h('button.g', { onclick: () => { attempt(() => sources.bars()); close(); } }, 'Pola uji')))),
  ), h('div.row.end', {}, h('button', { onclick: close }, 'Tutup')));
}
async function devices(kind) {
  let d = await navigator.mediaDevices.enumerateDevices();
  if (!d.some(x => x.kind === kind && x.label)) { (await navigator.mediaDevices.getUserMedia(kind === 'videoinput' ? { video: true } : { audio: true })).getTracks().forEach(t => t.stop()); d = await navigator.mediaDevices.enumerateDevices(); }
  return d;
}
async function camDialog() {
  const d = await attempt(() => devices('videoinput')); if (!d) return; const o = { height: 1080, fps: 30, audioId: '' }, v = d.filter(x => x.kind === 'videoinput'); o.deviceId = v[0]?.deviceId;
  show(h('h2', {}, 'Kamera / capture card'), field('Perangkat', select(o.deviceId, v.map((x, i) => [x.deviceId, x.label || 'Kamera ' + (i + 1)]), x => { o.deviceId = x; })), field('Suara dari', select('', [['', 'Tanpa suara'], ...d.filter(x => x.kind === 'audioinput').map(x => [x.deviceId, x.label || 'Mikrofon'])], x => { o.audioId = x; })),
    h('div.two', {}, field('Resolusi', select(1080, [[2160, '4K'], [1080, '1080p'], [720, '720p'], [480, '480p']], x => { o.height = +x; })), field('Frame per detik', select(30, [[25, 25], [30, 30], [50, 50], [60, 60]], x => { o.fps = +x; }))), foot('Tambah kamera', () => attempt(() => sources.camera(o)).then(s => !!s)));
}
async function micDialog() {
  const d = await attempt(() => devices('audioinput')); if (!d) return; const o = { voice: false }, v = d.filter(x => x.kind === 'audioinput'); o.audioId = v[0]?.deviceId;
  show(h('h2', {}, 'Mikrofon / line-in'), field('Perangkat', select(o.audioId, v.map(x => [x.deviceId, x.label || 'Mikrofon']), x => { o.audioId = x; })), check('Kurangi gema dan bising (untuk mikrofon laptop)', false, x => { o.voice = x; }), foot('Tambah mikrofon', () => attempt(() => sources.mic(o)).then(s => !!s)));
}
let ndiBox;
function ndiDialog() { ndiBox = h('div', { style: { display: 'grid', gap: '8px' } }, h('p', {}, 'Mencari sumber NDI…')); show(h('h2', {}, 'Sumber NDI'), ndiBox, h('div.row.end', {}, h('button', { onclick: addDialog }, 'Kembali'), h('button', { onclick: () => bridge.send({ t: 'ndi-list' }) }, 'Cari lagi'))); bridge.send({ t: 'ndi-list' }); }
bridge.on('ndi-sources', m => ndiBox?.replaceChildren(...m.sources.length ? m.sources.map(n => h('button', { style: { textAlign: 'left', whiteSpace: 'normal' }, onclick: () => { attempt(() => sources.net('ndi', { url: n })); close(); } }, n)) : [h('p', {}, 'Belum ada sumber NDI. Pastikan perangkat ada di jaringan yang sama dan firewall mengizinkan NDI.')]));
function urlDialog() {
  const o = { url: '', name: '', listen: false };
  show(h('h2', {}, 'Sumber jaringan'), field('Alamat', input('', v => { o.url = v.trim(); }, { placeholder: 'rtsp://192.168.1.20/stream1' })), field('Nama', input('', v => { o.name = v; }, { placeholder: 'Kamera IP' })), check('Tunggu kiriman RTMP dari perangkat (drone, encoder)', false, v => { o.listen = v; }), h('p', {}, 'Untuk mode tunggu, isi misalnya rtmp://0.0.0.0:1935/live/drone lalu arahkan perangkat ke alamat IP komputer ini.'),
    foot('Tambah', () => { if (!/^(rtsps?|rtmps?|srt|https?|udp|rtp):\/\/\S+$/.test(o.url)) { toast('Alamat tidak valid', true); return false; } return attempt(() => sources.net('url', { ...o, name: o.name || 'Sumber jaringan' })).then(() => true); }));
}
function destDialog(d) {
  const o = d ? { ...d, key: '' } : { platform: 'youtube', name: 'YouTube Live', type: 'rtmp', url: PLATFORMS.youtube[1], canvas: 'main', key: '' };
  const render = () => { const p = PLATFORMS[o.platform] || PLATFORMS.custom;
    show(h('h2', {}, d ? 'Ubah tujuan' : 'Tujuan siaran baru'), field('Platform', select(o.platform, Object.entries(PLATFORMS).map(([k, v]) => [k, v[0]]), k => { const n = PLATFORMS[k]; Object.assign(o, { platform: k, name: n[0] === 'Output NDI' ? 'MixCast' : n[0], url: n[1], canvas: n[2], type: k === 'ndi' || k === 'srt' ? k : 'rtmp' }); render(); })), h('p', {}, p[3]),
      field(o.type === 'ndi' ? 'Nama di jaringan NDI' : 'Nama', input(o.name, v => { o.name = v; })), o.type !== 'ndi' && field(o.type === 'srt' ? 'Alamat SRT' : 'URL server', input(o.url, v => { o.url = v; }, { placeholder: o.type === 'srt' ? 'srt://' : 'rtmp://' })),
      o.type === 'rtmp' && field('Stream key', input(o.key, v => { o.key = v; }, { type: 'password', autocomplete: 'off', placeholder: d?.hasKey ? 'Tersimpan. Isi hanya untuk mengganti' : '' })), field('Bentuk gambar', select(o.canvas, [['main', 'Mendatar 16:9'], ['vertical', 'Tegak 9:16']], v => { o.canvas = v; })),
      h('div.row.end', {}, d && h('button.quiet', { onclick: () => { bridge.send({ t: 'dest-delete', id: d.id }); close(); } }, 'Hapus tujuan'), h('div.g'), h('button', { onclick: close }, 'Batal'), h('button.main', { onclick: () => { if (o.type !== 'ndi' && !new RegExp(o.type === 'srt' ? '^srt://\\S+$' : '^rtmps?://\\S+$').test(o.url.trim())) return toast('Alamat server belum benar', true); bridge.send({ t: 'dest-save', dest: o }); close(); } }, 'Simpan'))); };
  render();
}
function setDialog() {
  const busy = out.rec || out.camWs || Object.keys(out.feeds).length || engine.users.main || engine.users.vertical, e = engine.set, o = out.opts;
  show(h('h2', {}, 'Pengaturan'), busy && h('p', {}, 'Resolusi dan fps terkunci selama siaran, rekaman, kamera virtual, atau jendela program aktif.'),
    h('div.two', {}, field('Resolusi program', Object.assign(select(e.height, [[1080, '1080p'], [720, '720p (ringan)'], [540, '540p (paling ringan)']], v => { engine.configure({ height: +v }); save(); }), { disabled: !!busy })), field('Frame per detik', Object.assign(select(e.fps, [[25, 25], [30, 30], [50, 50], [60, 60]], v => { engine.configure({ fps: +v }); save(); }), { disabled: !!busy }))),
    field('Bitrate siaran', select(o.kbps, [[2500, '2.500 kbps'], [4500, '4.500 kbps (720p)'], [6000, '6.000 kbps (1080p)'], [9000, '9.000 kbps (1080p60)']], v => { o.kbps = +v; save(); })), check('Encode ulang di bridge', o.reencode, v => { o.reencode = v; save(); }), h('p', {}, 'Bila mati, video H.264 dari browser diteruskan apa adanya, jadi paling ringan. Nyalakan bila platform mengeluh soal bitrate atau keyframe; GPU dipakai bila ada.'),
    h('h2', {}, 'Pintasan keyboard'), h('p', {}, '1–9: preview. Shift+1–9: langsung tayang. Spasi: cut. Enter: auto. F: ke hitam.'), h('div.row.end', {}, h('button.main', { onclick: close }, 'Selesai')));
}

// ---------- Tombol, pintasan, perintah dari luar ----------
$('#b-set').onclick = setDialog; $('#b-window').onclick = () => out.window(false); $('#b-rec').onclick = () => out.record();
document.addEventListener('keydown', e => {
  if (dlg.open || e.ctrlKey || e.metaKey || e.altKey || e.repeat) return; const t = e.target;
  if (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) && t.type !== 'range' && t.type !== 'checkbox') return;
  // Spasi dan Enter tetap milik tombol yang difokus lewat keyboard
  if ((e.code === 'Space' || e.code === 'Enter') && t.matches('button:focus-visible,summary,input')) return;
  const n = /^Digit([1-9])$/.exec(e.code); if (n) { const s = sources.video[n[1] - 1]; if (s) e.shiftKey ? engine.program(s.id) : engine.preview(s.id); }
  else if (e.code === 'Space') engine.cut(); else if (e.code === 'Enter') engine.auto(); else if (e.code === 'KeyF') engine.toggleFtb(); else return; e.preventDefault();
});
document.addEventListener('click', e => { if (e.detail && e.target.closest('button') && !dlg.open) e.target.closest('button').blur(); });
bridge.on('cmd', ({ cmd, id, on }) => ({ cut: () => engine.cut(), auto: () => engine.auto(), preview: () => engine.preview(id), program: () => engine.program(id), ftb: () => engine.toggleFtb(on), overlay: () => { const o = engine.overlays.find(x => x.id === id); if (o) toggleOv(o, on); }, transition: () => { if (TRANSITIONS[id]) { engine.type = $('#ttype').value = id; publish(); save(); } }, record: () => { if (on === undefined || on !== !!out.rec) out.record(); } })[cmd]?.());
bridge.on('qr', m => { ui.qr = m; panel(); }); bridge.on('error', m => toast(m.error, true)); bridge.on('lan-reset', () => toast('Kode akses diganti')); bridge.on('replaced', () => toast('Studio dibuka di tab lain. Tab ini tidak lagi mengendalikan siaran.', true));
bridge.on('online', on => { if (!on && !bridge.replaced) toast('Bridge terputus. Siaran berhenti, mencoba menyambung lagi…', true); panel(); publish(); });
out.on('change', () => { const n = out.liveCount; $('#onair').className = n ? 'onair live' : 'onair'; $('#onair').textContent = n ? `Siaran ke ${n} tujuan` : 'Tidak siaran'; if ($('#b-rec').classList.contains('on') !== !!out.rec) { $('#b-rec').classList.toggle('on', !!out.rec); publish(); } if (!out.rec) $('#b-rec').textContent = 'Rekam'; refreshLive(); });
setInterval(() => { const d = new Date(); $('#wall').textContent = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; if (out.rec) $('#b-rec').textContent = 'Stop ' + hms((Date.now() - out.rec.start) / 1000); }, 500);
addEventListener('beforeunload', e => { if (out.rec || out.liveCount) e.preventDefault(); });
addEventListener('dragover', e => e.preventDefault()); addEventListener('drop', e => { e.preventDefault(); [...e.dataTransfer.files].forEach(f => attempt(() => sources.file(f))); });
navigator.mediaDevices?.addEventListener('devicechange', () => { for (const s of sources.list) if (s.kind === 'camera' && s.status === 'error' && s.opts) { const { opts, id } = s; navigator.mediaDevices.getUserMedia({ video: { deviceId: { exact: opts.deviceId }, height: { ideal: opts.height }, frameRate: { ideal: opts.fps } } }).then(st => { s.stream = st; s.el.srcObject = st; s.el.play(); s.status = 'live'; s.error = ''; sources.emit('change'); toast(`${s.name} tersambung lagi`); }).catch(() => {}); } });

tiles(); mixer(); panel(); onBus(); document.fonts?.load('600 20px "Barlow Semi Condensed"'); document.fonts?.load('700 20px "Barlow Semi Condensed"');
await sources.restore(saved.sources || []);
if (sources.get(saved.pvw)) engine.preview(saved.pvw); if (sources.get(saved.pgm)) { engine.pgm = saved.pgm; engine.changed(); }
ui.ready = true;
