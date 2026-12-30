# MixCast

Switcher multicamera, streaming multi-tujuan, dan cast di browser. Studio berjalan di Chrome atau Edge; sebuah bridge kecil di komputer yang sama menangani hal yang tidak bisa dilakukan browser: RTMP, SRT, RTSP, dan NDI.

## Membuka dari web

Buka **https://cloudiswhite.github.io/mixcast/** di Chrome atau Edge. Switcher, overlay, mixer audio, rekam, dan bagikan ke meeting langsung jalan tanpa memasang apa pun.

Untuk siaran RTMP/SRT, NDI, kamera HP, dan kamera virtual, jalankan bridge di komputer yang sama:

1. [Unduh MixCast](https://github.com/cloudiswhite/mixcast/archive/refs/heads/main.zip) lalu ekstrak.
2. Klik dua kali **MixCast.bat**. Pertama kali, ia mengunduh Node.js bila belum ada dan komponen lainnya.
3. Di halaman web, klik **Sambungkan ke bridge** dan izinkan akses jaringan lokal.

## Menjalankan manual

1. Pasang [Node.js](https://nodejs.org) 20 atau lebih baru.
2. Di folder ini jalankan `npm install`, lalu `npm start`.
3. Buka http://localhost:8787 di Chrome atau Edge.

ffmpeg dan runtime NDI ikut terpasang lewat `npm install`. Bila ffmpeg sudah ada di komputer, versi itu yang dipakai.

## Alur kerja

- Tambah sumber, klik ubinnya untuk masuk **Preview**, lalu **CUT** atau **AUTO**. Klik dua kali untuk langsung tayang.
- Pintasan: `1`–`9` preview, `Shift+1`–`9` langsung tayang, `Spasi` cut, `Enter` auto, `F` ke hitam.
- Tab **Siaran** mengatur tujuan. Tiap tujuan bisa 16:9 atau 9:16, dan bisa tayang bersamaan.

## Kamera dan mikrofon virtual (Windows)

Supaya program muncul sebagai kamera dan mikrofon biasa di Zoom, Meet, Teams, dan aplikasi lain, pasang dua driver ini sekali saja:

1. **Kamera:** pasang [OBS Studio](https://obsproject.com/download), klik *Start Virtual Camera* sekali, lalu tutup OBS. MixCast memakai drivernya langsung, OBS tidak perlu dibuka lagi.
2. **Mikrofon:** pasang [VB-CABLE](https://vb-audio.com/Cable/), lalu mulai ulang Windows.

Di tab **Siaran**, nyalakan kamera virtual dan mikrofon virtual. Di aplikasi meeting pilih kamera **OBS Virtual Camera** dan mikrofon **CABLE Output**. Kalau bibir dan suara tidak pas, atur **Tunda**.

Kamera virtual tidak bisa dipakai bersamaan dengan kamera virtual milik OBS. Di macOS, pakai tujuan **Output NDI** dengan NDI Tools.

Cara lain ke meeting: bagikan tab program beserta audionya.

## MixMotion dan aplikasi lain

Sambungan ini generik dan belum diuji dengan MixMotion yang asli.

- **Gambar masuk:** tangkap tab atau jendela output aplikasinya sebagai sumber.
- **Kontrol:** API lokal, token ada di tab Koneksi.

```
POST http://localhost:8787/api/command
Authorization: Bearer <token>
{"cmd":"program","id":"<id sumber>"}

GET http://localhost:8787/api/state
WS  ws://localhost:8787/ws/api?token=<token>
```

Perintah: `cut`, `auto`, `preview` (id), `program` (id), `overlay` (id, on), `ftb` (on), `transition` (id: mix, dip, wipe, slide, zoom, iris), `record` (on). WebSocket juga mengirim `{"t":"state"}` setiap ada perubahan. Browser meminta klik pengguna untuk memilih lokasi file, jadi `record` dari luar bisa berakhir sebagai unduhan atau ditolak.

## Pengaturan lewat environment

| Variabel | Guna |
| --- | --- |
| `PORT`, `LAN_PORT` | Port studio (8787) dan port HP/TV (8788) |
| `MIXCAST_ORIGINS` | Alamat web yang boleh memakai bridge, bawaan dari `package.json`. Ganti bila repo ini disalin ke akun lain |
| `MIXCAST_NDI_IPS` | Alamat IP tambahan untuk mencari NDI di subnet lain, pisahkan dengan koma |
| `MIXCAST_FFMPEG` | Lokasi ffmpeg sendiri |
| `MIXCAST_DATA` | Folder pengaturan, bawaan `~/.mixcast` (pengaturan CastDeck lama disalin otomatis) |

## Keamanan

Bridge hanya menerima studio dari komputer ini, yaitu halaman lokalnya dan alamat web di `package.json`. Perangkat lain di jaringan hanya mendapat halaman kamera, penonton, dan remote, dengan kode akses di QR. Stream key disimpan di `~/.mixcast/settings.json` sebagai teks biasa dan tidak dikirim balik ke browser.

## Batasan

- Kamera HP dan penonton bekerja di jaringan lokal, bukan lewat internet.
- Output NDI diambil dari hasil encode, jadi ada jeda dan kompresi. Bukan pengganti kabel SDI untuk layar panggung.
- Muat ulang halaman menghentikan siaran, kamera virtual, dan mikrofon virtual. File media dan tangkapan layar perlu ditambahkan lagi setelahnya.

NDI® adalah merek dagang Vizrt NDI AB.
