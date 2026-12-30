// Dijalankan di Windows: memori kamera virtual dibuat, lalu dibaca dari proses lain.
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { VirtualCamera } from '../server/vcam.js';
const cam = await VirtualCamera.open(640, 360, 30), frame = Buffer.alloc(640 * 360 * 1.5, 77);
assert.ok(cam.write(frame));
const ps = `$m=[IO.MemoryMappedFiles.MemoryMappedFile]::OpenExisting('OBSVirtualCamVideo');$a=$m.CreateViewAccessor();$o=$a.ReadUInt32(16);"$($a.ReadUInt32(4)) $($a.ReadUInt32(8)) $($a.ReadUInt32(28))x$($a.ReadUInt32(32)) $($a.ReadByte($o+32))"`;
assert.equal(execFileSync('powershell', ['-NoProfile', '-Command', ps]).toString().trim(), '1 2 640x360 77');
await assert.rejects(VirtualCamera.open(640, 360, 30), /sedang dipakai/);
cam.close(); (await VirtualCamera.open(640, 360, 30)).close();
console.log('Kamera virtual: tulis, baca, tutup, buka lagi berhasil');
