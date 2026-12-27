const cart = new Map();
let products = [];
let shop = { name: 'Toko' };
let category = '';
let me = { role: 'kasir' };
let days = 7;
const cekVoucher = voucherChecker(() => drawPay());
let potonganVoucher = 0;
const discount = () => Math.min(Number($('#jual').discount.value) || 0, cartTotal(cart) - potonganVoucher);
const due = () => cartTotal(cart) - potonganVoucher - discount();

function drawPay() {
  const v = cekVoucher($('#jual').voucher.value, cart);
  potonganVoucher = v.discount;
  $('#voucher-info').textContent = v.message;
  const cash = $('#jual').method.value === 'tunai';
  $('#bayar').textContent = `Bayar ${rp(due())}`;
  $('#jual').paid.hidden = !cash;
  // Tombol uang pas dan pecahan yang umum
  const amounts = [...new Set([due(), ...[50000, 100000].map(n => Math.ceil(due() / n) * n)])].filter(n => n > 0);
  $('#cepat').replaceChildren(...(cash ? amounts : []).map(n => el('button', {
    type: 'button', className: 'chip', textContent: n === due() ? 'Uang pas' : rp(n),
    onclick: () => { $('#jual').paid.value = n; },
  })));
}
function draw() { renderCart($('#keranjang'), cart, draw); drawPay(); drawHeld(); }
const add = (p, v) => { addToCart(cart, p, v); draw(); };
const say = msg => { $('#pesan').textContent = msg; };

function showLogin() { $('#app').hidden = true; $('#keluar').hidden = true; $('#login').hidden = false; }

// Jalankan aksi; tampilkan error, dan kembali ke login bila sesi habis.
async function run(fn) {
  try { say(''); await fn(); }
  catch (e) { say(e.message); if (e.status === 401) showLogin(); }
}

// Transaksi ditahan (mis. pembeli masih mencoba ukuran lain). Tersimpan di perangkat kasir ini; stok tidak dikunci.
function drawHeld() {
  const held = baca('tahan');
  isi($('#ditahan'),
    held.length > 0 && el('strong', {}, `Ditahan (${held.length})`),
    ...held.map((h, i) => el('div', { className: 'row' },
      el('span', {}, `${h.time} · ${h.items[0].name}${h.items.length > 1 ? ` +${h.items.length - 1}` : ''}`),
      el('span', { className: 'row' },
        el('button', { type: 'button', className: 'alt', textContent: 'Lanjutkan', onclick: () => resume(i) }),
        el('button', { type: 'button', className: 'alt', textContent: 'Hapus', onclick: () => {
          if (!confirm('Hapus transaksi yang ditahan ini?')) return;
          simpan('tahan', baca('tahan').filter((_, j) => j !== i));
          drawHeld();
        } })))),
  );
  $('#tahan').disabled = !cart.size;
}

function hold() {
  if (!cart.size) return;
  const f = $('#jual');
  const held = baca('tahan');
  simpan('tahan', [...held, { time: new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' }),
    items: [...cart.values()], method: f.method.value, discount: f.discount.value, voucher: f.voucher.value }]);
  if (baca('tahan').length === held.length) return say('Browser ini tidak bisa menyimpan transaksi.');
  cart.clear();
  f.reset();
  draw();
}

function resume(i) {
  const held = baca('tahan');
  const [h] = held.splice(i, 1);
  if (!h) return;
  simpan('tahan', held);
  hold(); // transaksi yang sedang terbuka ikut ditahan, tidak hilang
  const f = $('#jual');
  for (const line of h.items) cart.set(line.variantId, { ...line });
  const berubah = syncCart(cart, products);
  f.method.value = h.method;
  f.discount.value = h.discount;
  f.voucher.value = h.voucher || '';
  draw();
  say(berubah ? 'Sebagian barang disesuaikan karena stok atau harga berubah.' : '');
}

const jam = iso => new Date(iso).toLocaleString('id-ID', { dateStyle: 'short', timeStyle: 'short' });
const selisih = d => d === 0 ? 'Pas' : d > 0 ? `Lebih ${rp(d)}` : `Kurang ${rp(-d)}`;
const baris = (a, b) => el('div', { className: 'row' }, el('span', {}, a), el('span', {}, b));

let lastShift = '';
function drawShift(data) {
  const snapshot = JSON.stringify(data);
  if (snapshot === lastShift) return;
  lastShift = snapshot;
  const s = data.open;
  $('#buka-kas').hidden = !!s;
  $('#tutup-kas').hidden = !s;
  $('#kas-info').textContent = s ? '' : 'Kas belum dibuka. Buka di tab Kas agar uang tunai tercatat.';
  isi($('#kas-status'), ...(s ? [
    baris('Dibuka', jam(s.opened_at)), baris('Modal awal', rp(s.opening_cash)), baris('Transaksi', String(s.count)),
    baris('Penjualan tunai', rp(s.cash)), baris('Non-tunai', rp(s.noncash)), baris('Seharusnya di laci', rp(s.expected)),
  ] : [el('p', { className: 'muted' }, 'Belum ada kas yang terbuka.')]));
  isi($('#kas-lain'), ...data.others.map(o => el('form', { className: 'row', onsubmit: e => closeOther(e, o) },
    el('span', {}, `Kas ${o.cashier} masih terbuka · seharusnya ${rp(o.expected)}`),
    el('input', { name: 'closing', type: 'number', min: '0', required: true, placeholder: 'Uang dihitung' }),
    el('button', {}, 'Tutup'))));
  isi($('#kas-riwayat'), ...(data.history.length ? data.history.map(h => el('div', { className: 'riwayat' },
    baris(`${h.cashier} · ${jam(h.closed_at)}`, selisih(h.closing_cash - h.expected_cash)),
    el('div', { className: 'muted' }, `Modal ${rp(h.opening_cash)} · tunai ${rp(h.cash)} · dihitung ${rp(h.closing_cash)}${h.note ? ` · ${h.note}` : ''}`),
  )) : [el('p', { className: 'muted' }, 'Belum ada riwayat.')]));
}

function closeOther(e, o) {
  e.preventDefault();
  const closing = Number(e.target.elements.closing.value);
  if (!confirm(`Tutup kas ${o.cashier} dengan uang ${rp(closing)}?`)) return;
  run(async () => { await api('/api/kasir/shift/tutup', { cashier: o.cashier, closing }); await refresh(); });
}

function drawProducts() {
  renderCategories($('#kategori'), products, category, c => { category = c; drawProducts(); });
  $('#produk').replaceChildren(...filterProducts(products, { q: $('#cari').value, category }).map(p => productCard(p, add)));
}

function printReceipt(o) {
  const row = (a, b) => el('div', { className: 'row' }, el('span', {}, a), el('span', {}, b));
  $('#struk').replaceChildren(
    el('p', {}, shop.name),
    el('p', {}, `#${o.id}  ${new Date(o.created_at).toLocaleString('id-ID')}`),
    o.cashier ? el('p', {}, `Kasir: ${o.cashier}`) : '',
    el('hr'),
    ...o.items.flatMap(i => [el('div', {}, i.name), row(`${i.qty} x ${rp(i.price)}`, rp(i.qty * i.price))]),
    el('hr'),
    o.discount ? row(o.voucher ? `Diskon ${o.voucher}` : 'Diskon', `-${rp(o.discount)}`) : '',
    o.shipping ? row('Ongkir', rp(o.shipping)) : '',
    row('Total', rp(o.total)),
    row(o.method.toUpperCase(), rp(o.paid ?? o.total)),
    row('Kembali', rp((o.paid ?? o.total) - o.total)),
    el('hr'),
    el('p', {}, 'Terima kasih'),
  );
  $('#ulang').hidden = false;
  $('#ulang').onclick = () => { printReceipt(o); };
  window.print();
}

let lastOrders = '';
function drawOrders(orders) {
  const snapshot = JSON.stringify(orders);
  if (snapshot === lastOrders) return;
  lastOrders = snapshot;
  const act = (o, action) => run(async () => {
    if (!confirm(action === 'lunas' ? `Dana ${rp(o.total)} sudah benar-benar masuk?` : `Batalkan pesanan #${o.id}?`)) return;
    await api(`/api/kasir/pesanan/${o.id}/${action}`, {});
    await refresh();
  });
  const waiting = orders.filter(o => o.status === 'menunggu').length;
  $('#jumlah').textContent = waiting ? `(${waiting})` : '';
  $('#pesanan').replaceChildren(...orders.map(o => el('div', { className: 'card' },
    el('strong', {}, `#${o.id} · ${o.source} · ${o.status} · ${o.method} · ${rp(o.total)}`),
    o.customer && el('div', { className: 'muted' }, `${o.customer} · ${o.phone} · ${o.address || 'Ambil di toko'}`),
    o.progress && el('div', {}, `Pengerjaan: ${o.progress === 'siap' ? (o.delivery === 'ambil' ? 'siap diambil' : 'dikirim') : o.progress}`),
    el('div', { className: 'muted' }, o.items.map(i => `${i.name} × ${i.qty}`).join(', ')),
    o.voucher && el('div', { className: 'muted' }, `Voucher ${o.voucher} · potongan ${rp(o.discount)}`),
    el('div', { className: 'row' },
      o.status === 'menunggu' && el('button', { textContent: 'Konfirmasi lunas', onclick: () => act(o, 'lunas') }),
      o.status === 'menunggu' && el('button', { className: 'alt', textContent: 'Batalkan', onclick: () => act(o, 'batal') }),
      o.progress && o.progress !== 'selesai' && el('button', {
        textContent: o.progress === 'siap' ? 'Tandai selesai' : o.delivery === 'ambil' ? 'Tandai siap diambil' : 'Tandai dikirim',
        onclick: () => run(async () => { await api(`/api/kasir/pesanan/${o.id}/lanjut`, {}); await refresh(); }),
      }),
      o.status === 'lunas' && el('button', { className: 'alt', textContent: 'Cetak struk', onclick: () => printReceipt(o) }),
    ),
  )));
}

let lastProducts = '';
function fillEdit() {
  const p = products.find(x => x.id === Number($('#ubah-produk').value));
  if (!p) return;
  const f = $('#ubah');
  f.elements.name.value = p.name; f.price.value = p.price; if (![...f.category.options].some(o => o.value === p.category)) f.category.add(new Option(p.category));
  f.category.value = p.category; f.gender.value = p.gender; f.description.value = p.description; f.size_chart.value = p.size_chart;
}

let colorKey = '';
function drawColorForm() {
  const p = products.find(x => x.id === Number($('#warna-produk').value));
  if (!p) return;
  $('#warna-ada').textContent = `Sudah ada: ${[...new Set(p.variants.map(v => v.color))].join(', ')}`;
  const sizes = [...new Set(p.variants.map(v => v.size))].sort(urutUkuran);
  const key = JSON.stringify([p.id, sizes]);
  if (key === colorKey) return;
  colorKey = key;
  $('#warna-stok').replaceChildren(...sizes.map(size => {
    const input = el('input', { type: 'number', min: '0', placeholder: '0' });
    input.dataset.size = size;
    return el('label', { className: 'row' }, el('span', {}, `Stok ${size}`), input);
  }));
}

let sizeKey = '';
function drawSizeForm() {
  const p = products.find(x => x.id === Number($('#ukuran-produk').value));
  if (!p) return;
  $('#ukuran-ada').textContent = `Sudah ada: ${[...new Set(p.variants.map(v => v.size))].sort(urutUkuran).join(', ')}`;
  const colors = [...new Set(p.variants.map(v => v.color))];
  const key = JSON.stringify([p.id, colors]);
  if (key === sizeKey) return;
  sizeKey = key;
  $('#ukuran-stok').replaceChildren(...colors.map(color => {
    const input = el('input', { type: 'number', min: '0', placeholder: '0' });
    input.dataset.color = color;
    return el('label', { className: 'row' }, el('span', {}, `Stok ${color}`), input);
  }));
}

function drawPhotos() {
  const p = products.find(x => x.id === Number($('#pilih-produk').value));
  const aksi = (url, id) => run(async () => { await api(url, { id }); await refresh(); });
  const tombol = (textContent, onclick) => el('button', { type: 'button', className: 'alt', textContent, onclick });
  isi($('#daftar-foto'), ...(p?.photos.length ? p.photos.map((id, i) => el('figure', {},
    foto(p, id),
    el('figcaption', {}, i === 0 ? el('strong', {}, 'Utama') : tombol('Jadikan utama', () => aksi('/api/admin/foto/utama', id)),
      tombol('Hapus', () => { if (confirm('Hapus foto ini?')) aksi('/api/admin/foto/hapus', id); }))))
    : [el('p', { className: 'muted' }, 'Belum ada foto, toko memakai ilustrasi.')]));
}

async function drawVouchers() {
  const list = await api('/api/admin/voucher');
  const hariIni = new Date().toLocaleDateString('sv-SE');
  isi($('#daftar-voucher'), ...(list.length ? list.map(v => el('div', { className: 'row voucher-baris' },
    el('span', {}, el('strong', {}, v.code),
      el('div', { className: 'muted' }, ketVoucher(v)),
      el('div', { className: 'muted' }, [`dipakai ${v.used}${v.quota ? ` dari ${v.quota}` : ''} kali`, v.public && 'tampil di toko',
        !v.active && 'nonaktif', v.expires && v.expires < hariIni && 'sudah berakhir'].filter(Boolean).join(' · '))),
    el('button', { type: 'button', className: 'alt', textContent: v.active ? 'Nonaktifkan' : 'Aktifkan',
      onclick: () => run(async () => { await api('/api/admin/voucher/ubah', { id: v.id }); await drawVouchers(); }) })))
    : [el('p', { className: 'muted' }, 'Belum ada voucher.')]));
}

async function drawReport() {
  $('#periode').replaceChildren(...[[1, 'Hari ini'], [7, '7 hari'], [30, '30 hari']].map(([n, label]) => {
    const b = el('button', { type: 'button', className: 'chip', textContent: label, onclick: () => { days = n; run(drawReport); } });
    b.setAttribute('aria-pressed', n === days);
    return b;
  }));
  const r = await api(`/api/admin/laporan/${days}`);
  const stat = (label, value) => el('div', { className: 'card' }, el('div', { className: 'muted' }, label), el('div', { className: 'harga' }, value));
  const list = (title, rows) => el('section', { className: 'card' }, el('h2', {}, title),
    ...(rows.length ? rows.map(([a, b]) => el('div', { className: 'row' }, el('span', {}, a), el('span', {}, b))) : [el('p', { className: 'muted' }, 'Belum ada data')]));
  const max = Math.max(1, ...r.daily.map(d => d.revenue));
  $('#laporan').replaceChildren(
    el('p', {}, el('a', { className: 'tombol garis', href: `/api/admin/laporan/${days}/csv`, download: '', textContent: 'Unduh CSV' })),
    el('div', { className: 'angka' }, stat('Omzet', rp(r.revenue)), stat('Transaksi', String(r.count)),
      stat('Rata-rata', rp(r.count ? Math.round(r.revenue / r.count) : 0)), stat('Diskon', rp(r.discount))),
    el('section', { className: 'card' }, el('h2', {}, 'Omzet per hari (hari yang ada penjualan)'),
      el('div', { className: 'grafik' }, ...r.daily.map(d => {
        const bar = el('i');
        bar.style.height = `${Math.round(d.revenue / max * 100)}px`;
        return el('div', { title: rp(d.revenue) }, bar, el('small', {}, d.day.slice(5)));
      }))),
    el('div', { className: 'kelola' }, list('Terlaris', r.top.map(t => [t.name, `${t.qty} pcs`])),
      list('Per metode bayar', r.methods.map(m => [m.method, rp(m.revenue)])),
      list('Stok menipis (≤ 3)', r.low.map(v => [`${v.sku} ${v.name}`, String(v.stock)]))),
  );
}

async function drawUsers() {
  const users = await api('/api/admin/pengguna');
  $('#daftar-akun').replaceChildren(...users.map(u => el('div', { className: 'row' },
    el('span', {}, `${u.username}${u.active ? '' : ' (nonaktif)'}`),
    el('button', { type: 'button', className: 'alt', textContent: u.active ? 'Nonaktifkan' : 'Aktifkan',
      onclick: () => run(async () => { await api('/api/admin/pengguna/ubah', { id: u.id }); await drawUsers(); }) }))));
}

async function refresh() {
  me = await api('/api/kasir/saya');
  $('#siapa').textContent = `· ${me.name}`;
  for (const b of document.querySelectorAll('.admin')) b.hidden = me.role !== 'admin';
  const [list, orders, shift] = await Promise.all([api('/api/produk'), api('/api/kasir/pesanan'), api('/api/kasir/shift')]);
  if (JSON.stringify(list) !== lastProducts) {
    lastProducts = JSON.stringify(list);
    products = list;
    drawProducts();
    const chosen = $('#pilih-varian').value;
    $('#pilih-varian').replaceChildren(...list.flatMap(p => p.variants.map(v =>
      el('option', { value: v.id, textContent: `${v.sku} — ${p.name} (stok ${v.stock})` }))));
    if (chosen) $('#pilih-varian').value = chosen;
    const product = $('#pilih-produk').value;
    $('#pilih-produk').replaceChildren(...list.map(p => el('option', { value: p.id, textContent: p.name })));
    if (product) $('#pilih-produk').value = product;
    const edited = $('#ubah-produk').value;
    $('#ubah-produk').replaceChildren(...list.map(p => el('option', { value: p.id, textContent: p.name })));
    if (edited) $('#ubah-produk').value = edited;
    const dipilih = $('#warna-produk').value;
    $('#warna-produk').replaceChildren(...list.map(p => el('option', { value: p.id, textContent: p.name })));
    if (dipilih) $('#warna-produk').value = dipilih;
    // Isian stok hanya digambar ulang bila produk atau ukurannya berubah, supaya ketikan tidak hilang.
    drawColorForm();
    const terpilih = $('#ukuran-produk').value;
    $('#ukuran-produk').replaceChildren(...list.map(p => el('option', { value: p.id, textContent: p.name })));
    if (terpilih) $('#ukuran-produk').value = terpilih;
    drawSizeForm();
    fillEdit();
    drawPhotos();
  }
  drawOrders(orders);
  drawShift(shift);
  $('#app').hidden = false; $('#keluar').hidden = false; $('#login').hidden = true;
}

function submit(id, fn) {
  $(id).onsubmit = e => {
    e.preventDefault();
    const button = e.submitter;
    if (button) button.disabled = true; // cegah transaksi dobel
    run(() => fn(Object.fromEntries(new FormData(e.target)), e.target))
      .finally(() => { if (button) button.disabled = false; });
  };
}

submit('#form-login', async (data, form) => { await api('/api/login', data); form.reset(); await refresh(); });

submit('#jual', async (data, form) => {
  const order = await api('/api/kasir/jual', { method: data.method, paid: Number(data.paid), discount: discount(), voucher: data.voucher, items: [...cart.values()] });
  cart.clear(); form.reset(); draw();
  await refresh();
  printReceipt(order);
});

submit('#buka-kas', async (data, form) => {
  await api('/api/kasir/shift/buka', { opening: Number(data.opening) });
  form.reset();
  await refresh();
});

submit('#tutup-kas', async (data, form) => {
  if (!confirm(`Tutup kas dengan uang di laci ${rp(Number(data.closing))}?`)) return;
  await api('/api/kasir/shift/tutup', { closing: Number(data.closing), note: data.note });
  form.reset();
  await refresh();
});

submit('#stok', async (data, form) => {
  await api('/api/admin/stok', { variantId: Number(data.variantId), delta: Number(data.delta) });
  form.delta.value = '';
  await refresh();
});

submit('#ubah', async data => {
  await api('/api/admin/produk/ubah', { ...data, id: Number(data.id), price: Number(data.price) });
  await refresh();
});
submit('#akun', async (data, form) => { await api('/api/admin/pengguna', data); form.reset(); await drawUsers(); });
$('#ubah-produk').onchange = fillEdit;
$('#jual').discount.oninput = drawPay;
$('#jual').voucher.onchange = drawPay;
$('#jual').voucher.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); drawPay(); } };
$('#jual').method.onchange = drawPay;

$('#warna-produk').onchange = () => { $('#warna-hasil').textContent = ''; drawColorForm(); };
// Nama warna yang dikenal langsung mengisi warna bulatan.
$('#warna').elements.color.oninput = e => {
  const hex = WARNA[e.target.value.trim().toLowerCase()];
  if (hex) $('#warna').elements.hex.value = hex.length === 4 ? `#${[...hex.slice(1)].map(c => c + c).join('')}` : hex;
};
submit('#warna', async (data, form) => {
  const stocks = Object.fromEntries([...form.querySelectorAll('[data-size]')].map(i => [i.dataset.size, Number(i.value)]));
  const { skus } = await api('/api/admin/warna', { productId: Number(data.productId), color: data.color, hex: data.hex, stocks });
  form.elements.color.value = '';
  for (const i of form.querySelectorAll('[data-size]')) i.value = '';
  await refresh();
  $('#warna-hasil').textContent = `Warna ditambahkan. SKU: ${skus.join(', ')}`;
});

$('#ukuran-produk').onchange = () => { $('#ukuran-hasil').textContent = ''; drawSizeForm(); };
submit('#ukuran', async (data, form) => {
  const stocks = Object.fromEntries([...form.querySelectorAll('[data-color]')].map(i => [i.dataset.color, Number(i.value)]));
  const { skus } = await api('/api/admin/ukuran', { productId: Number(data.productId), size: data.size, stocks });
  form.elements.size.value = '';
  for (const i of form.querySelectorAll('[data-color]')) i.value = '';
  await refresh();
  $('#ukuran-hasil').textContent = `Ukuran ditambahkan. SKU: ${skus.join(', ')}`;
});

submit('#foto', async (data, form) => {
  const productId = Number(data.productId);
  try {
    for (const file of form.photo.files) await api('/api/admin/foto', { productId, photo: await shrinkPhoto(file) });
    form.photo.value = '';
  } finally {
    await refresh(); // foto yang sudah masuk tetap ditampilkan walau berikutnya ditolak
  }
});
$('#pilih-produk').onchange = drawPhotos;

submit('#baru-voucher', async (data, form) => {
  const n = x => Number(x) || 0;
  await api('/api/admin/voucher', { ...data, value: n(data.value), min_total: n(data.min_total),
    max_discount: n(data.max_discount), quota: n(data.quota), public: data.public === 'on' });
  form.reset();
  await drawVouchers();
});

submit('#baru', async (data, form) => {
  const variants = data.variants.split('\n').filter(l => l.trim()).map(line => {
    const [sku, size, color, stock] = line.split(',').map(s => s.trim());
    return { sku, size, color, stock: stock ? Number(stock) : NaN };
  });
  await api('/api/admin/produk', { ...data, price: Number(data.price), variants });
  form.reset();
  await refresh();
});

for (const tab of document.querySelectorAll('[data-tab]')) {
  tab.onclick = () => {
    say('');
    for (const other of document.querySelectorAll('[data-tab]')) {
      other.setAttribute('aria-pressed', other === tab);
      $(`#tab-${other.dataset.tab}`).hidden = other !== tab;
    }
    if (tab.dataset.tab === 'laporan') run(drawReport);
    if (tab.dataset.tab === 'akun') run(drawUsers);
    if (tab.dataset.tab === 'voucher') run(drawVouchers);
  };
}

$('#cari').oninput = drawProducts;
$('#cari').onkeydown = e => {
  if (e.key !== 'Enter') return;
  e.preventDefault();
  const sku = e.target.value.trim().toUpperCase();
  for (const p of products) {
    const v = p.variants.find(x => x.sku === sku);
    if (v) { add(p, v); e.target.value = ''; drawProducts(); return; }
  }
};
$('#tahan').onclick = () => { say(''); hold(); };
$('#keluar').onclick = () => run(async () => { await api('/api/logout', {}); location.reload(); });

api('/api/toko').then(s => { shop = s; });
draw();
refresh().catch(showLogin);
setInterval(() => { if (!$('#app').hidden) run(refresh); }, 5000);
