const { DatabaseSync } = require('node:sqlite');

class AppError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

const HOLD_HOURS = 24;

function openDb(file = 'toko.db') {
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS products (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      price INTEGER NOT NULL CHECK (price >= 0)
    );
    CREATE TABLE IF NOT EXISTS variants (
      id INTEGER PRIMARY KEY,
      product_id INTEGER NOT NULL REFERENCES products(id),
      sku TEXT NOT NULL UNIQUE,
      size TEXT NOT NULL,
      color TEXT NOT NULL,
      stock INTEGER NOT NULL CHECK (stock >= 0)
    );
    CREATE TABLE IF NOT EXISTS orders (
      id INTEGER PRIMARY KEY,
      token TEXT NOT NULL UNIQUE,
      source TEXT NOT NULL,          -- online | kasir
      status TEXT NOT NULL,          -- menunggu | lunas | batal
      method TEXT NOT NULL,          -- tunai | qris | transfer
      customer TEXT, phone TEXT, address TEXT,
      total INTEGER NOT NULL,
      paid INTEGER,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS order_items (
      order_id INTEGER NOT NULL REFERENCES orders(id),
      variant_id INTEGER NOT NULL REFERENCES variants(id),
      name TEXT NOT NULL,
      price INTEGER NOT NULL,
      qty INTEGER NOT NULL CHECK (qty > 0)
    );
    -- AUTOINCREMENT: nomor foto tidak dipakai ulang, jadi aman disimpan di cache browser.
    CREATE TABLE IF NOT EXISTS product_photos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER NOT NULL REFERENCES products(id),
      position INTEGER NOT NULL,
      data BLOB NOT NULL
    );
    CREATE TABLE IF NOT EXISTS vouchers (
      id INTEGER PRIMARY KEY,
      code TEXT NOT NULL UNIQUE,
      type TEXT NOT NULL,            -- persen | nominal
      value INTEGER NOT NULL CHECK (value > 0),
      min_total INTEGER NOT NULL DEFAULT 0,
      max_discount INTEGER NOT NULL DEFAULT 0,   -- 0 = tanpa batas
      expires TEXT NOT NULL DEFAULT '',          -- YYYY-MM-DD, berlaku sampai akhir hari itu
      quota INTEGER NOT NULL DEFAULT 0,          -- 0 = tanpa batas
      used INTEGER NOT NULL DEFAULT 0,
      public INTEGER NOT NULL DEFAULT 0,         -- 1 = diumumkan di toko sebagai promo
      active INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY,
      username TEXT NOT NULL UNIQUE,
      salt BLOB NOT NULL,
      hash BLOB NOT NULL,
      active INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS shifts (
      id INTEGER PRIMARY KEY,
      cashier TEXT NOT NULL,
      opened_at TEXT NOT NULL,
      opening_cash INTEGER NOT NULL CHECK (opening_cash >= 0),
      closed_at TEXT,
      closing_cash INTEGER,
      expected_cash INTEGER,
      note TEXT NOT NULL DEFAULT ''
    );
  `);
  migrate(db);
  return db;
}

// Menambah kolom baru ke database versi lama tanpa menghapus data.
function migrate(db) {
  const add = (table, column, definition) => {
    if (!db.prepare(`PRAGMA table_info(${table})`).all().some(c => c.name === column)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
  };
  add('products', 'category', "TEXT NOT NULL DEFAULT 'Lainnya'");
  add('products', 'description', "TEXT NOT NULL DEFAULT ''");
  if (!db.prepare('PRAGMA table_info(products)').all().some(c => c.name === 'gender')) {
    add('products', 'gender', "TEXT NOT NULL DEFAULT 'unisex'"); // pria | wanita | unisex
    db.exec("UPDATE products SET category = 'Baju' WHERE category = 'Atasan'; UPDATE products SET category = 'Celana' WHERE category = 'Bawahan'");
  }
  add('orders', 'discount', 'INTEGER NOT NULL DEFAULT 0');
  add('orders', 'shipping', 'INTEGER NOT NULL DEFAULT 0');
  add('orders', 'delivery', 'TEXT');   // ambil | kirim (pesanan online)
  add('orders', 'progress', 'TEXT');   // diproses | siap | selesai
  add('orders', 'cashier', 'TEXT');
  add('orders', 'shift_id', 'INTEGER');
  add('products', 'size_chart', "TEXT NOT NULL DEFAULT ''");
  add('orders', 'voucher', 'TEXT');
  add('variants', 'hex', "TEXT NOT NULL DEFAULT ''"); // warna bulatan pilihan admin
  // Versi lama menyimpan satu foto per produk. Tabel lamanya disimpan sebagai cadangan.
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'photos'").get()) {
    tx(db, () => db.exec(`INSERT INTO product_photos (product_id, position, data) SELECT product_id, 0, data FROM photos;
      ALTER TABLE photos RENAME TO photos_lama`));
  }
}

// Semua perubahan stok lewat transaksi: berhasil semua atau batal semua.
function tx(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

function text(value, label, max = 100) {
  const s = typeof value === 'string' ? value.trim() : '';
  if (!s || s.length > max) throw new AppError(`${label} wajib diisi (maks ${max} karakter)`);
  return s;
}

function int(value, label, min = 0, max = 1e9) {
  if (!Number.isInteger(value) || value < min || value > max) throw new AppError(`${label} tidak valid`);
  return value;
}

function optional(value, label, max) {
  return value === undefined || value === '' ? '' : text(value, label, max);
}

// Panduan ukuran: baris pertama judul kolom, lalu satu ukuran per baris. Pemisah ; | atau tab.
function sizeChart(value) {
  if (value === undefined || (typeof value === 'string' && !value.trim())) return '';
  const rows = text(value, 'Panduan ukuran', 1000).split('\n').filter(l => l.trim()).map(l => l.split(/[;|\t]/).map(c => c.trim()));
  const width = rows[0].length;
  if (rows.length < 2 || width < 2 || width > 6 || rows.some(r => r.length !== width || r.some(c => !c))) {
    throw new AppError('Panduan ukuran: baris pertama judul kolom, lalu satu ukuran per baris, dipisah titik koma');
  }
  return rows.map(r => r.join('; ')).join('\n');
}

function productFields(data) {
  const gender = data.gender || 'unisex';
  if (!['pria', 'wanita', 'unisex'].includes(gender)) throw new AppError('Gender tidak valid');
  return [
    text(data.name, 'Nama produk'),
    int(data.price, 'Harga', 1),
    optional(data.category, 'Kategori', 30) || 'Lainnya',
    optional(data.description, 'Deskripsi', 1000),
    gender,
    sizeChart(data.size_chart),
  ];
}

function updateProduct(db, data) {
  const fields = productFields(data);
  const r = db.prepare('UPDATE products SET name = ?, price = ?, category = ?, description = ?, gender = ?, size_chart = ? WHERE id = ?')
    .run(...fields, int(data.id, 'Produk', 1));
  if (!r.changes) throw new AppError('Produk tidak ditemukan', 404);
}

function listProducts(db) {
  const variants = db.prepare('SELECT * FROM variants ORDER BY id').all();
  const photos = db.prepare('SELECT id, product_id FROM product_photos ORDER BY position, id').all();
  return db.prepare('SELECT * FROM products ORDER BY id').all().map(p => {
    const ids = photos.filter(f => f.product_id === p.id).map(f => f.id);
    return { ...p, photo: ids[0] ?? null, photos: ids, variants: variants.filter(v => v.product_id === p.id) };
  });
}

const MAX_PHOTO = 500_000;
const MAX_PHOTOS = 5;

// foto = data URL JPEG (sudah diperkecil di browser). Foto pertama jadi foto utama.
function addPhoto(db, productId, dataUrl) {
  int(productId, 'Produk', 1);
  const match = /^data:image\/jpeg;base64,([A-Za-z0-9+/]+={0,2})$/.exec(typeof dataUrl === 'string' ? dataUrl : '');
  const data = match && Buffer.from(match[1], 'base64');
  if (!data || data.length > MAX_PHOTO || data.readUInt16BE(0) !== 0xffd8) throw new AppError('Foto harus JPEG, maksimal 500 KB');
  return tx(db, () => {
    if (!db.prepare('SELECT 1 FROM products WHERE id = ?').get(productId)) throw new AppError('Produk tidak ditemukan', 404);
    const { n, last } = db.prepare('SELECT COUNT(*) AS n, COALESCE(MAX(position), -1) AS last FROM product_photos WHERE product_id = ?').get(productId);
    if (n >= MAX_PHOTOS) throw new AppError(`Maksimal ${MAX_PHOTOS} foto per produk. Hapus salah satu dulu.`, 409);
    return { id: Number(db.prepare('INSERT INTO product_photos (product_id, position, data) VALUES (?, ?, ?)').run(productId, last + 1, data).lastInsertRowid) };
  });
}

const getPhoto = (db, id) => db.prepare('SELECT data FROM product_photos WHERE id = ?').get(id)?.data;

function removePhoto(db, id) {
  if (!db.prepare('DELETE FROM product_photos WHERE id = ?').run(int(id, 'Foto', 1)).changes) throw new AppError('Foto tidak ditemukan', 404);
}

function mainPhoto(db, id) {
  const r = db.prepare(`UPDATE product_photos SET position =
    (SELECT MIN(position) - 1 FROM product_photos f WHERE f.product_id = product_photos.product_id) WHERE id = ?`).run(int(id, 'Foto', 1));
  if (!r.changes) throw new AppError('Foto tidak ditemukan', 404);
}

function addProduct(db, data) {
  const fields = productFields(data);
  if (!Array.isArray(data.variants) || !data.variants.length) throw new AppError('Minimal 1 varian');
  return tx(db, () => {
    const id = Number(db.prepare('INSERT INTO products (name, price, category, description, gender, size_chart) VALUES (?, ?, ?, ?, ?, ?)').run(...fields).lastInsertRowid);
    const insert = db.prepare('INSERT INTO variants (product_id, sku, size, color, stock) VALUES (?, ?, ?, ?, ?)');
    for (const v of data.variants) {
      const sku = text(v?.sku, 'SKU', 40).toUpperCase();
      if (db.prepare('SELECT 1 FROM variants WHERE sku = ?').get(sku)) throw new AppError(`SKU ${sku} sudah dipakai`);
      insert.run(id, sku, text(v.size, 'Ukuran', 20), text(v.color, 'Warna', 30), int(v.stock, 'Stok'));
    }
    return { id };
  });
}

// Warna baru untuk produk yang sudah ada: satu varian untuk tiap ukuran produk itu.
function addColor(db, data) {
  const productId = int(data.productId, 'Produk', 1);
  const name = text(data.color, 'Nama warna', 30);
  const color = name[0].toUpperCase() + name.slice(1);
  const hex = data.hex || '';
  if (hex && !/^#[0-9a-f]{6}$/i.test(hex)) throw new AppError('Warna bulatan tidak valid');
  return tx(db, () => {
    const variants = db.prepare('SELECT size, color FROM variants WHERE product_id = ? ORDER BY id').all(productId);
    if (!variants.length) throw new AppError('Produk tidak ditemukan', 404);
    if (variants.some(v => v.color.toLowerCase() === color.toLowerCase())) throw new AppError(`Warna ${color} sudah ada di produk ini`, 409);
    const sizes = [...new Set(variants.map(v => v.size))];
    const code = color.replace(/[^a-z0-9]/gi, '').slice(0, 3).toUpperCase() || 'WRN';
    const used = db.prepare('SELECT 1 FROM variants WHERE sku = ?');
    const insert = db.prepare('INSERT INTO variants (product_id, sku, size, color, stock, hex) VALUES (?, ?, ?, ?, ?, ?)');
    return { skus: sizes.map((size, i) => {
      const stock = int(data.stocks?.[size] ?? 0, `Stok ukuran ${size}`);
      const base = `P${productId}-${code}-${i + 1}`;
      let sku = base;
      for (let n = 2; used.get(sku); n++) sku = `${base}-${n}`;
      insert.run(productId, sku, size, color, stock, hex);
      return sku;
    }) };
  });
}

// Ukuran baru untuk produk yang sudah ada: satu varian untuk tiap warna produk itu.
function addSize(db, data) {
  const productId = int(data.productId, 'Produk', 1);
  const name = text(data.size, 'Ukuran', 20);
  // Ukuran pendek (xl, xxl) ditulis kapital, selain itu cukup huruf awalnya.
  const size = name.length <= 4 ? name.toUpperCase() : name[0].toUpperCase() + name.slice(1);
  return tx(db, () => {
    const variants = db.prepare('SELECT size, color, hex FROM variants WHERE product_id = ? ORDER BY id').all(productId);
    if (!variants.length) throw new AppError('Produk tidak ditemukan', 404);
    if (variants.some(v => v.size.toLowerCase() === size.toLowerCase())) throw new AppError(`Ukuran ${size} sudah ada di produk ini`, 409);
    const colors = new Map(variants.map(v => [v.color, v.hex]));
    const tag = size.replace(/[^a-z0-9]/gi, '').toUpperCase() || 'UK';
    const used = db.prepare('SELECT 1 FROM variants WHERE sku = ?');
    const insert = db.prepare('INSERT INTO variants (product_id, sku, size, color, stock, hex) VALUES (?, ?, ?, ?, ?, ?)');
    return { skus: [...colors].map(([color, hex]) => {
      const stock = int(data.stocks?.[color] ?? 0, `Stok warna ${color}`);
      const code = color.replace(/[^a-z0-9]/gi, '').slice(0, 3).toUpperCase() || 'WRN';
      const base = `P${productId}-${code}-${tag}`;
      let sku = base;
      for (let n = 2; used.get(sku); n++) sku = `${base}-${n}`;
      insert.run(productId, sku, size, color, stock, hex);
      return sku;
    }) };
  });
}

function adjustStock(db, variantId, delta) {
  int(variantId, 'Varian', 1);
  int(delta, 'Jumlah', -100000, 100000);
  const r = db.prepare('UPDATE variants SET stock = stock + ? WHERE id = ? AND stock + ? >= 0').run(delta, variantId, delta);
  if (!r.changes) throw new AppError('Stok tidak boleh minus atau varian tidak ada');
}

const today = (now = new Date()) => now.toLocaleDateString('sv-SE'); // tanggal lokal server, YYYY-MM-DD
const voucherCode = value => (typeof value === 'string' ? value.trim().toUpperCase() : '');

function addVoucher(db, data) {
  const code = voucherCode(data.code);
  if (!/^[A-Z0-9]{3,20}$/.test(code)) throw new AppError('Kode: 3-20 huruf atau angka, tanpa spasi');
  if (!['persen', 'nominal'].includes(data.type)) throw new AppError('Jenis voucher tidak valid');
  const value = int(data.value, 'Nilai potongan', 1, data.type === 'persen' ? 100 : 1e9);
  const expires = data.expires || '';
  if (expires && (!/^\d{4}-\d{2}-\d{2}$/.test(expires) || Number.isNaN(Date.parse(expires)))) throw new AppError('Tanggal berakhir tidak valid');
  if (db.prepare('SELECT 1 FROM vouchers WHERE code = ?').get(code)) throw new AppError('Kode sudah dipakai');
  db.prepare('INSERT INTO vouchers (code, type, value, min_total, max_discount, expires, quota, public) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(code, data.type, value, int(data.min_total ?? 0, 'Minimal belanja'),
      data.type === 'persen' ? int(data.max_discount ?? 0, 'Potongan maksimal') : 0,
      expires, int(data.quota ?? 0, 'Kuota'), data.public ? 1 : 0);
}

const listVouchers = db => db.prepare('SELECT * FROM vouchers ORDER BY id DESC').all();

function toggleVoucher(db, id) {
  if (!db.prepare('UPDATE vouchers SET active = 1 - active WHERE id = ?').run(int(id, 'Voucher', 1)).changes) throw new AppError('Voucher tidak ditemukan', 404);
}

// Promo yang diumumkan dan masih bisa dipakai.
const listPromos = (db, now = new Date()) => db.prepare(`SELECT code, type, value, min_total, max_discount, expires FROM vouchers
  WHERE public = 1 AND active = 1 AND (expires = '' OR expires >= ?) AND (quota = 0 OR used < quota) ORDER BY id DESC`).all(today(now));

// Potongan voucher untuk total barang tertentu (ongkir tidak ikut dipotong).
function useVoucher(db, code, total, now = new Date()) {
  const v = db.prepare('SELECT * FROM vouchers WHERE code = ?').get(voucherCode(code));
  if (!v || !v.active) throw new AppError('Kode voucher tidak dikenal');
  if (v.expires && v.expires < today(now)) throw new AppError('Voucher sudah berakhir');
  if (v.quota && v.used >= v.quota) throw new AppError('Kuota voucher sudah habis', 409);
  if (total < v.min_total) throw new AppError(`Voucher ${v.code} butuh belanja minimal Rp${v.min_total.toLocaleString('id-ID')}`);
  let discount = v.type === 'persen' ? Math.floor(total * v.value / 100) : v.value;
  if (v.max_discount) discount = Math.min(discount, v.max_discount);
  return { id: v.id, code: v.code, discount: Math.min(discount, total) };
}

// Cek voucher sebelum memesan: total dihitung dari harga di server.
function checkVoucher(db, data) {
  if (!Array.isArray(data.items) || !data.items.length || data.items.length > 50) throw new AppError('Keranjang kosong atau terlalu banyak');
  const find = db.prepare('SELECT p.price FROM variants v JOIN products p ON p.id = v.product_id WHERE v.id = ?');
  const total = data.items.reduce((sum, item) => {
    const v = find.get(int(item?.variantId, 'Varian', 1));
    if (!v) throw new AppError('Produk tidak ditemukan');
    return sum + v.price * int(item.qty, 'Jumlah', 1, 1000);
  }, 0);
  const { code, discount } = useVoucher(db, data.code, total);
  return { code, discount };
}

function createOrder(db, data, source, { ongkir = 0, cashier = null } = {}) {
  const methods = source === 'kasir' ? ['tunai', 'qris', 'transfer'] : ['qris', 'transfer'];
  if (!methods.includes(data.method)) throw new AppError('Metode pembayaran tidak valid');
  if (!Array.isArray(data.items) || !data.items.length || data.items.length > 50) throw new AppError('Keranjang kosong atau terlalu banyak');

  const online = source === 'online';
  const customer = online ? text(data.customer, 'Nama', 60) : null;
  const phone = online ? text(data.phone, 'No. HP', 20) : null;
  const delivery = online ? (data.delivery ?? 'kirim') : null;
  if (online && !['ambil', 'kirim'].includes(delivery)) throw new AppError('Pilih ambil atau kirim');
  const address = delivery === 'kirim' ? text(data.address, 'Alamat', 300) : null;
  const shipping = delivery === 'kirim' ? ongkir : 0;

  return tx(db, () => {
    const find = db.prepare(`SELECT v.*, p.name, p.price FROM variants v JOIN products p ON p.id = v.product_id WHERE v.id = ?`);
    const take = db.prepare('UPDATE variants SET stock = stock - ? WHERE id = ? AND stock >= ?');
    let total = 0;
    const lines = data.items.map(item => {
      const qty = int(item?.qty, 'Jumlah', 1, 1000);
      const v = find.get(int(item?.variantId, 'Varian', 1));
      if (!v) throw new AppError('Produk tidak ditemukan');
      const name = `${v.name} (${v.size}, ${v.color})`;
      if (!take.run(qty, v.id, qty).changes) throw new AppError(`Stok ${name} tidak cukup`, 409);
      total += v.price * qty; // harga selalu dari server, bukan dari browser
      return [v.id, name, v.price, qty];
    });

    // Potongan = voucher + diskon manual dari kasir.
    const voucher = voucherCode(data.voucher) ? useVoucher(db, data.voucher, total) : null;
    const cut = voucher?.discount ?? 0;
    const discount = cut + (online ? 0 : int(data.discount ?? 0, 'Diskon', 0, total - cut));
    total += shipping - discount;
    if (voucher) db.prepare('UPDATE vouchers SET used = used + 1 WHERE id = ?').run(voucher.id);

    let paid = null;
    if (!online) paid = data.method === 'tunai' ? int(data.paid, 'Uang dibayar') : total;
    if (paid !== null && paid < total) throw new AppError('Uang dibayar kurang');

    const token = require('node:crypto').randomBytes(16).toString('hex');
    const id = Number(db.prepare(`INSERT INTO orders (token, source, status, method, customer, phone, address, total, paid, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(token, source, online ? 'menunggu' : 'lunas', data.method, customer, phone, address, total, paid, new Date().toISOString())
      .lastInsertRowid);
    const shift = !online && cashier ? openShift(db, cashier) : null;
    db.prepare('UPDATE orders SET discount = ?, shipping = ?, delivery = ?, cashier = ?, shift_id = ?, voucher = ? WHERE id = ?')
      .run(discount, shipping, delivery, cashier, shift?.id ?? null, voucher?.code ?? null, id);
    const insert = db.prepare('INSERT INTO order_items VALUES (?, ?, ?, ?, ?)');
    for (const line of lines) insert.run(id, ...line);
    return { id, token, total };
  });
}

function withItems(db, order) {
  if (!order) return null;
  return {
    ...order,
    expires_at: order.status === 'menunggu' ? new Date(Date.parse(order.created_at) + HOLD_HOURS * 3600e3).toISOString() : null,
    items: db.prepare('SELECT name, price, qty FROM order_items WHERE order_id = ?').all(order.id),
  };
}

const getOrder = (db, id) => withItems(db, db.prepare('SELECT * FROM orders WHERE id = ?').get(id));
const getOrderByToken = (db, token) => withItems(db, db.prepare('SELECT * FROM orders WHERE token = ?').get(token));
const listOrders = db => db.prepare('SELECT * FROM orders ORDER BY id DESC LIMIT 100').all().map(o => withItems(db, o));

function release(db, id) {
  const items = db.prepare('SELECT variant_id, qty FROM order_items WHERE order_id = ?').all(id);
  const back = db.prepare('UPDATE variants SET stock = stock + ? WHERE id = ?');
  for (const i of items) back.run(i.qty, i.variant_id);
  db.prepare("UPDATE orders SET status = 'batal' WHERE id = ?").run(id);
  // Pesanan batal mengembalikan kuota voucher.
  db.prepare('UPDATE vouchers SET used = used - 1 WHERE code = (SELECT voucher FROM orders WHERE id = ?) AND used > 0').run(id);
}

// action: 'lunas' atau 'batal', hanya untuk pesanan yang masih menunggu.
function settleOrder(db, id, action) {
  if (!['lunas', 'batal'].includes(action)) throw new AppError('Aksi tidak valid');
  tx(db, () => {
    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
    if (!order) throw new AppError('Pesanan tidak ditemukan', 404);
    if (order.status !== 'menunggu') throw new AppError(`Pesanan sudah ${order.status}`, 409);
    if (action === 'batal') release(db, id);
    else db.prepare("UPDATE orders SET status = 'lunas', paid = total, progress = 'diproses' WHERE id = ?").run(id);
  });
}

function expireOrders(db, now = Date.now()) {
  const limit = new Date(now - HOLD_HOURS * 3600e3).toISOString();
  tx(db, () => {
    const old = db.prepare("SELECT id FROM orders WHERE status = 'menunggu' AND created_at < ?").all(limit);
    for (const o of old) release(db, o.id);
  });
}

// Pesanan online yang lunas: diproses -> siap (dikirim / siap diambil) -> selesai.
function advanceOrder(db, id) {
  const r = db.prepare(`UPDATE orders SET progress = CASE progress WHEN 'diproses' THEN 'siap' ELSE 'selesai' END
    WHERE id = ? AND status = 'lunas' AND progress IN ('diproses', 'siap')`).run(id);
  if (!r.changes) throw new AppError('Status pesanan tidak bisa dilanjutkan', 409);
}

function periodStart(days, now) {
  if (![1, 7, 30].includes(days)) throw new AppError('Periode tidak valid');
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - days + 1).toISOString();
}

// Untuk dibuka di Excel/Google Sheets. Pemisah ";" mengikuti Excel berbahasa Indonesia.
function reportCsv(db, days, now = new Date()) {
  const orders = db.prepare("SELECT * FROM orders WHERE status = 'lunas' AND created_at >= ? ORDER BY id").all(periodStart(days, now));
  const cell = value => {
    let s = String(value ?? '');
    // Teks dari pembeli tidak boleh dibaca spreadsheet sebagai rumus.
    if (typeof value === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return `"${s.replaceAll('"', '""')}"`;
  };
  const rows = [['No', 'Waktu', 'Sumber', 'Metode', 'Kasir', 'Pelanggan', 'Barang', 'Voucher', 'Diskon', 'Ongkir', 'Total'],
    ...orders.map(o => withItems(db, o)).map(o => [o.id, new Date(o.created_at).toLocaleString('sv-SE'), o.source, o.method,
      o.cashier, o.customer, o.items.map(i => `${i.name} x ${i.qty}`).join(', '), o.voucher, o.discount, o.shipping, o.total])];
  return '\ufeff' + rows.map(r => r.map(cell).join(';')).join('\r\n') + '\r\n';
}

const openShift = (db, cashier) => db.prepare('SELECT * FROM shifts WHERE cashier = ? AND closed_at IS NULL').get(cashier);

// Uang yang seharusnya ada di laci = modal awal + penjualan tunai selama kas dibuka.
function shiftSummary(db, shift) {
  const sales = db.prepare(`SELECT COUNT(*) AS count,
    COALESCE(SUM(CASE WHEN method = 'tunai' THEN total END), 0) AS cash,
    COALESCE(SUM(CASE WHEN method <> 'tunai' THEN total END), 0) AS noncash
    FROM orders WHERE shift_id = ? AND status = 'lunas'`).get(shift.id);
  return { ...shift, ...sales, expected: shift.opening_cash + sales.cash };
}

function startShift(db, cashier, opening) {
  int(opening, 'Modal awal');
  tx(db, () => {
    if (openShift(db, cashier)) throw new AppError('Kas sudah dibuka', 409);
    db.prepare('INSERT INTO shifts (cashier, opened_at, opening_cash) VALUES (?, ?, ?)').run(cashier, new Date().toISOString(), opening);
  });
}

function closeShift(db, cashier, data) {
  const closing = int(data.closing, 'Uang di laci');
  const note = typeof data.note === 'string' && data.note.trim() ? text(data.note, 'Catatan', 200) : '';
  tx(db, () => {
    const shift = openShift(db, cashier);
    if (!shift) throw new AppError('Kas belum dibuka', 409);
    db.prepare('UPDATE shifts SET closed_at = ?, closing_cash = ?, expected_cash = ?, note = ? WHERE id = ?')
      .run(new Date().toISOString(), closing, shiftSummary(db, shift).expected, note, shift.id);
  });
}

const openShifts = db => db.prepare('SELECT * FROM shifts WHERE closed_at IS NULL ORDER BY id').all().map(s => shiftSummary(db, s));

// cashier = null berarti semua kasir (admin).
const listShifts = (db, cashier) => db.prepare('SELECT * FROM shifts WHERE (? IS NULL OR cashier = ?) AND closed_at IS NOT NULL ORDER BY id DESC LIMIT 15')
  .all(cashier, cashier).map(s => shiftSummary(db, s));

function report(db, days, now = new Date()) {
  const since = periodStart(days, now);
  const where = "status = 'lunas' AND created_at >= ?";
  const all = sql => db.prepare(sql).all(since);
  const summary = db.prepare(`SELECT COUNT(*) AS count, COALESCE(SUM(total), 0) AS revenue,
    COALESCE(SUM(discount), 0) AS discount, COALESCE(SUM(shipping), 0) AS shipping FROM orders WHERE ${where}`).get(since);
  return {
    ...summary,
    daily: all(`SELECT date(created_at, 'localtime') AS day, SUM(total) AS revenue FROM orders WHERE ${where} GROUP BY day ORDER BY day`),
    methods: all(`SELECT method, SUM(total) AS revenue FROM orders WHERE ${where} GROUP BY method ORDER BY revenue DESC`),
    top: all(`SELECT i.name, SUM(i.qty) AS qty FROM order_items i JOIN orders o ON o.id = i.order_id
      WHERE ${where} GROUP BY i.name ORDER BY qty DESC, i.name LIMIT 5`),
    low: db.prepare(`SELECT v.sku, p.name, v.stock FROM variants v JOIN products p ON p.id = v.product_id
      WHERE v.stock <= 3 ORDER BY v.stock, v.sku LIMIT 20`).all(),
  };
}

const scrypt = (password, salt) => require('node:crypto').scryptSync(String(password), salt, 32);

function addUser(db, data) {
  const username = text(data.username, 'Nama pengguna', 30).toLowerCase();
  if (username === 'admin' || db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) throw new AppError('Nama pengguna sudah dipakai');
  if (typeof data.password !== 'string' || data.password.length < 8 || data.password.length > 100) throw new AppError('Password minimal 8 karakter');
  const salt = require('node:crypto').randomBytes(16);
  db.prepare('INSERT INTO users (username, salt, hash) VALUES (?, ?, ?)').run(username, salt, scrypt(data.password, salt));
}

function checkUser(db, username, password) {
  const u = db.prepare('SELECT * FROM users WHERE username = ? AND active = 1').get(String(username));
  return !!u && require('node:crypto').timingSafeEqual(scrypt(password, u.salt), Buffer.from(u.hash));
}

const listUsers = db => db.prepare('SELECT id, username, active FROM users ORDER BY username').all();

function toggleUser(db, id) {
  const u = db.prepare('UPDATE users SET active = 1 - active WHERE id = ? RETURNING username, active').get(int(id, 'Pengguna', 1));
  if (!u) throw new AppError('Pengguna tidak ditemukan', 404);
  return u;
}

function seed(db) {
  if (db.prepare('SELECT 1 FROM products').get()) return;
  const make = (name, price, code, colors, gender, category, { sizes = ['S', 'M', 'L'], size_chart = '' } = {}) => addProduct(db, {
    name, price, gender, category, size_chart, description: `${name}. Contoh produk, ganti dengan produkmu sendiri.`,
    variants: colors.flatMap(color => sizes.map((size, i) => ({
      sku: `${code}-${color.slice(0, 3)}-${i + 1}`, size, color, stock: 10,
    }))),
  });
  const one = ['All Size'];
  const table = (...rows) => rows.join('\n');
  const atasan = 'Ukuran; Lingkar dada (cm); Panjang (cm)';
  const bawahan = 'Ukuran; Lingkar pinggang (cm); Panjang (cm)';
  make('Kaos Polos', 75000, 'KAOS', ['Hitam', 'Putih'], 'pria', 'Baju', { size_chart: table(atasan, 'S; 96; 68', 'M; 100; 70', 'L; 104; 72') });
  make('Celana Chino', 210000, 'CHNO', ['Krem', 'Navy'], 'pria', 'Celana', { size_chart: table(bawahan, 'S; 76; 98', 'M; 80; 100', 'L; 84; 102') });
  make('Topi Baseball', 65000, 'TOPI', ['Hitam', 'Navy'], 'pria', 'Aksesoris', { sizes: one });
  make('Blus Katun', 145000, 'BLUS', ['Putih', 'Pink'], 'wanita', 'Baju', { size_chart: table(atasan, 'S; 92; 64', 'M; 96; 66', 'L; 100; 68') });
  make('Hijab Segi Empat', 55000, 'HJB', ['Hitam', 'Krem', 'Coklat'], 'wanita', 'Hijab', { sizes: one, size_chart: table('Ukuran; Panjang (cm); Lebar (cm)', 'All Size; 110; 110') });
  make('Celana Kulot', 165000, 'KLT', ['Hitam', 'Krem'], 'wanita', 'Celana', { size_chart: table(bawahan, 'S; 66; 88', 'M; 70; 89', 'L; 74; 90') });
  make('Rok Plisket', 135000, 'ROK', ['Navy', 'Coklat'], 'wanita', 'Rok', { size_chart: table(bawahan, 'S; 64; 90', 'M; 68; 91', 'L; 72; 92') });
  make('Tas Selempang', 120000, 'TAS', ['Hitam', 'Coklat'], 'wanita', 'Aksesoris', { sizes: one });
}

module.exports = { AppError, openDb, listProducts, addColor, addSize, addPhoto, removePhoto, mainPhoto, getPhoto, addVoucher, listVouchers, toggleVoucher, listPromos, checkVoucher, addProduct, adjustStock, createOrder, getOrder, getOrderByToken, listOrders, settleOrder, expireOrders, seed, updateProduct, advanceOrder, report, addUser, checkUser, listUsers, toggleUser, reportCsv, openShift, shiftSummary, startShift, closeShift, openShifts, listShifts };
