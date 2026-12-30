// Satu skrip kecil untuk tiga halaman jaringan: kamera HP, penonton, dan remote.
const $ = s => document.querySelector(s), role = document.body.dataset.role, key = new URLSearchParams(location.search).get('k') || '';
let device = localStorage.device ||= Array.from(crypto.getRandomValues(new Uint8Array(8)), b => b.toString(16).padStart(2, '0')).join('');
let ws, pc, stream, tries = 0, started = role !== 'cam', facing = 'environment';
const msg = t => { $('#msg').textContent = t || ''; }, tx = m => ws?.readyState === 1 && ws.send(JSON.stringify(m)), sig = data => tx({ t: 'signal', data });
function connect() {
  ws = new WebSocket(`wss://${location.host}/ws/lan?` + new URLSearchParams({ k: key, role, device, name: localStorage.camName || '' }));
  ws.onopen = () => { tries = 0; msg(''); };
  ws.onclose = () => { msg('Terputus dari studio. Menyambung lagi…'); setTimeout(connect, Math.min(5000, 700 * 2 ** tries++)); };
  ws.onmessage = async e => {
    const m = JSON.parse(e.data);
    if (m.t === 'hello' || m.t === 'studio') { const on = m.t === 'hello' ? m.studio : m.on; msg(on ? '' : 'Studio belum dibuka di komputer.'); if (on) begin(); }
    if (m.t === 'state') role === 'cam' ? tally(m.state) : remote(m.state);
    if (m.t === 'signal') { const d = m.data; if (d.restart) return begin();
      try { if (d.sdp) { if (d.sdp.type === 'offer') { fresh(); await pc.setRemoteDescription(d.sdp); await pc.setLocalDescription(); sig({ sdp: pc.localDescription }); } else await pc.setRemoteDescription(d.sdp); pc.q.splice(0).forEach(i => pc.addIceCandidate(i)); }
        else if (d.ice && pc) pc.remoteDescription ? await pc.addIceCandidate(d.ice) : pc.q.push(d.ice); } catch (x) { console.warn(x); } }
  };
}
function fresh() {
  pc?.close(); pc = new RTCPeerConnection(); pc.q = []; const me = pc;
  pc.onicecandidate = e => e.candidate && sig({ ice: e.candidate });
  pc.onconnectionstatechange = () => { if (me === pc && pc.connectionState === 'failed') { msg('Koneksi video putus. Mencoba lagi…'); setTimeout(begin, 1000); } if (pc.connectionState === 'connected') msg(''); };
  pc.ontrack = e => { const v = $('video'); if (v.srcObject !== e.streams[0]) { v.srcObject = e.streams[0]; v.play().catch(() => {}); } };
}
async function begin() {
  if (role === 'view') return sig({ want: true, canvas: innerHeight > innerWidth ? 'vertical' : 'main' });
  if (role !== 'cam' || !started || !stream) return;
  fresh(); for (const t of stream.getTracks()) { const s = pc.addTrack(t, stream); if (t.kind === 'video') { t.contentHint = 'motion'; const p = s.getParameters(); if (p.encodings?.[0]) { p.encodings[0].maxBitrate = +$('#res').value > 720 ? 8e6 : 5e6; s.setParameters(p).catch(() => {}); } } }
  await pc.setLocalDescription(); sig({ sdp: pc.localDescription });
}
async function open() {
  const mic = stream?.getAudioTracks()[0]?.enabled || false, H = +$('#res').value; stream?.getTracks().forEach(t => t.stop());
  const video = { facingMode: facing, height: { ideal: H }, width: { ideal: H * 16 / 9 }, frameRate: { ideal: 30 } };
  try { stream = await navigator.mediaDevices.getUserMedia({ video, audio: { echoCancellation: false, noiseSuppression: false } }); }
  catch { stream = await navigator.mediaDevices.getUserMedia({ video }); }
  stream.getAudioTracks().forEach(t => { t.enabled = mic; }); $('video').srcObject = stream; await begin();
}
function tally(s) { const me = s.sources?.find(x => x.device === device), c = me?.live ? 'live' : me?.preview ? 'preview' : ''; $('#cam').className = 'cam ' + c; $('#tally').textContent = { live: 'TAYANG', preview: 'Berikutnya' }[c] || 'Siap'; }
function remote(s) {
  const btn = (t, c, fn) => { const b = document.createElement('button'); b.textContent = t; b.className = c; b.onclick = fn; return b; }, cmd = (cmd, x) => tx({ t: 'cmd', cmd, ...x });
  $('#src').replaceChildren(...(s.sources || []).map(x => btn(x.name, x.live ? 'live' : x.preview ? 'preview' : '', () => cmd('preview', { id: x.id }))));
  $('#ov').replaceChildren(...(s.overlays || []).map(x => btn(x.name, x.on ? 'on' : '', () => cmd('overlay', { id: x.id }))));
  const t = $('#tr'); if (!t.options.length) for (const [v, n] of Object.entries(s.transitions || {})) t.add(new Option(n, v)); t.value = s.transition; t.onchange = () => cmd('transition', { id: t.value });
  $('#cut').onclick = () => cmd('cut'); $('#auto').onclick = () => cmd('auto'); $('#ftb').onclick = () => cmd('ftb'); $('#ftb').className = s.ftb ? 'on' : '';
}
if (role === 'cam') {
  $('#name').value = localStorage.camName || '';
  $('#go').onclick = async () => { localStorage.camName = $('#name').value.trim(); try { started = true; await open(); $('#start').hidden = true; $('#cam').hidden = false; connect(); const lock = () => navigator.wakeLock?.request('screen').catch(() => {}); lock(); document.addEventListener('visibilitychange', () => document.hidden || lock()); } catch (e) { msg('Kamera tidak bisa dibuka: ' + e.message); } };
  $('#flip').onclick = () => { facing = facing === 'user' ? 'environment' : 'user'; open().catch(e => msg(e.message)); };
  $('#mic').onclick = () => { const a = stream.getAudioTracks()[0]; if (!a) return msg('Mikrofon tidak diizinkan.'); a.enabled = !a.enabled; $('#mic').textContent = a.enabled ? 'Mikrofon nyala' : 'Mikrofon mati'; };
} else connect();
if (role === 'view') { const v = $('video'); $('#snd').onclick = () => { v.muted = !v.muted; $('#snd').textContent = v.muted ? 'Nyalakan suara' : 'Matikan suara'; }; $('#full').onclick = () => document.documentElement.requestFullscreen?.(); let t; const w = () => { $('.ctl').style.opacity = 1; clearTimeout(t); t = setTimeout(() => { $('.ctl').style.opacity = 0; }, 3000); }; onpointermove = onkeydown = w; w(); }
