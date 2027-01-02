const { DatabaseSync } = require('node:sqlite');

class AppError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

const HOLD_HOURS = 24;
const PROOF_HOLD_HOURS = 72; // pembeli sudah kirim bukti: beri kasir waktu lebih untuk mengecek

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
    -- Tanpa foreign key: riwayat tetap ada walau variannya sudah dihapus.
    CREATE TABLE IF NOT EXISTS stock_log (
      id INTEGER PRIMARY KEY,
      product_id INTEGER NOT NULL,
      label TEXT NOT NULL,
      sku TEXT NOT NULL,
      delta INTEGER NOT NULL,
      after INTEGER NOT NULL,
      reason TEXT NOT NULL,
      order_id INTEGER,
      user TEXT NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS payment_proofs (
      order_id INTEGER PRIMARY KEY REFERENCES orders(id),
      data BLOB NOT NULL
    );
    -- Retur dan tukar barang. Total pesanan asli tidak diubah.
    CREATE TABLE IF NOT EXISTS returns (
      id INTEGER PRIMARY KEY,
      order_id INTEGER NOT NULL REFERENCES orders(id),
      kind TEXT NOT NULL,            -- retur | tukar
      name TEXT NOT NULL,
      new_name TEXT,
      qty INTEGER NOT NULL CHECK (qty > 0),
      amount INTEGER NOT NULL DEFAULT 0,   -- uang yang dikembalikan
      cost INTEGER,
      restock INTEGER NOT NULL,
      method TEXT,                   -- tunai | transfer
      shift_id INTEGER,
      reason TEXT NOT NULL,
      user TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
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
  add('products', 'hidden', 'INTEGER NOT NULL DEFAULT 0');
  add('variants', 'deleted', 'INTEGER NOT NULL DEFAULT 0'); // varian yang sudah pernah terjual hanya ditandai
  add('orders', 'voided_at', 'TEXT');
  add('orders', 'voided_by', 'TEXT');
  add('orders', 'void_reason', 'TEXT');
  add('orders', 'voided_after_close', 'INTEGER NOT NULL DEFAULT 0');
  add('orders', 'refund_shift_id', 'INTEGER'); // kas yang mengeluarkan uang pengembalian
  add('orders', 'proof_at', 'TEXT');
  add('products', 'cost', 'INTEGER NOT NULL DEFAULT 0'); // harga modal, 0 = belum diisi
  add('order_items', 'cost', 'INTEGER');                 // harga modal saat terjual, NULL = tidak diketahui
  add('order_items', 'returned', 'INTEGER NOT NULL DEFAULT 0');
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

// Dipanggil sesudah stok berubah, di dalam transaksi yang sama.
function logStock(db, variantId, delta, reason, { user = 'sistem', orderId = null, note = '' } = {}) {
  if (!delta) return;
  db.prepare(`INSERT INTO stock_log (product_id, label, sku, delta, after, reason, order_id, user, note, at)
    SELECT v.product_id, p.name || ' (' || v.size || ', ' || v.color || ')', v.sku, ?, v.stock, ?, ?, ?, ?, ?
    FROM variants v JOIN products p ON p.id = v.product_id WHERE v.id = ?`)
    .run(delta, reason, orderId, user, note, new Date().toISOString(), variantId);
}

const stockHistory = (db, productId = null) => db.prepare('SELECT * FROM stock_log WHERE (? IS NULL OR product_id = ?) ORDER BY id DESC LIMIT 200')
  .all(productId, productId);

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

// Harga modal hanya diubah bila dikirim.
function setCost(db, id, cost) {
  if (cost !== undefined) db.prepare('UPDATE products SET cost = ? WHERE id = ?').run(int(cost, 'Harga modal'), id);
}

function updateProduct(db, data) {
  const fields = productFields(data);
  const id = int(data.id, 'Produk', 1);
  tx(db, () => {
    const r = db.prepare('UPDATE products SET name = ?, price = ?, category = ?, description = ?, gender = ?, size_chart = ? WHERE id = ?')
      .run(...fields, id);
    if (!r.changes) throw new AppError('Produk tidak ditemukan', 404);
    setCost(db, id, data.cost);
  });
}

// all = true untuk kasir/admin: produk yang disembunyikan ikut dimuat.
function listProducts(db, { all = false, cost = false } = {}) {
  const variants = db.prepare('SELECT * FROM variants WHERE deleted = 0 ORDER BY id').all();
  const photos = db.prepare('SELECT id, product_id FROM product_photos ORDER BY position, id').all();
  return db.prepare('SELECT * FROM products WHERE ? OR hidden = 0 ORDER BY id').all(all ? 1 : 0).map(p => {
    const ids = photos.filter(f => f.product_id === p.id).map(f => f.id);
    if (!cost) delete p.cost; // harga modal hanya untuk admin
    return { ...p, photo: ids[0] ?? null, photos: ids, variants: variants.filter(v => v.product_id === p.id) };
  });
}

const MAX_PHOTO = 500_000;
const MAX_PHOTOS = 5;

function jpeg(dataUrl) {
  const match = /^data:image\/jpeg;base64,([A-Za-z0-9+/]+={0,2})$/.exec(typeof dataUrl === 'string' ? dataUrl : '');
  const data = match && Buffer.from(match[1], 'base64');
  if (!data || data.length < 4 || data.length > MAX_PHOTO || data.readUInt16BE(0) !== 0xffd8) throw new AppError('Foto harus JPEG, maksimal 500 KB');
  return data;
}

// foto = data URL JPEG (sudah diperkecil di browser). Foto pertama jadi foto utama.
function addPhoto(db, productId, dataUrl) {
  int(productId, 'Produk', 1);
  const data = jpeg(dataUrl);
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

function addProduct(db, data, user) {
  const fields = productFields(data);
  if (!Array.isArray(data.variants) || !data.variants.length) throw new AppError('Minimal 1 varian');
  return tx(db, () => {
    const id = Number(db.prepare('INSERT INTO products (name, price, category, description, gender, size_chart) VALUES (?, ?, ?, ?, ?, ?)').run(...fields).lastInsertRowid);
    setCost(db, id, data.cost);
    const insert = db.prepare('INSERT INTO variants (product_id, sku, size, color, stock) VALUES (?, ?, ?, ?, ?)');
    for (const v of data.variants) {
      const sku = text(v?.sku, 'SKU', 40).toUpperCase();
      if (db.prepare('SELECT 1 FROM variants WHERE sku = ?').get(sku)) throw new AppError(`SKU ${sku} sudah dipakai`);
      const variantId = insert.run(id, sku, text(v.size, 'Ukuran', 20), text(v.color, 'Warna', 30), int(v.stock, 'Stok')).lastInsertRowid;
      logStock(db, variantId, v.stock, 'stok awal', { user });
    }
    return { id };
  });
}

// Warna baru untuk produk yang sudah ada: satu varian untuk tiap ukuran produk itu.
function addColor(db, data, user) {
  const productId = int(data.productId, 'Produk', 1);
  const name = text(data.color, 'Nama warna', 30);
  const color = name[0].toUpperCase() + name.slice(1);
  const hex = data.hex || '';
  if (hex && !/^#[0-9a-f]{6}$/i.test(hex)) throw new AppError('Warna bulatan tidak valid');
  return tx(db, () => {
    const variants = db.prepare('SELECT size, color FROM variants WHERE product_id = ? AND deleted = 0 ORDER BY id').all(productId);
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
      logStock(db, insert.run(productId, sku, size, color, stock, hex).lastInsertRowid, stock, 'stok awal', { user });
      return sku;
    }) };
  });
}

// Ukuran baru untuk produk yang sudah ada: satu varian untuk tiap warna produk itu.
function addSize(db, data, user) {
  const productId = int(data.productId, 'Produk', 1);
  const name = text(data.size, 'Ukuran', 20);
  // Ukuran pendek (xl, xxl) ditulis kapital, selain itu cukup huruf awalnya.
  const size = name.length <= 4 ? name.toUpperCase() : name[0].toUpperCase() + name.slice(1);
  return tx(db, () => {
    const variants = db.prepare('SELECT size, color, hex FROM variants WHERE product_id = ? AND deleted = 0 ORDER BY id').all(productId);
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
      logStock(db, insert.run(productId, sku, size, color, stock, hex).lastInsertRowid, stock, 'stok awal', { user });
      return sku;
    }) };
  });
}

function adjustStock(db, variantId, delta, { user, note } = {}) {
  int(variantId, 'Varian', 1);
  int(delta, 'Jumlah', -100000, 100000);
  const catatan = optional(note, 'Catatan', 200);
  tx(db, () => {
    const r = db.prepare('UPDATE variants SET stock = stock + ? WHERE id = ? AND deleted = 0 AND stock + ? >= 0').run(delta, variantId, delta);
    if (!r.changes) throw new AppError('Stok tidak boleh minus atau varian tidak ada');
    logStock(db, variantId, delta, 'penyesuaian', { user, note: catatan });
  });
}

function toggleHidden(db, id) {
  if (!db.prepare('UPDATE products SET hidden = 1 - hidden WHERE id = ?').run(int(id, 'Produk', 1)).changes) throw new AppError('Produk tidak ditemukan', 404);
}

// Perbaiki nama warna atau ukuran pada semua varian produk yang memakainya.
function renameOption(db, data) {
  const productId = int(data.productId, 'Produk', 1);
  const column = { color: 'color', size: 'size' }[data.kind];
  if (!column) throw new AppError('Jenis tidak valid');
  const label = column === 'color' ? 'Warna' : 'Ukuran';
  const raw = text(data.to, label, column === 'color' ? 30 : 20);
  const to = column === 'size' && raw.length <= 4 ? raw.toUpperCase() : raw[0].toUpperCase() + raw.slice(1);
  const hex = column === 'color' ? data.hex || '' : '';
  if (hex && !/^#[0-9a-f]{6}$/i.test(hex)) throw new AppError('Warna bulatan tidak valid');
  tx(db, () => {
    const variants = db.prepare('SELECT size, color FROM variants WHERE product_id = ? AND deleted = 0').all(productId);
    if (!variants.some(v => v[column] === data.from)) throw new AppError(`${label} tidak ditemukan`, 404);
    if (variants.some(v => v[column] !== data.from && v[column].toLowerCase() === to.toLowerCase())) throw new AppError(`${label} ${to} sudah ada di produk ini`, 409);
    db.prepare(`UPDATE variants SET ${column} = ?, hex = CASE WHEN ? = '' THEN hex ELSE ? END WHERE product_id = ? AND ${column} = ? AND deleted = 0`)
      .run(to, hex, hex, productId, data.from);
  });
}

function updateSku(db, data) {
  const id = int(data.variantId, 'Varian', 1);
  const sku = text(data.sku, 'SKU', 40).toUpperCase();
  if (db.prepare('SELECT 1 FROM variants WHERE sku = ? AND id <> ?').get(sku, id)) throw new AppError(`SKU ${sku} sudah dipakai`, 409);
  if (!db.prepare('UPDATE variants SET sku = ? WHERE id = ? AND deleted = 0').run(sku, id).changes) throw new AppError('Varian tidak ditemukan', 404);
}

function deleteVariant(db, variantId, user) {
  const id = int(variantId, 'Varian', 1);
  tx(db, () => {
    const v = db.prepare('SELECT product_id, stock FROM variants WHERE id = ? AND deleted = 0').get(id);
    if (!v) throw new AppError('Varian tidak ditemukan', 404);
    if (db.prepare('SELECT COUNT(*) AS n FROM variants WHERE product_id = ? AND deleted = 0').get(v.product_id).n === 1) {
      throw new AppError('Ini varian terakhir. Sembunyikan saja produknya.', 409);
    }
    // Dicatat sebelum dihapus, selagi nama dan SKU-nya masih ada.
    db.prepare('UPDATE variants SET stock = 0 WHERE id = ?').run(id);
    logStock(db, id, -v.stock, 'varian dihapus', { user });
    // Riwayat penjualan tetap merujuk varian lama, jadi yang pernah terjual tidak dihapus dari database.
    if (db.prepare('SELECT 1 FROM order_items WHERE variant_id = ?').get(id)) {
      db.prepare("UPDATE variants SET deleted = 1, stock = 0, sku = sku || '~' || id WHERE id = ?").run(id);
    } else db.prepare('DELETE FROM variants WHERE id = ?').run(id);
  });
}

// Batas diskon manual kasir, dalam persen dari harga barang.
const discountLimit = db => Number(db.prepare("SELECT value FROM settings WHERE key = 'diskon_kasir'").get()?.value ?? 10);
function setDiscountLimit(db, value) {
  db.prepare("INSERT INTO settings (key, value) VALUES ('diskon_kasir', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .run(String(int(value, 'Batas diskon', 0, 100)));
}

const phoneKey = value => String(value || '').replace(/\D/g, '').replace(/^0/, '62');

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
  const find = db.prepare('SELECT p.price FROM variants v JOIN products p ON p.id = v.product_id WHERE v.id = ? AND v.deleted = 0 AND p.hidden = 0');
  const total = data.items.reduce((sum, item) => {
    const v = find.get(int(item?.variantId, 'Varian', 1));
    if (!v) throw new AppError('Produk tidak ditemukan');
    return sum + v.price * int(item.qty, 'Jumlah', 1, 1000);
  }, 0);
  const { code, discount } = useVoucher(db, data.code, total);
  return { code, discount };
}

function createOrder(db, data, source, { ongkir = 0, cashier = null, maxDiscountPct = 100, maxPcs = 12, maxPending = 2 } = {}) {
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

  // Pesanan belum dibayar mengunci stok, jadi jumlahnya dibatasi.
  if (online) {
    if (!/^\d{8,15}$/.test(phoneKey(phone))) throw new AppError('No. HP tidak valid');
    const pcs = data.items.reduce((n, i) => n + (Number(i?.qty) || 0), 0);
    if (pcs > maxPcs) throw new AppError(`Maksimal ${maxPcs} barang per pesanan online. Untuk jumlah besar, hubungi toko.`);
  }

  return tx(db, () => {
    if (online) {
      const waiting = db.prepare("SELECT phone FROM orders WHERE status = 'menunggu'").all().filter(o => phoneKey(o.phone) === phoneKey(phone));
      if (waiting.length >= maxPending) throw new AppError(`Masih ada ${waiting.length} pesanan belum dibayar untuk nomor ini. Selesaikan dulu pembayarannya.`, 429);
    }
    const find = db.prepare(`SELECT v.*, p.name, p.price, p.cost FROM variants v JOIN products p ON p.id = v.product_id WHERE v.id = ? AND v.deleted = 0 AND p.hidden = 0`);
    const take = db.prepare('UPDATE variants SET stock = stock - ? WHERE id = ? AND stock >= ?');
    let total = 0;
    const lines = data.items.map(item => {
      const qty = int(item?.qty, 'Jumlah', 1, 1000);
      const v = find.get(int(item?.variantId, 'Varian', 1));
      if (!v) throw new AppError('Produk tidak ditemukan');
      const name = `${v.name} (${v.size}, ${v.color})`;
      if (!take.run(qty, v.id, qty).changes) throw new AppError(`Stok ${name} tidak cukup`, 409);
      total += v.price * qty; // harga selalu dari server, bukan dari browser
      return [v.id, name, v.price, qty, v.cost || null];
    });

    // Potongan = voucher + diskon manual dari kasir.
    const voucher = voucherCode(data.voucher) ? useVoucher(db, data.voucher, total) : null;
    const cut = voucher?.discount ?? 0;
    const manual = online ? 0 : int(data.discount ?? 0, 'Diskon', 0, total - cut);
    const allowed = Math.floor(total * maxDiscountPct / 100);
    if (manual > allowed) throw new AppError(`Diskon manual kasir maksimal ${maxDiscountPct}% (Rp${allowed.toLocaleString('id-ID')}). Minta admin untuk diskon lebih besar.`, 403);
    const discount = cut + manual;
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
    const insert = db.prepare('INSERT INTO order_items (order_id, variant_id, name, price, qty, cost) VALUES (?, ?, ?, ?, ?, ?)');
    for (const line of lines) insert.run(id, ...line);
    // Varian yang sama bisa muncul dua baris; dijumlahkan supaya sisa stok di riwayat tepat.
    const sold = new Map();
    for (const [variantId, , , qty] of lines) sold.set(variantId, (sold.get(variantId) || 0) + qty);
    for (const [variantId, qty] of sold) {
      logStock(db, variantId, -qty, online ? 'pesanan online' : 'terjual', { user: cashier ?? (online ? 'pembeli' : 'sistem'), orderId: id });
    }
    return { id, token, total };
  });
}

function withItems(db, order) {
  if (!order) return null;
  return {
    ...order,
    expires_at: order.status === 'menunggu'
      ? new Date(Date.parse(order.created_at) + (order.proof_at ? PROOF_HOLD_HOURS : HOLD_HOURS) * 3600e3).toISOString() : null,
    // Harga modal sengaja tidak ikut: data ini juga dibaca pembeli.
    items: db.prepare(`SELECT i.rowid AS id, i.variant_id, v.product_id, i.name, i.price, i.qty, i.returned
      FROM order_items i LEFT JOIN variants v ON v.id = i.variant_id WHERE i.order_id = ?`).all(order.id),
    returns: db.prepare('SELECT kind, name, new_name, qty, amount, method, reason, created_at FROM returns WHERE order_id = ? ORDER BY id').all(order.id),
  };
}

const getOrder = (db, id) => withItems(db, db.prepare('SELECT * FROM orders WHERE id = ?').get(id));
const getOrderByToken = (db, token) => withItems(db, db.prepare('SELECT * FROM orders WHERE token = ?').get(token));
// Yang masih perlu ditangani selalu ikut, ditambah 100 transaksi terbaru.
const listOrders = db => db.prepare(`SELECT * FROM orders WHERE status = 'menunggu' OR (status = 'lunas' AND progress IN ('diproses', 'siap'))
  OR id IN (SELECT id FROM orders ORDER BY id DESC LIMIT 100) ORDER BY id DESC`).all().map(o => withItems(db, o));

function release(db, id, reason = 'pesanan dibatalkan', user) {
  const items = db.prepare('SELECT variant_id, qty FROM order_items WHERE order_id = ?').all(id);
  const back = db.prepare('UPDATE variants SET stock = stock + ? WHERE id = ?');
  for (const i of items) {
    back.run(i.qty, i.variant_id);
    logStock(db, i.variant_id, i.qty, reason, { user, orderId: id });
  }
  db.prepare("UPDATE orders SET status = 'batal' WHERE id = ?").run(id);
  db.prepare('DELETE FROM payment_proofs WHERE order_id = ?').run(id);
  // Pesanan batal mengembalikan kuota voucher.
  db.prepare('UPDATE vouchers SET used = used - 1 WHERE code = (SELECT voucher FROM orders WHERE id = ?) AND used > 0').run(id);
}

// Membatalkan penjualan yang sudah lunas (salah input atau refund).
function voidOrder(db, id, data, user) {
  const reason = text(data.reason, 'Alasan', 200);
  return tx(db, () => {
    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
    if (!order) throw new AppError('Pesanan tidak ditemukan', 404);
    if (order.status !== 'lunas') throw new AppError('Hanya penjualan lunas yang bisa dibatalkan di sini', 409);
    // Membatalkan pesanan yang sudah diretur akan mengembalikan uang dua kali.
    if (db.prepare("SELECT 1 FROM returns WHERE order_id = ? AND kind = 'retur'").get(id)) {
      throw new AppError('Pesanan ini sudah ada returnya. Retur saja sisa barangnya.', 409);
    }
    if (data.restock !== false) {
      const back = db.prepare('UPDATE variants SET stock = stock + ? WHERE id = ? AND deleted = 0');
      for (const i of db.prepare('SELECT variant_id, qty FROM order_items WHERE order_id = ?').all(id)) {
        if (back.run(i.qty, i.variant_id).changes) logStock(db, i.variant_id, i.qty, 'penjualan dibatalkan', { user, orderId: id, note: reason });
      }
    }
    db.prepare('UPDATE vouchers SET used = used - 1 WHERE code = ? AND used > 0').run(order.voucher);
    // Uang tunai dari kas yang sudah ditutup dikembalikan dari kas yang sedang dipakai admin.
    const afterClose = !!db.prepare('SELECT 1 FROM shifts WHERE id = ? AND closed_at IS NOT NULL').get(order.shift_id);
    const closed = order.method === 'tunai' && afterClose;
    const drawer = closed ? openShift(db, user) : null;
    db.prepare("UPDATE orders SET status = 'batal', progress = NULL, voided_at = ?, voided_by = ?, void_reason = ?, refund_shift_id = ?, voided_after_close = ? WHERE id = ?")
      .run(new Date().toISOString(), user, reason, drawer?.id ?? null, afterClose ? 1 : 0, id);
    return { untracked: !!closed && !drawer };
  });
}

// action: 'lunas' atau 'batal', hanya untuk pesanan yang masih menunggu.
function settleOrder(db, id, action, user) {
  if (!['lunas', 'batal'].includes(action)) throw new AppError('Aksi tidak valid');
  tx(db, () => {
    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
    if (!order) throw new AppError('Pesanan tidak ditemukan', 404);
    if (order.status !== 'menunggu') throw new AppError(`Pesanan sudah ${order.status}`, 409);
    if (action === 'batal') release(db, id, 'pesanan dibatalkan', user);
    else db.prepare("UPDATE orders SET status = 'lunas', paid = total, progress = 'diproses' WHERE id = ?").run(id);
  });
}

function expireOrders(db, now = Date.now()) {
  const limit = new Date(now - HOLD_HOURS * 3600e3).toISOString();
  tx(db, () => {
    const proofLimit = new Date(now - PROOF_HOLD_HOURS * 3600e3).toISOString();
    const old = db.prepare("SELECT id FROM orders WHERE status = 'menunggu' AND created_at < CASE WHEN proof_at IS NULL THEN ? ELSE ? END").all(limit, proofLimit);
    for (const o of old) release(db, o.id, 'pesanan kedaluwarsa');
  });
}

// Bukti bayar dari pembeli. Hanya membantu kasir; dana tetap harus dicek di mutasi rekening.
function saveProof(db, token, dataUrl) {
  const data = jpeg(dataUrl);
  tx(db, () => {
    const order = db.prepare('SELECT id, status FROM orders WHERE token = ?').get(token);
    if (!order) throw new AppError('Pesanan tidak ditemukan', 404);
    if (order.status !== 'menunggu') throw new AppError(`Pesanan sudah ${order.status}`, 409);
    db.prepare('INSERT INTO payment_proofs (order_id, data) VALUES (?, ?) ON CONFLICT(order_id) DO UPDATE SET data = excluded.data').run(order.id, data);
    db.prepare('UPDATE orders SET proof_at = ? WHERE id = ?').run(new Date().toISOString(), order.id);
  });
}
const getProof = (db, id) => db.prepare('SELECT data FROM payment_proofs WHERE order_id = ?').get(id)?.data;

// Retur (uang kembali) atau tukar ke ukuran/warna lain dari produk yang sama (harga tetap).
function returnItem(db, orderId, data, user) {
  if (!['retur', 'tukar'].includes(data.kind)) throw new AppError('Jenis tidak valid');
  const reason = text(data.reason, 'Alasan', 200);
  const restock = data.restock !== false;
  return tx(db, () => {
    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
    if (!order) throw new AppError('Pesanan tidak ditemukan', 404);
    if (order.status !== 'lunas') throw new AppError('Hanya penjualan lunas yang bisa diretur atau ditukar', 409);
    const line = db.prepare(`SELECT i.rowid AS id, i.*, v.product_id FROM order_items i JOIN variants v ON v.id = i.variant_id
      WHERE i.rowid = ? AND i.order_id = ?`).get(int(data.itemId, 'Barang', 1), orderId);
    if (!line) throw new AppError('Barang tidak ada di pesanan ini', 404);
    const qty = int(data.qty, 'Jumlah', 1, 1000);
    if (qty > line.qty - line.returned) throw new AppError(`Hanya ${line.qty - line.returned} barang yang bisa diproses`, 409);
    const note = { user, orderId, note: reason };
    const putBack = () => {
      if (restock && db.prepare('UPDATE variants SET stock = stock + ? WHERE id = ? AND deleted = 0').run(qty, line.variant_id).changes) {
        logStock(db, line.variant_id, qty, data.kind === 'retur' ? 'retur' : 'tukar (masuk)', note);
      }
    };

    let amount = 0;
    let method = null;
    let shift = null;
    let newName = null;
    if (data.kind === 'tukar') {
      const next = db.prepare(`SELECT v.*, p.name FROM variants v JOIN products p ON p.id = v.product_id WHERE v.id = ? AND v.deleted = 0`)
        .get(int(data.newVariantId, 'Varian pengganti', 1));
      if (!next || next.product_id !== line.product_id) throw new AppError('Pengganti harus ukuran atau warna lain dari produk yang sama');
      if (next.id === line.variant_id) throw new AppError('Pilih ukuran atau warna yang berbeda');
      newName = `${next.name} (${next.size}, ${next.color})`;
      if (!db.prepare('UPDATE variants SET stock = stock - ? WHERE id = ? AND stock >= ?').run(qty, next.id, qty).changes) {
        throw new AppError(`Stok ${newName} tidak cukup`, 409);
      }
      logStock(db, next.id, -qty, 'tukar (keluar)', note);
      putBack();
      // Isi pesanan mengikuti barang yang sekarang dipegang pembeli.
      if (line.qty === qty) db.prepare('DELETE FROM order_items WHERE rowid = ?').run(line.id);
      else db.prepare('UPDATE order_items SET qty = qty - ? WHERE rowid = ?').run(qty, line.id);
      const same = db.prepare('SELECT rowid AS id FROM order_items WHERE order_id = ? AND variant_id = ? AND price = ? AND cost IS ?')
        .get(orderId, next.id, line.price, line.cost);
      if (same) db.prepare('UPDATE order_items SET qty = qty + ? WHERE rowid = ?').run(qty, same.id);
      else db.prepare('INSERT INTO order_items (order_id, variant_id, name, price, qty, cost) VALUES (?, ?, ?, ?, ?, ?)')
        .run(orderId, next.id, newName, line.price, qty, line.cost);
    } else {
      method = data.method;
      if (!['tunai', 'transfer'].includes(method)) throw new AppError('Pilih cara pengembalian uang');
      // Diskon dibagi rata ke barang; ongkir tidak dikembalikan.
      const { gross } = db.prepare('SELECT SUM(price * qty) AS gross FROM order_items WHERE order_id = ?').get(orderId);
      const { done } = db.prepare('SELECT COALESCE(SUM(amount), 0) AS done FROM returns WHERE order_id = ?').get(orderId);
      const goods = order.total - order.shipping;
      const left = db.prepare('SELECT SUM(qty - returned) AS n FROM order_items WHERE order_id = ?').get(orderId).n;
      // Retur barang terakhir mengambil sisanya, supaya pembulatan tidak menyisakan rupiah.
      amount = qty === left ? goods - done : Math.min(goods - done, Math.round(line.price * qty * goods / gross));
      shift = method === 'tunai' ? openShift(db, user) : null;
      db.prepare('UPDATE order_items SET returned = returned + ? WHERE rowid = ?').run(qty, line.id);
      putBack();
      // Tidak ada lagi barang yang perlu dikirim.
      if (qty === left) db.prepare('UPDATE orders SET progress = NULL WHERE id = ?').run(orderId);
    }
    db.prepare(`INSERT INTO returns (order_id, kind, name, new_name, qty, amount, cost, restock, method, shift_id, reason, user, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(orderId, data.kind, line.name, newName, qty, amount, line.cost, restock ? 1 : 0, method, shift?.id ?? null, reason, user, new Date().toISOString());
    return { amount, untracked: method === 'tunai' && !shift };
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
      o.cashier, o.customer, o.items.map(i => `${i.name} x ${i.qty}`).join(', '), o.voucher, o.discount, o.shipping, o.total]),
    // Retur ditulis sebagai baris minus pada tanggal returnya.
    ...db.prepare("SELECT * FROM returns WHERE kind = 'retur' AND created_at >= ? ORDER BY id").all(periodStart(days, now))
      .map(r => [`R${r.order_id}`, new Date(r.created_at).toLocaleString('sv-SE'), 'retur', r.method, r.user, '', `${r.name} x ${r.qty}`, '', 0, 0, -r.amount])];
  return '\ufeff' + rows.map(r => r.map(cell).join(';')).join('\r\n') + '\r\n';
}

const openShift = (db, cashier) => db.prepare('SELECT * FROM shifts WHERE cashier = ? AND closed_at IS NULL').get(cashier);

// Uang yang seharusnya ada di laci = modal awal + penjualan tunai selama kas dibuka.
function shiftSummary(db, shift) {
  const sales = db.prepare(`SELECT COUNT(*) AS count,
    COALESCE(SUM(CASE WHEN method = 'tunai' THEN total END), 0) AS cash,
    COALESCE(SUM(CASE WHEN method <> 'tunai' THEN total END), 0) AS noncash
    FROM orders WHERE shift_id = ? AND (status = 'lunas' OR voided_after_close = 1)`)
    // Riwayat kas yang sudah ditutup tidak berubah oleh pembatalan sesudahnya.
    .get(shift.id);
  let { refunds } = db.prepare('SELECT COALESCE(SUM(total), 0) AS refunds FROM orders WHERE refund_shift_id = ?').get(shift.id);
  const { back } = db.prepare('SELECT COALESCE(SUM(amount), 0) AS back FROM returns WHERE shift_id = ?').get(shift.id);
  refunds += back;
  return { ...shift, ...sales, refunds, expected: shift.opening_cash + sales.cash - refunds };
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
  const returns = all(`SELECT name, amount, cost, qty, restock, date(created_at, 'localtime') AS day FROM returns WHERE kind = 'retur' AND created_at >= ?`);
  const daily = new Map(all(`SELECT date(created_at, 'localtime') AS day, SUM(total) AS revenue FROM orders WHERE ${where} GROUP BY day`).map(d => [d.day, d.revenue]));
  for (const r of returns) daily.set(r.day, (daily.get(r.day) || 0) - r.amount);
  const returned = returns.reduce((n, r) => n + r.amount, 0);
  return {
    ...summary,
    revenue: summary.revenue - returned,
    returned,
    profit: profit(db, since, returns),
    daily: [...daily].sort().map(([day, revenue]) => ({ day, revenue })),
    methods: all(`SELECT method, SUM(total) AS revenue FROM orders WHERE ${where} GROUP BY method ORDER BY revenue DESC`),
    top: all(`SELECT i.name, SUM(i.qty - i.returned) AS qty FROM order_items i JOIN orders o ON o.id = i.order_id
      WHERE ${where} GROUP BY i.name HAVING SUM(i.qty - i.returned) > 0 ORDER BY qty DESC, i.name LIMIT 5`),
    low: db.prepare(`SELECT v.sku, p.name, v.stock FROM variants v JOIN products p ON p.id = v.product_id
      WHERE v.stock <= 3 AND v.deleted = 0 AND p.hidden = 0 ORDER BY v.stock, v.sku LIMIT 20`).all(),
  };
}

// Laba kotor = penjualan barang (sesudah diskon, tanpa ongkir) dikurangi harga modal.
// Barang tanpa harga modal tidak dihitung, nilainya dilaporkan terpisah.
function profit(db, since, returns) {
  const rows = db.prepare(`SELECT o.id, o.discount, i.name, i.price, i.qty, i.cost FROM order_items i JOIN orders o ON o.id = i.order_id
    WHERE o.status = 'lunas' AND o.created_at >= ?`).all(since);
  const gross = new Map();
  for (const r of rows) gross.set(r.id, (gross.get(r.id) || 0) + r.price * r.qty);
  let sales = 0, cost = 0, unknown = 0;
  const byName = new Map();
  for (const r of rows) {
    const value = r.price * r.qty;
    const net = value - r.discount * value / gross.get(r.id);
    if (r.cost === null) { unknown += net; continue; }
    sales += net;
    cost += r.cost * r.qty;
    byName.set(r.name, (byName.get(r.name) || 0) + net - r.cost * r.qty);
  }
  for (const r of returns) {
    if (r.cost === null) { unknown -= r.amount; continue; }
    sales -= r.amount;
    if (r.restock) cost -= r.cost * r.qty; // barang rusak tidak kembali, modalnya hangus
    byName.set(r.name, (byName.get(r.name) || 0) - r.amount + (r.restock ? r.cost * r.qty : 0));
  }
  return {
    sales: Math.round(sales), cost, gross: Math.round(sales) - cost, unknown: Math.round(unknown),
    top: [...byName].filter(([, value]) => Math.round(value) !== 0).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([name, value]) => ({ name, profit: Math.round(value) })),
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

function setPassword(db, id, password) {
  if (typeof password !== 'string' || password.length < 8 || password.length > 100) throw new AppError('Password minimal 8 karakter');
  const salt = require('node:crypto').randomBytes(16);
  const u = db.prepare('UPDATE users SET salt = ?, hash = ? WHERE id = ? RETURNING username').get(salt, scrypt(password, salt), int(id, 'Pengguna', 1));
  if (!u) throw new AppError('Pengguna tidak ditemukan', 404);
  return u.username;
}

function changePassword(db, username, data) {
  if (!checkUser(db, username, data.old)) throw new AppError('Password lama salah', 403);
  setPassword(db, db.prepare('SELECT id FROM users WHERE username = ?').get(username).id, data.password);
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

module.exports = { AppError, openDb, saveProof, getProof, returnItem, stockHistory, listProducts, voidOrder, toggleHidden, renameOption, updateSku, deleteVariant, discountLimit, setDiscountLimit, setPassword, changePassword, addColor, addSize, addPhoto, removePhoto, mainPhoto, getPhoto, addVoucher, listVouchers, toggleVoucher, listPromos, checkVoucher, addProduct, adjustStock, createOrder, getOrder, getOrderByToken, listOrders, settleOrder, expireOrders, seed, updateProduct, advanceOrder, report, addUser, checkUser, listUsers, toggleUser, reportCsv, openShift, shiftSummary, startShift, closeShift, openShifts, listShifts };
