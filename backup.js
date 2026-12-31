// Backup database: salinan utuh lewat VACUUM INTO, aman dibuat saat toko sedang dipakai.
const fs = require('node:fs');
const path = require('node:path');

const NAME = /^toko-\d{8}-\d{6}(-\d+)?\.db$/;
const pad = n => String(n).padStart(2, '0');
const stamp = d => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;

// Terbaru di depan.
function listBackups(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter(f => NAME.test(f))
    .map(name => ({ name, at: fs.statSync(path.join(dir, name)).mtime }))
    .sort((a, b) => b.at - a.at || b.name.localeCompare(a.name));
}

function makeBackup(db, dir, { keep = 14, now = new Date() } = {}) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  let name = `toko-${stamp(now)}.db`;
  for (let n = 2; fs.existsSync(path.join(dir, name)); n++) name = `toko-${stamp(now)}-${n}.db`;
  const target = path.join(dir, name);
  const partial = `${target}.sebagian`; // belum dianggap backup sebelum selesai ditulis
  fs.rmSync(partial, { force: true });
  db.prepare('VACUUM INTO ?').run(partial);
  fs.chmodSync(partial, 0o600); // berisi data pembeli
  fs.renameSync(partial, target);
  // Yang lama dihapus hanya setelah yang baru berhasil.
  for (const old of listBackups(dir).slice(keep)) fs.rmSync(path.join(dir, old.name));
  return target;
}

// Diperiksa tiap 10 menit: buat backup bila yang terakhir sudah lewat `hours` jam.
function startBackups(db, dir, { hours = 24, keep = 14 } = {}) {
  const state = { dir, hours, keep, error: '' };
  const check = () => {
    try {
      const [latest] = listBackups(dir);
      if (!latest || Date.now() - latest.at >= hours * 3600e3) makeBackup(db, dir, { keep });
      state.error = '';
    } catch (e) {
      state.error = e.message;
      console.error('Backup gagal:', e.message);
    }
  };
  check();
  state.timer = setInterval(check, 10 * 60e3);
  state.timer.unref();
  return state;
}

module.exports = { listBackups, makeBackup, startBackups };
