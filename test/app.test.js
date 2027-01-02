const test = require('node:test');
const assert = require('node:assert');
const store = require('../db');
const { createApp, waNumber } = require('../server');

function fresh() {
  const db = store.openDb(':memory:');
  store.seed(db);
  return db;
}
const stock = db => db.prepare('SELECT stock FROM variants WHERE id = 1').get().stock;
const online = (qty) => ({ method: 'qris', customer: 'A', phone: '081234567890', address: 'B', items: [{ variantId: 1, qty }] });

test('pesanan online mengurangi stok, batal mengembalikan', () => {
  const db = fresh();
  const { id } = store.createOrder(db, online(3), 'online');
  assert.equal(stock(db), 7);
  store.settleOrder(db, id, 'batal');
  assert.equal(stock(db), 10);
  assert.throws(() => store.settleOrder(db, id, 'batal'), /sudah batal/);
});

test('stok tidak cukup membatalkan seluruh transaksi', () => {
  const db = fresh();
  const data = { method: 'tunai', paid: 1e9, items: [{ variantId: 1, qty: 2 }, { variantId: 2, qty: 11 }] };
  assert.throws(() => store.createOrder(db, data, 'kasir'), /tidak cukup/);
  assert.equal(stock(db), 10);
});

test('uang kurang ditolak, harga dari server', () => {
  const db = fresh();
  assert.throws(() => store.createOrder(db, { method: 'tunai', paid: 100, items: [{ variantId: 1, qty: 1 }] }, 'kasir'), /kurang/);
  const { total } = store.createOrder(db, { ...online(2), items: [{ variantId: 1, qty: 2, price: 1 }] }, 'online');
  assert.equal(total, 150000);
});

test('pembeli online tidak bisa pilih tunai', () => {
  assert.throws(() => store.createOrder(fresh(), { ...online(1), method: 'tunai' }, 'online'), /Metode/);
});

test('pesanan kedaluwarsa melepas stok', () => {
  const db = fresh();
  store.createOrder(db, online(4), 'online');
  store.expireOrders(db, Date.now() + 25 * 3600e3);
  assert.equal(stock(db), 10);
});

test('foto: hanya JPEG, muncul di daftar produk', () => {
  const db = fresh();
  const jpeg = 'data:image/jpeg;base64,/9j/2Q==';
  assert.throws(() => store.addPhoto(db, 1, 'data:image/jpeg;base64,aGFsbw=='), /JPEG/);
  const ids = [1, 2, 3, 4, 5].map(() => store.addPhoto(db, 1, jpeg).id);
  assert.throws(() => store.addPhoto(db, 1, jpeg), /Maksimal 5/);
  assert.equal(store.getPhoto(db, ids[0]).length, 4);
  assert.deepEqual(store.listProducts(db)[0].photos, ids);
  store.mainPhoto(db, ids[2]);
  assert.equal(store.listProducts(db)[0].photo, ids[2]);
  store.removePhoto(db, ids[2]);
  assert.equal(store.listProducts(db)[0].photo, ids[0]);
  assert.ok(store.addPhoto(db, 1, jpeg).id > ids[4], 'nomor foto tidak dipakai ulang');
});

test('warna baru: satu varian per ukuran, SKU unik, ganda ditolak', () => {
  const db = fresh();
  const { skus } = store.addColor(db, { productId: 1, color: 'sage', hex: '#9caf88', stocks: { M: 4 } });
  assert.deepEqual(skus, ['P1-SAG-1', 'P1-SAG-2', 'P1-SAG-3']);
  const sage = store.listProducts(db)[0].variants.filter(v => v.color === 'Sage');
  assert.deepEqual(sage.map(v => [v.size, v.stock, v.hex]), [['S', 0, '#9caf88'], ['M', 4, '#9caf88'], ['L', 0, '#9caf88']]);
  assert.throws(() => store.addColor(db, { productId: 1, color: 'SAGE' }), /sudah ada/);
  assert.throws(() => store.addColor(db, { productId: 1, color: 'Abu', stocks: { S: -1 } }), /Stok/);
  assert.equal(store.listProducts(db)[0].variants.length, 9, 'gagal tidak menyisakan varian');
  assert.equal(store.addColor(db, { productId: 1, color: 'Sagu' }).skus[0], 'P1-SAG-1-2');
});

test('voucher: persen, batas, kuota kembali saat batal', () => {
  const db = fresh(); // Kaos Polos 75.000
  store.addVoucher(db, { code: 'hemat10', type: 'persen', value: 10, max_discount: 12000, min_total: 100000, quota: 1, public: true });
  assert.throws(() => store.addVoucher(db, { code: 'HEMAT10', type: 'nominal', value: 1 }), /sudah dipakai/);
  assert.throws(() => store.createOrder(db, { ...online(1), voucher: 'HEMAT10' }, 'online'), /minimal/);
  assert.equal(stock(db), 10);
  assert.deepEqual(store.checkVoucher(db, { code: ' hemat10 ', items: [{ variantId: 1, qty: 2 }] }), { code: 'HEMAT10', discount: 12000 });
  const { id, total } = store.createOrder(db, { ...online(2), voucher: 'hemat10', discount: 99999 }, 'online', { ongkir: 10000 });
  assert.equal(total, 148000); // diskon manual dari pembeli diabaikan, ongkir tidak dipotong
  assert.throws(() => store.createOrder(db, { ...online(2), voucher: 'HEMAT10' }, 'online'), /Kuota/);
  assert.equal(store.listPromos(db).length, 0);
  store.settleOrder(db, id, 'batal');
  assert.equal(store.listPromos(db).length, 1);
  assert.equal(store.listVouchers(db)[0].used, 0);
});

test('voucher: kedaluwarsa, nonaktif, dan gabung diskon kasir', () => {
  const db = fresh();
  store.addVoucher(db, { code: 'LAMA', type: 'nominal', value: 5000, expires: '2000-01-01' });
  store.addVoucher(db, { code: 'POTONG', type: 'nominal', value: 500000 });
  const sale = extra => store.createOrder(db, { method: 'qris', items: [{ variantId: 1, qty: 1 }], ...extra }, 'kasir');
  assert.throws(() => sale({ voucher: 'LAMA' }), /berakhir/);
  assert.throws(() => sale({ voucher: 'POTONG', discount: 1 }), /Diskon/);
  assert.equal(sale({ voucher: 'POTONG' }).total, 0);
  store.toggleVoucher(db, 2);
  assert.throws(() => sale({ voucher: 'POTONG' }), /tidak dikenal/);
  assert.equal(sale({ discount: 5000 }).total, 70000);
});

test('diskon, ongkir, progres, dan laporan', () => {
  const db = fresh();
  store.createOrder(db, { method: 'tunai', paid: 100000, discount: 5000, items: [{ variantId: 1, qty: 1 }] }, 'kasir', { cashier: 'sari' });
  assert.throws(() => store.createOrder(db, { method: 'tunai', paid: 0, discount: 999999, items: [{ variantId: 1, qty: 1 }] }, 'kasir'), /Diskon/);
  const { id, total } = store.createOrder(db, online(1), 'online', { ongkir: 10000 });
  assert.equal(total, 85000);
  assert.throws(() => store.advanceOrder(db, id), /tidak bisa/);
  store.settleOrder(db, id, 'lunas');
  store.advanceOrder(db, id);
  store.advanceOrder(db, id);
  assert.equal(store.getOrder(db, id).progress, 'selesai');
  const r = store.report(db, 1);
  assert.deepEqual([r.count, r.revenue, r.discount, r.shipping], [2, 155000, 5000, 10000]);
});

test('database versi lama dimutakhirkan tanpa kehilangan data', () => {
  const { DatabaseSync } = require('node:sqlite');
  const file = require('node:path').join(require('node:fs').mkdtempSync(require('node:os').tmpdir() + '/toko-'), 'lama.db');
  const old = new DatabaseSync(file);
  old.exec("CREATE TABLE products (id INTEGER PRIMARY KEY, name TEXT NOT NULL, price INTEGER NOT NULL); INSERT INTO products VALUES (1, 'Lama', 1000)");
  old.close();
  const [p] = store.listProducts(store.openDb(file));
  assert.deepEqual([p.name, p.category, p.size_chart, p.photos], ['Lama', 'Lainnya', '', []]);
});

test('foto lama (satu per produk) dipindahkan ke galeri', () => {
  const { DatabaseSync } = require('node:sqlite');
  const file = require('node:path').join(require('node:fs').mkdtempSync(require('node:os').tmpdir() + '/toko-'), 'foto.db');
  const old = new DatabaseSync(file);
  old.exec(`CREATE TABLE products (id INTEGER PRIMARY KEY, name TEXT NOT NULL, price INTEGER NOT NULL);
    INSERT INTO products VALUES (1, 'Lama', 1000);
    CREATE TABLE photos (product_id INTEGER PRIMARY KEY, data BLOB NOT NULL, version INTEGER NOT NULL);
    INSERT INTO photos VALUES (1, x'ffd8ffd9', 123)`);
  old.close();
  store.openDb(file).close();
  const db = store.openDb(file); // dibuka dua kali: tidak boleh tergandakan
  const [p] = store.listProducts(db);
  assert.equal(p.photos.length, 1);
  assert.equal(store.getPhoto(db, p.photo).length, 4);
});

test('HTTP: akun kasir tidak bisa akses menu admin', async t => {
  const server = createApp({ db: fresh(), password: 'rahasia123', shop: { name: 'T', bank: '-', ongkir: 0 } });
  await new Promise(r => server.listen(0, r));
  t.after(() => server.close());
  const base = `http://localhost:${server.address().port}`;
  const post = (url, data, cookie = '') => fetch(base + url, { method: 'POST', headers: { 'Content-Type': 'application/json', cookie }, body: JSON.stringify(data) });
  const login = async (username, password) => (await post('/api/login', { username, password })).headers.get('set-cookie')?.split(';')[0];

  const admin = await login('admin', 'rahasia123');
  assert.equal((await post('/api/admin/pengguna', { username: 'Sari', password: 'kasir12345' }, admin)).status, 200);
  const cashier = await login('sari', 'kasir12345');
  assert.equal((await fetch(base + '/api/admin/laporan/7', { headers: { cookie: cashier } })).status, 403);
  assert.equal((await post('/api/admin/stok', { variantId: 1, delta: 5 }, cashier)).status, 403);
  await post('/api/admin/pengguna/ubah', { id: 1 }, admin);
  assert.equal((await fetch(base + '/api/kasir/pesanan', { headers: { cookie: cashier } })).status, 401);
});

test('HTTP: kasir butuh login, path traversal ditolak', async t => {
  const server = createApp({ db: fresh(), password: 'rahasia123', shop: { name: 'T', bank: '-' } });
  await new Promise(r => server.listen(0, r));
  t.after(() => server.close());
  const base = `http://localhost:${server.address().port}`;
  const post = (url, data, cookie = '') => fetch(base + url, { method: 'POST', headers: { 'Content-Type': 'application/json', cookie }, body: JSON.stringify(data) });

  assert.equal((await fetch(base + '/api/kasir/pesanan')).status, 401);
  assert.equal((await post('/api/login', { password: 'salah' })).status, 401);
  const login = await post('/api/login', { password: 'rahasia123' });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const sale = await post('/api/kasir/jual', { method: 'tunai', paid: 100000, items: [{ variantId: 1, qty: 1 }] }, cookie);
  assert.equal((await sale.json()).status, 'lunas');
  assert.equal((await fetch(base + '/..%2fserver.js')).status, 404);
  for (const page of ['/', '/kasir', '/pesanan', '/common.js', '/toko.js', '/kasir.js']) {
    assert.equal((await fetch(base + page)).status, 200, page);
  }
});

test('panduan ukuran dirapikan, yang tidak lengkap ditolak', () => {
  const db = fresh();
  const base = { id: 1, name: 'Kaos Polos', price: 75000, category: 'Baju', gender: 'pria' };
  store.updateProduct(db, { ...base, size_chart: 'Ukuran|Lebar (cm)\r\nS|48,5\n\nM|50' });
  assert.equal(store.listProducts(db)[0].size_chart, 'Ukuran; Lebar (cm)\nS; 48,5\nM; 50');
  assert.throws(() => store.updateProduct(db, { ...base, size_chart: 'Ukuran; Lebar\nS' }), /Panduan ukuran/);
  assert.throws(() => store.updateProduct(db, { ...base, size_chart: 'Ukuran; Lebar' }), /Panduan ukuran/);
  store.updateProduct(db, base);
  assert.equal(store.listProducts(db)[0].size_chart, '');
});

test('kas: modal awal + penjualan tunai, selisih tercatat', () => {
  const db = fresh();
  const sale = method => store.createOrder(db, { method, paid: 100000, items: [{ variantId: 1, qty: 1 }] }, 'kasir', { cashier: 'sari' });
  sale('tunai'); // sebelum kas dibuka, tidak ikut dihitung
  assert.throws(() => store.closeShift(db, 'sari', { closing: 0 }), /belum dibuka/);
  store.startShift(db, 'sari', 200000);
  assert.throws(() => store.startShift(db, 'sari', 0), /sudah dibuka/);
  sale('tunai');
  sale('qris');
  assert.equal(store.shiftSummary(db, store.openShift(db, 'sari')).expected, 275000);
  store.closeShift(db, 'sari', { closing: 270000, note: 'receh kurang' });
  const [shift] = store.listShifts(db, 'sari');
  assert.deepEqual([shift.count, shift.cash, shift.noncash, shift.closing_cash - shift.expected_cash], [2, 75000, 75000, -5000]);
  assert.equal(store.openShift(db, 'sari'), undefined);
  assert.deepEqual(store.listShifts(db, 'budi'), []);
});

test('CSV: hanya pesanan lunas, teks pembeli tidak jadi rumus', () => {
  const db = fresh();
  const { id } = store.createOrder(db, { ...online(1), customer: '=HYPERLINK("x")' }, 'online');
  assert.doesNotMatch(store.reportCsv(db, 1), /HYPERLINK/);
  assert.ok(Date.parse(store.getOrder(db, id).expires_at) > Date.now() + 23 * 3600e3);
  store.settleOrder(db, id, 'lunas');
  assert.match(store.reportCsv(db, 1), /"'=HYPERLINK\(""x""\)"/);
  assert.equal(store.getOrder(db, id).expires_at, null);
});

test('HTTP: kas milik kasir sendiri, CSV hanya admin', async t => {
  const server = createApp({ db: fresh(), password: 'rahasia123', shop: { name: 'T', bank: '-', ongkir: 0 } });
  await new Promise(r => server.listen(0, r));
  t.after(() => server.close());
  const base = `http://localhost:${server.address().port}`;
  const post = (url, data, cookie = '') => fetch(base + url, { method: 'POST', headers: { 'Content-Type': 'application/json', cookie }, body: JSON.stringify(data) });
  const get = (url, cookie) => fetch(base + url, { headers: { cookie } });
  const login = async (username, password) => (await post('/api/login', { username, password })).headers.get('set-cookie')?.split(';')[0];

  const admin = await login('admin', 'rahasia123');
  await post('/api/admin/pengguna', { username: 'sari', password: 'kasir12345' }, admin);
  const cashier = await login('sari', 'kasir12345');
  assert.equal((await post('/api/kasir/shift/buka', { opening: 50000 }, cashier)).status, 200);
  assert.equal((await (await get('/api/kasir/shift', admin)).json()).others[0].cashier, 'sari');
  assert.equal((await get('/api/admin/laporan/7/csv', cashier)).status, 403);
  const csv = await get('/api/admin/laporan/7/csv', admin);
  assert.match(csv.headers.get('content-type'), /text\/csv/);
  assert.match(csv.headers.get('content-disposition'), /penjualan-7-hari\.csv/);

  // Kasir tidak bisa menutup kas orang lain; admin bisa.
  await post('/api/kasir/shift/buka', { opening: 0 }, admin);
  assert.equal((await post('/api/kasir/shift/tutup', { cashier: 'admin', closing: 50000 }, cashier)).status, 200);
  assert.ok((await (await get('/api/kasir/shift', admin)).json()).open, 'kas admin tetap terbuka');
  assert.equal((await post('/api/kasir/shift/tutup', { cashier: 'sari', closing: 0 }, admin)).status, 409);
});

test('nomor WhatsApp dirapikan', () => {
  assert.equal(waNumber('0812-3456-7890'), '6281234567890');
  assert.equal(waNumber('+62 812 3456 7890'), '6281234567890');
  assert.equal(waNumber('abc'), '');
  assert.equal(waNumber(undefined), '');
});

test('ukuran baru: satu varian per warna, warna bulatan ikut, ganda ditolak', () => {
  const db = store.openDb(':memory:');
  store.seed(db);
  store.addColor(db, { productId: 1, color: 'sage', hex: '#9caf88', stocks: {} });
  const { skus } = store.addSize(db, { productId: 1, size: 'xl', stocks: { Sage: 4 } });
  const v = store.listProducts(db)[0].variants.filter(x => x.size === 'XL');
  assert.equal(skus.length, 3);
  assert.equal(new Set(skus).size, 3);
  assert.deepEqual(v.map(x => x.stock), [0, 0, 4]);
  assert.equal(v[2].hex, '#9caf88');
  assert.throws(() => store.addSize(db, { productId: 1, size: 'Xl' }), /sudah ada/);
  assert.throws(() => store.addSize(db, { productId: 999, size: 'XL' }), /tidak ditemukan/);
  assert.throws(() => store.addSize(db, { productId: 1, size: 'XXL', stocks: { Sage: -1 } }), /Stok/);
  assert.equal(store.listProducts(db)[0].variants.some(x => x.size === 'XXL'), false);
});

const kasirSale = (db, extra = {}, opts) => store.createOrder(db, { method: 'tunai', paid: 1e6, items: [{ variantId: 1, qty: 2 }], ...extra }, 'kasir', opts);

test('batalkan penjualan lunas: stok, voucher, kas, laporan', () => {
  const db = fresh();
  store.addVoucher(db, { code: 'HEMAT', type: 'nominal', value: 5000, quota: 5 });
  store.startShift(db, 'sari', 100000);
  const { id } = kasirSale(db, { voucher: 'HEMAT' }, { cashier: 'sari' });
  assert.throws(() => store.voidOrder(db, id, { reason: ' ' }, 'admin'), /Alasan/);
  store.voidOrder(db, id, { reason: 'salah input' }, 'admin');
  assert.equal(stock(db), 10);
  assert.equal(store.listVouchers(db)[0].used, 0);
  assert.equal(store.report(db, 1).revenue, 0);
  assert.equal(store.shiftSummary(db, store.openShift(db, 'sari')).expected, 100000);
  assert.throws(() => store.voidOrder(db, id, { reason: 'x' }, 'admin'), /lunas/);

  // Kas asal sudah ditutup: riwayatnya tetap, uang keluar dari kas admin. Barang rusak tidak kembali ke stok.
  const b = kasirSale(db, {}, { cashier: 'sari' });
  store.closeShift(db, 'sari', { closing: 250000 });
  store.startShift(db, 'admin', 500000);
  assert.deepEqual(store.voidOrder(db, b.id, { reason: 'refund', restock: false }, 'admin'), { untracked: false });
  assert.equal(stock(db), 8);
  assert.equal(store.listShifts(db, 'sari')[0].cash, 150000);
  assert.equal(store.shiftSummary(db, store.openShift(db, 'admin')).expected, 350000);
});

test('produk tersembunyi tidak tampil dan tidak bisa dijual', () => {
  const db = fresh();
  store.toggleHidden(db, 1);
  assert.equal(store.listProducts(db).some(p => p.id === 1), false);
  assert.equal(store.listProducts(db, { all: true })[0].hidden, 1);
  assert.throws(() => kasirSale(db), /tidak ditemukan/);
  assert.throws(() => store.createOrder(db, online(1), 'online'), /tidak ditemukan/);
  store.toggleHidden(db, 1);
  kasirSale(db);
});

test('varian: ganti nama, ubah SKU, hapus', () => {
  const db = fresh();
  const variants = () => store.listProducts(db)[0].variants;
  assert.throws(() => store.renameOption(db, { productId: 1, kind: 'color', from: 'Hitam', to: 'putih' }), /sudah ada/);
  store.renameOption(db, { productId: 1, kind: 'color', from: 'Hitam', to: 'arang', hex: '#333333' });
  assert.deepEqual(variants().slice(0, 3).map(v => [v.color, v.hex]), Array(3).fill(['Arang', '#333333']));
  store.renameOption(db, { productId: 1, kind: 'size', from: 'L', to: 'xl' });
  assert.equal(variants().filter(v => v.size === 'XL').length, 2);
  assert.throws(() => store.updateSku(db, { variantId: 1, sku: variants()[1].sku }), /sudah dipakai/);
  store.updateSku(db, { variantId: 1, sku: 'baru-1' });
  kasirSale(db);
  store.deleteVariant(db, 1); // pernah terjual: disembunyikan, riwayat tetap
  store.deleteVariant(db, 2); // belum terjual: dihapus
  assert.equal(variants().length, 4);
  assert.throws(() => kasirSale(db), /tidak ditemukan/);
  assert.throws(() => store.adjustStock(db, 1, 1), /tidak ada/);
  assert.equal(store.getOrder(db, 1).items.length, 1);
  for (const v of variants().slice(1)) store.deleteVariant(db, v.id);
  assert.throws(() => store.deleteVariant(db, variants()[0].id), /terakhir/);
});

test('pesanan online dibatasi jumlah dan nomor HP', () => {
  const db = fresh();
  assert.throws(() => store.createOrder(db, online(13), 'online', { maxPcs: 12 }), /Maksimal 12/);
  assert.throws(() => store.createOrder(db, { ...online(1), phone: '08' }, 'online'), /No. HP/);
  store.createOrder(db, online(1), 'online');
  store.createOrder(db, { ...online(1), phone: '+62 812-3456-7890' }, 'online');
  assert.throws(() => store.createOrder(db, online(1), 'online'), /belum dibayar/);
  assert.equal(stock(db), 8);
});

test('pesanan yang menunggu tidak tergeser oleh transaksi baru', () => {
  const db = fresh();
  const { id } = store.createOrder(db, online(1), 'online');
  store.adjustStock(db, 1, 500);
  for (let i = 0; i < 101; i++) kasirSale(db, { items: [{ variantId: 1, qty: 1 }] });
  assert.ok(store.listOrders(db).some(o => o.id === id));
});

test('HTTP: batas diskon, password, void hanya admin, alamat di balik proxy', async t => {
  const server = createApp({ db: fresh(), password: 'rahasia123', shop: { name: 'T', bank: '-', ongkir: 0 }, trustProxy: true });
  await new Promise(r => server.listen(0, r));
  t.after(() => server.close());
  const base = `http://localhost:${server.address().port}`;
  const post = (url, data, cookie = '', headers = {}) => fetch(base + url, { method: 'POST', headers: { 'Content-Type': 'application/json', cookie, ...headers }, body: JSON.stringify(data) });
  const login = async (username, password) => (await post('/api/login', { username, password })).headers.get('set-cookie')?.split(';')[0];
  const admin = await login('admin', 'rahasia123');
  await post('/api/admin/pengguna', { username: 'sari', password: 'kasir12345' }, admin);
  const cashier = await login('sari', 'kasir12345');
  const sale = (discount, cookie) => post('/api/kasir/jual', { method: 'qris', discount, items: [{ variantId: 1, qty: 1 }] }, cookie);
  assert.equal((await sale(7500, cashier)).status, 200);
  assert.equal((await sale(7501, cashier)).status, 403);
  assert.equal((await sale(75000, admin)).status, 200);
  assert.equal((await post('/api/admin/pesanan/1/void', { reason: 'x' }, cashier)).status, 403);
  assert.equal((await post('/api/admin/pesanan/1/void', { reason: 'x' }, admin)).status, 200);

  const other = await login('sari', 'kasir12345');
  assert.equal((await post('/api/kasir/password', { old: 'salah', password: 'barubaru1' }, cashier)).status, 403);
  assert.equal((await post('/api/kasir/password', { old: 'kasir12345', password: 'barubaru1' }, cashier)).status, 200);
  assert.equal((await fetch(base + '/api/kasir/saya', { headers: { cookie: other } })).status, 401, 'sesi lain keluar');
  assert.equal((await fetch(base + '/api/kasir/saya', { headers: { cookie: cashier } })).status, 200);
  assert.equal((await post('/api/admin/pengguna/password', { id: 1, password: 'resetreset' }, admin)).status, 200);
  assert.equal((await fetch(base + '/api/kasir/saya', { headers: { cookie: cashier } })).status, 401);

  const order = ip => post('/api/pesanan', {}, '', { 'X-Forwarded-For': ip });
  for (let i = 0; i < 10; i++) await order('10.0.0.1');
  assert.equal((await order('10.0.0.1')).status, 429);
  assert.equal((await order('10.0.0.2')).status, 400, 'pembeli lain tidak ikut terblokir');
});

test('riwayat stok: tiap perubahan tercatat dan jumlahnya cocok dengan stok', () => {
  const db = fresh();
  const log = () => store.stockHistory(db, 1).filter(r => r.sku.startsWith('KAOS-HIT-1'));
  assert.equal(log()[0].reason, 'stok awal');
  store.adjustStock(db, 1, 5, { user: 'admin', note: 'barang datang' });
  assert.throws(() => store.adjustStock(db, 1, -100), /minus/);
  const a = store.createOrder(db, { ...online(1), items: [{ variantId: 1, qty: 1 }, { variantId: 1, qty: 2 }] }, 'online');
  store.settleOrder(db, a.id, 'batal', 'sari');
  const b = kasirSale(db, {}, { cashier: 'sari' });
  store.voidOrder(db, b.id, { reason: 'salah input' }, 'admin');
  store.createOrder(db, online(1), 'online');
  store.expireOrders(db, Date.now() + 25 * 3600e3);
  store.deleteVariant(db, 1, 'admin');
  assert.deepEqual(log().reverse().map(r => [r.reason, r.delta, r.after, r.user]), [
    ['stok awal', 10, 10, 'sistem'], ['penyesuaian', 5, 15, 'admin'],
    ['pesanan online', -3, 12, 'pembeli'], ['pesanan dibatalkan', 1, 13, 'sari'], ['pesanan dibatalkan', 2, 15, 'sari'],
    ['terjual', -2, 13, 'sari'], ['penjualan dibatalkan', 2, 15, 'admin'],
    ['pesanan online', -1, 14, 'pembeli'], ['pesanan kedaluwarsa', 1, 15, 'sistem'],
    ['varian dihapus', -15, 0, 'admin'],
  ]);
});

test('backup: bisa dipulihkan, yang lama dibuang', () => {
  const fs = require('node:fs'), path = require('node:path');
  const { makeBackup, listBackups, startBackups } = require('../backup');
  const dir = fs.mkdtempSync(require('node:os').tmpdir() + '/toko-bk-');
  const db = store.openDb(path.join(dir, 'asli.db'));
  store.seed(db);
  const out = path.join(dir, 'backup');
  const files = [1, 2, 3].map(() => makeBackup(db, out, { keep: 2 }));
  assert.equal(listBackups(out).length, 2);
  assert.equal(fs.existsSync(files[2]), true);
  const state = startBackups(db, out, { keep: 2 });
  clearInterval(state.timer);
  assert.equal(listBackups(out)[0].name, path.basename(files[2]), 'belum waktunya, tidak membuat baru');
  store.adjustStock(db, 1, 5);
  assert.equal(stock(store.openDb(files[2])), 10, 'isi backup sesuai saat dibuat');
});

test('HTTP: unduh backup hanya admin', async t => {
  const server = createApp({ db: fresh(), password: 'rahasia123', shop: { name: 'T', bank: '-' } });
  await new Promise(r => server.listen(0, r));
  t.after(() => server.close());
  const base = `http://localhost:${server.address().port}`;
  assert.equal((await fetch(base + '/api/admin/backup/unduh')).status, 401);
  const login = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'rahasia123' }) });
  const res = await fetch(base + '/api/admin/backup/unduh', { headers: { cookie: login.headers.get('set-cookie').split(';')[0] } });
  assert.match(res.headers.get('content-disposition'), /toko-\d{8}-\d{6}\.db/);
  assert.equal(Buffer.from(await res.arrayBuffer()).subarray(0, 15).toString(), 'SQLite format 3');
});

const jpegKecil = 'data:image/jpeg;base64,/9j/2Q==';

test('bukti bayar: tersimpan, menunda kedaluwarsa, dihapus saat batal', () => {
  const db = fresh();
  const a = store.createOrder(db, online(2), 'online');
  assert.throws(() => store.saveProof(db, 'salah', jpegKecil), /tidak ditemukan/);
  assert.throws(() => store.saveProof(db, a.token, 'data:text/html;base64,PGI+'), /JPEG/);
  store.saveProof(db, a.token, jpegKecil);
  store.saveProof(db, a.token, jpegKecil); // boleh kirim ulang
  store.expireOrders(db, Date.now() + 25 * 3600e3);
  assert.equal(store.getOrder(db, a.id).status, 'menunggu');
  store.expireOrders(db, Date.now() + 73 * 3600e3);
  assert.equal(store.getOrder(db, a.id).status, 'batal');
  assert.equal(store.getProof(db, a.id), undefined);
  assert.throws(() => store.saveProof(db, a.token, jpegKecil), /sudah batal/);
});

test('harga modal: tidak bocor, laba dihitung sesudah diskon', () => {
  const db = fresh();
  store.updateProduct(db, { ...store.listProducts(db)[0], id: 1, cost: 40000 });
  assert.equal('cost' in store.listProducts(db)[0], false);
  assert.equal('cost' in store.listProducts(db, { all: true })[0], false);
  assert.equal(store.listProducts(db, { all: true, cost: true })[0].cost, 40000);
  const a = kasirSale(db, { discount: 10000, items: [{ variantId: 1, qty: 2 }] });
  assert.equal('cost' in store.getOrder(db, a.id).items[0], false);
  const chino = db.prepare("SELECT id FROM variants WHERE sku LIKE 'CHNO%'").get().id;
  kasirSale(db, { items: [{ variantId: chino, qty: 1 }] }); // belum ada harga modal
  const { profit } = store.report(db, 1);
  assert.deepEqual([profit.sales, profit.cost, profit.gross, profit.unknown], [140000, 80000, 60000, 210000]);
});

test('retur: uang sesuai diskon, stok kembali, kas berkurang, tidak bisa dobel', () => {
  const db = fresh();
  store.updateProduct(db, { ...store.listProducts(db)[0], id: 1, cost: 40000 });
  store.startShift(db, 'admin', 100000);
  const a = kasirSale(db, { discount: 10000, items: [{ variantId: 1, qty: 3 }] }, { cashier: 'admin' }); // total 215.000
  const item = store.getOrder(db, a.id).items[0].id;
  const retur = qty => store.returnItem(db, a.id, { kind: 'retur', itemId: item, qty, method: 'tunai', reason: 'cacat' }, 'admin');
  assert.equal(retur(1).amount, 71667);
  assert.throws(() => store.voidOrder(db, a.id, { reason: 'x' }, 'admin'), /retur/);
  assert.throws(() => retur(3), /Hanya 2/);
  assert.equal(retur(2).amount, 215000 - 71667);
  assert.throws(() => retur(1), /Hanya 0/);
  assert.equal(stock(db), 10);
  assert.equal(store.shiftSummary(db, store.openShift(db, 'admin')).expected, 100000);
  const r = store.report(db, 1);
  assert.deepEqual([r.revenue, r.returned, r.profit.gross, r.top.length, r.profit.top.length], [0, 215000, 0, 0, 0]);
});

test('retur barang rusak: stok tidak kembali, modal jadi rugi', () => {
  const db = fresh();
  store.updateProduct(db, { ...store.listProducts(db)[0], id: 1, cost: 40000 });
  const a = kasirSale(db, { items: [{ variantId: 1, qty: 1 }] });
  const item = store.getOrder(db, a.id).items[0].id;
  const r = store.returnItem(db, a.id, { kind: 'retur', itemId: item, qty: 1, method: 'transfer', reason: 'rusak', restock: false }, 'admin');
  assert.equal(r.untracked, false);
  assert.equal(stock(db), 9);
  assert.equal(store.report(db, 1).profit.gross, -40000);
});

test('tukar ukuran: stok pindah, total tetap, void mengembalikan barang pengganti', () => {
  const db = fresh();
  const s = id => db.prepare('SELECT stock FROM variants WHERE id = ?').get(id).stock;
  const a = kasirSale(db, { items: [{ variantId: 1, qty: 2 }] });
  const line = () => store.getOrder(db, a.id).items;
  const tukar = (itemId, newVariantId, qty = 1) => store.returnItem(db, a.id, { kind: 'tukar', itemId, newVariantId, qty, reason: 'kekecilan' }, 'sari');
  const lain = db.prepare("SELECT id FROM variants WHERE sku LIKE 'CHNO%'").get().id;
  assert.throws(() => tukar(line()[0].id, lain), /produk yang sama/);
  assert.throws(() => tukar(line()[0].id, 1), /berbeda/);
  tukar(line()[0].id, 2);
  assert.deepEqual([s(1), s(2)], [9, 9]);
  assert.deepEqual(line().map(i => [i.variant_id, i.qty]), [[1, 1], [2, 1]]);
  tukar(line()[0].id, 2);
  assert.deepEqual(line().map(i => [i.variant_id, i.qty]), [[2, 2]]);
  assert.equal(store.getOrder(db, a.id).total, 150000);
  assert.throws(() => tukar(line()[0].id, 3, 5), /Hanya 2/);
  store.voidOrder(db, a.id, { reason: 'batal' }, 'admin');
  assert.deepEqual([s(1), s(2)], [10, 10]);
});

test('HTTP: bukti bayar hanya untuk kasir, retur uang hanya admin', async t => {
  const db = fresh();
  store.addUser(db, { username: 'sari', password: 'rahasia123' });
  const server = createApp({ db, password: 'rahasia123', shop: { name: 'T', bank: '-' } });
  await new Promise(r => server.listen(0, r));
  t.after(() => server.close());
  const base = `http://localhost:${server.address().port}`;
  const post = (path, data, cookie = '') => fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', cookie }, body: JSON.stringify(data) });
  const a = store.createOrder(db, online(1), 'online');
  assert.equal((await post(`/api/pesanan/${a.token}/bukti`, { photo: jpegKecil })).status, 200);
  assert.equal((await fetch(`${base}/api/kasir/bukti/${a.id}`)).status, 401);
  const cookie = (await post('/api/login', { username: 'sari', password: 'rahasia123' })).headers.get('set-cookie').split(';')[0];
  const img = await fetch(`${base}/api/kasir/bukti/${a.id}`, { headers: { cookie } });
  assert.equal(img.headers.get('content-type'), 'image/jpeg');
  assert.equal((await post(`/api/kasir/pesanan/${a.id}/retur`, { kind: 'retur' }, cookie)).status, 403);
  const produk = await (await fetch(base + '/api/kasir/produk', { headers: { cookie } })).json();
  assert.equal('cost' in produk[0], false);
});
