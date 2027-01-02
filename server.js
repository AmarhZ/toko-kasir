const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const os = require('node:os');
const store = require('./db');
const { listBackups, makeBackup, startBackups } = require('./backup');
const { AppError } = store;

const PUBLIC = path.join(__dirname, 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml' };
const PAGES = { '/': 'index.html', '/kasir': 'kasir.html', '/pesanan': 'pesanan.html' };
const SESSION_MS = 12 * 3600e3;

class Download {
  constructor(name, body, type = 'text/csv; charset=utf-8') { this.name = name; this.body = body; this.type = type; }
}

// Nomor WhatsApp toko: hanya angka, awalan 0 diubah ke 62.
function waNumber(value) {
  const digits = String(value || '').replace(/\D/g, '').replace(/^0/, '62');
  return /^\d{8,15}$/.test(digits) ? digits : '';
}

function createApp({ db, password, shop, trustProxy = false, limits = {}, backup = null }) {
  if (!password || password.length < 8) throw new Error('ADMIN_PASSWORD wajib, minimal 8 karakter');
  const sessions = new Map();
  const hits = new Map();
  const hash = s => crypto.createHash('sha256').update(String(s)).digest();

  function limit(req, key, max, windowMs) {
    // Di belakang reverse proxy, alamat pembeli ada di entri terakhir X-Forwarded-For (ditambahkan proxy kita).
    const forwarded = trustProxy && String(req.headers['x-forwarded-for'] || '').split(',').pop().trim();
    const id = `${key}:${forwarded || req.socket.remoteAddress}`;
    const now = Date.now();
    const recent = (hits.get(id) || []).filter(t => now - t < windowMs);
    if (recent.length >= max) throw new AppError('Terlalu banyak percobaan, coba lagi nanti', 429);
    hits.set(id, [...recent, now]);
  }

  const logoutUser = (name, keep) => { for (const [id, s] of sessions) if (s.name === name && id !== keep) sessions.delete(id); };
  const sessionId = req => /(?:^|;\s*)sesi=([a-f0-9]+)/.exec(req.headers.cookie || '')?.[1];
  function requireLogin(req) {
    const session = sessions.get(sessionId(req));
    if (!(session?.expires > Date.now())) throw new AppError('Silakan login', 401);
    return session;
  }

  async function body(req, max = 100_000) {
    if (!(req.headers['content-type'] || '').startsWith('application/json')) throw new AppError('Harus JSON', 415);
    let raw = '';
    for await (const chunk of req) {
      raw += chunk;
      if (raw.length > max) throw new AppError('Data terlalu besar', 413);
    }
    try {
      const data = JSON.parse(raw);
      if (data && typeof data === 'object') return data;
    } catch {}
    throw new AppError('JSON tidak valid');
  }

  async function api(req, res, url) {
    const route = `${req.method} ${url}`;
    store.expireOrders(db);

    // Publik
    if (route === 'GET /api/toko') return shop;
    if (route === 'GET /api/produk') return store.listProducts(db);
    if (route === 'POST /api/pesanan') {
      limit(req, 'order', 10, 3600e3);
      return store.createOrder(db, await body(req), 'online', { ...limits, ongkir: shop.ongkir });
    }
    if (route === 'GET /api/promo') return store.listPromos(db);
    if (route === 'POST /api/voucher/cek') {
      limit(req, 'voucher', 60, 10 * 60e3); // supaya kode tidak bisa ditebak terus-menerus
      return store.checkVoucher(db, await body(req));
    }
    let m = /^GET \/api\/pesanan\/([a-f0-9]{32})$/.exec(route);
    if (m) {
      const order = store.getOrderByToken(db, m[1]);
      if (!order) throw new AppError('Pesanan tidak ditemukan', 404);
      return order;
    }
    m = /^POST \/api\/pesanan\/([a-f0-9]{32})\/bukti$/.exec(route);
    if (m) {
      limit(req, 'bukti', 10, 3600e3);
      store.saveProof(db, m[1], (await body(req, 700_000)).photo);
      return { ok: true };
    }
    if (route === 'POST /api/login') {
      limit(req, 'login', 5, 15 * 60e3);
      const data = await body(req);
      const username = String(data.username || 'admin').trim().toLowerCase();
      const ok = username === 'admin'
        ? crypto.timingSafeEqual(hash(data.password), hash(password))
        : store.checkUser(db, username, data.password);
      if (!ok) throw new AppError('Nama pengguna atau password salah', 401);
      const id = crypto.randomBytes(24).toString('hex');
      sessions.set(id, { expires: Date.now() + SESSION_MS, name: username, role: username === 'admin' ? 'admin' : 'kasir' });
      const secure = trustProxy && req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
      res.setHeader('Set-Cookie', `sesi=${id}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_MS / 1000}${secure}`);
      return { ok: true };
    }

    // Khusus kasir (dan admin)
    const user = requireLogin(req);
    if (route === 'POST /api/logout') { sessions.delete(sessionId(req)); return { ok: true }; }
    if (route === 'GET /api/kasir/saya') return { name: user.name, role: user.role, maxDiskon: user.role === 'admin' ? null : store.discountLimit(db) };
    if (route === 'GET /api/kasir/produk') return store.listProducts(db, { all: true, cost: user.role === 'admin' });
    if (route === 'POST /api/kasir/password') {
      if (user.role === 'admin') throw new AppError('Password admin diganti lewat ADMIN_PASSWORD di server');
      limit(req, `password:${user.name}`, 5, 15 * 60e3);
      store.changePassword(db, user.name, await body(req));
      logoutUser(user.name, sessionId(req));
      return { ok: true };
    }
    m = /^GET \/api\/kasir\/pesanan\/(\d{1,9})$/.exec(route);
    if (m) {
      const order = store.getOrder(db, Number(m[1]));
      if (!order) throw new AppError('Pesanan tidak ditemukan', 404);
      return order;
    }
    m = /^GET \/api\/kasir\/bukti\/(\d{1,9})$/.exec(route);
    if (m) {
      const data = store.getProof(db, Number(m[1]));
      if (!data) throw new AppError('Bukti tidak ditemukan', 404);
      return new Download(`bukti-${m[1]}.jpg`, data, 'image/jpeg');
    }
    m = /^POST \/api\/kasir\/pesanan\/(\d{1,9})\/retur$/.exec(route);
    if (m) {
      const data = await body(req);
      // Mengembalikan uang hanya boleh admin; tukar barang boleh kasir.
      if (data.kind !== 'tukar' && user.role !== 'admin') throw new AppError('Retur uang hanya boleh admin', 403);
      return store.returnItem(db, Number(m[1]), data, user.name);
    }
    if (route === 'GET /api/kasir/pesanan') return store.listOrders(db);
    if (route === 'POST /api/kasir/jual') {
      const { id } = store.createOrder(db, await body(req), 'kasir',
        { cashier: user.name, maxDiscountPct: user.role === 'admin' ? 100 : store.discountLimit(db) });
      return store.getOrder(db, id);
    }
    m = /^POST \/api\/kasir\/pesanan\/(\d+)\/(lunas|batal|lanjut)$/.exec(route);
    if (m) {
      if (m[2] === 'lanjut') store.advanceOrder(db, Number(m[1]));
      else store.settleOrder(db, Number(m[1]), m[2], user.name);
      return { ok: true };
    }

    if (route === 'GET /api/kasir/shift') {
      const mine = store.openShift(db, user.name);
      return {
        open: mine ? store.shiftSummary(db, mine) : null,
        others: user.role === 'admin' ? store.openShifts(db).filter(s => s.cashier !== user.name) : [],
        history: store.listShifts(db, user.role === 'admin' ? null : user.name),
      };
    }
    if (route === 'POST /api/kasir/shift/buka') { store.startShift(db, user.name, (await body(req)).opening); return { ok: true }; }
    if (route === 'POST /api/kasir/shift/tutup') {
      const data = await body(req);
      // Admin boleh menutup kas kasir lain yang tertinggal terbuka.
      store.closeShift(db, user.role === 'admin' && data.cashier ? String(data.cashier) : user.name, data);
      return { ok: true };
    }

    // Khusus admin
    if (user.role !== 'admin') throw new AppError('Hanya admin yang boleh', 403);
    m = /^GET \/api\/admin\/laporan\/(1|7|30)\/csv$/.exec(route);
    if (m) return new Download(`penjualan-${m[1]}-hari.csv`, store.reportCsv(db, Number(m[1])));
    m = /^GET \/api\/admin\/laporan\/(1|7|30)$/.exec(route);
    if (m) return store.report(db, Number(m[1]));
    if (route === 'GET /api/admin/backup') {
      const [latest] = backup ? listBackups(backup.dir) : [];
      return { aktif: !!backup, terakhir: latest?.at ?? null, jumlah: backup ? listBackups(backup.dir).length : 0,
        jam: backup?.hours ?? null, simpan: backup?.keep ?? null, galat: backup?.error ?? '' };
    }
    if (route === 'GET /api/admin/backup/unduh') {
      // Salinan segar dibuat di folder sementara, lalu dihapus setelah dibaca.
      const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'toko-unduh-'));
      try {
        const file = makeBackup(db, dir);
        return new Download(path.basename(file), await fs.promises.readFile(file), 'application/octet-stream');
      } finally {
        await fs.promises.rm(dir, { recursive: true, force: true });
      }
    }
    if (route === 'GET /api/admin/pengguna') return store.listUsers(db);
    if (route === 'POST /api/admin/pengguna') { store.addUser(db, await body(req)); return { ok: true }; }
    if (route === 'POST /api/admin/pengguna/ubah') {
      const changed = store.toggleUser(db, (await body(req)).id);
      // Akun yang dinonaktifkan langsung keluar.
      if (!changed.active) logoutUser(changed.username);
      return { ok: true };
    }
    if (route === 'POST /api/admin/pengguna/password') {
      const data = await body(req);
      logoutUser(store.setPassword(db, data.id, data.password));
      return { ok: true };
    }
    if (route === 'GET /api/admin/pengaturan') return { diskonKasir: store.discountLimit(db) };
    if (route === 'POST /api/admin/pengaturan') { store.setDiscountLimit(db, (await body(req)).diskonKasir); return { ok: true }; }
    m = /^POST \/api\/admin\/pesanan\/(\d{1,9})\/void$/.exec(route);
    if (m) return store.voidOrder(db, Number(m[1]), await body(req), user.name);
    if (route === 'POST /api/admin/produk/sembunyi') { store.toggleHidden(db, (await body(req)).id); return { ok: true }; }
    if (route === 'POST /api/admin/varian/nama') { store.renameOption(db, await body(req)); return { ok: true }; }
    if (route === 'POST /api/admin/varian/sku') { store.updateSku(db, await body(req)); return { ok: true }; }
    if (route === 'POST /api/admin/varian/hapus') { store.deleteVariant(db, (await body(req)).variantId, user.name); return { ok: true }; }
    if (route === 'POST /api/admin/produk') return store.addProduct(db, await body(req), user.name);
    if (route === 'POST /api/admin/produk/ubah') { store.updateProduct(db, await body(req)); return { ok: true }; }
    if (route === 'POST /api/admin/foto') {
      const data = await body(req, 700_000);
      return store.addPhoto(db, data.productId, data.photo);
    }
    if (route === 'POST /api/admin/foto/hapus') { store.removePhoto(db, (await body(req)).id); return { ok: true }; }
    if (route === 'POST /api/admin/foto/utama') { store.mainPhoto(db, (await body(req)).id); return { ok: true }; }
    if (route === 'GET /api/admin/voucher') return store.listVouchers(db);
    if (route === 'POST /api/admin/voucher') { store.addVoucher(db, await body(req)); return { ok: true }; }
    if (route === 'POST /api/admin/voucher/ubah') { store.toggleVoucher(db, (await body(req)).id); return { ok: true }; }
    if (route === 'POST /api/admin/warna') return store.addColor(db, await body(req), user.name);
    if (route === 'POST /api/admin/ukuran') return store.addSize(db, await body(req), user.name);
    m = /^GET \/api\/admin\/riwayat-stok(?:\/(\d{1,9}))?$/.exec(route);
    if (m) return store.stockHistory(db, m[1] ? Number(m[1]) : null);
    if (route === 'POST /api/admin/stok') {
      const data = await body(req);
      store.adjustStock(db, data.variantId, data.delta, { user: user.name, note: data.note });
      return { ok: true };
    }
    throw new AppError('Tidak ditemukan', 404);
  }

  return http.createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'");
    try {
      const url = req.url.split('?')[0];
      const photo = req.method === 'GET' && /^\/api\/foto\/(\d{1,9})$/.exec(url);
      if (photo) {
        const data = store.getPhoto(db, Number(photo[1]));
        if (!data) throw new AppError('Tidak ditemukan', 404);
        res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=86400' });
        return res.end(data);
      }
      if (url.startsWith('/api/')) {
        const data = await api(req, res, url);
        if (data instanceof Download) {
          res.writeHead(200, { 'Content-Type': data.type, 'Content-Disposition': `attachment; filename="${data.name}"`, 'Cache-Control': 'no-store' });
          return res.end(data.body);
        }
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        return res.end(JSON.stringify(data));
      }
      const name = PAGES[url] || url.slice(1);
      // Hanya file langsung di folder public (tanpa subfolder / "..")
      if (!/^[\w-]+\.(html|js|css|png|svg)$/.test(name)) throw new AppError('Tidak ditemukan', 404);
      const content = await fs.promises.readFile(path.join(PUBLIC, name)).catch(() => { throw new AppError('Tidak ditemukan', 404); });
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(name)] });
      res.end(content);
    } catch (e) {
      const status = e.status || 500;
      if (status === 500) console.error(e);
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: status === 500 ? 'Kesalahan server' : e.message }));
    }
  });
}

if (require.main === module) {
  const db = store.openDb(process.env.DB_FILE || path.join(__dirname, 'toko.db'));
  if (process.env.DEMO === '1') store.seed(db);
  const shop = {
    name: process.env.SHOP_NAME || 'Toko Contoh',
    bank: process.env.BANK_INFO || 'Rekening belum diatur, hubungi toko',
    ongkir: Math.max(0, Math.round(Number(process.env.ONGKIR) || 0)),
    wa: waNumber(process.env.WA_NUMBER),
    retur: (process.env.RETUR_INFO || '').slice(0, 300),
  };
  const port = Number(process.env.PORT) || 3000;
  const positive = value => (Number.isInteger(Number(value)) && Number(value) > 0 ? Number(value) : undefined);
  const limits = { maxPcs: positive(process.env.MAKS_PCS_ONLINE), maxPending: positive(process.env.MAKS_BELUM_BAYAR) };
  const backup = process.env.BACKUP_JAM === '0' ? null : startBackups(db, process.env.BACKUP_DIR || path.join(__dirname, 'backup'),
    { hours: positive(process.env.BACKUP_JAM), keep: positive(process.env.BACKUP_SIMPAN) });
  createApp({ db, backup, password: process.env.ADMIN_PASSWORD, shop, limits, trustProxy: process.env.TRUST_PROXY === '1' })
    .listen(port, () => console.log(`Toko: http://localhost:${port}  |  Kasir: http://localhost:${port}/kasir`));
}

module.exports = { createApp, waNumber };
