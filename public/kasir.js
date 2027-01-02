const cart = new Map();
let products = [];
let shop = { name: 'Toko' };
let category = '';
let me = { role: 'kasir' };
let days = 7;
const cekVoucher = voucherChecker(() => drawPay());
let potonganVoucher = 0;
const dijual = () => products.filter(p => !p.hidden); // yang disembunyikan tidak bisa dijual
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

function showLogin() { $('#app').hidden = true; $('#keluar').hidden = true; $('#ganti-password').hidden = true; $('#suara').hidden = true; $('#login').hidden = false; }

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
  const berubah = syncCart(cart, dijual());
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
    baris('Penjualan tunai', rp(s.cash)), ...(s.refunds ? [baris('Pengembalian dana', `−${rp(s.refunds)}`)] : []), baris('Non-tunai', rp(s.noncash)), baris('Seharusnya di laci', rp(s.expected)),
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
  renderCategories($('#kategori'), dijual(), category, c => { category = c; drawProducts(); });
  $('#produk').replaceChildren(...filterProducts(dijual(), { q: $('#cari').value, category }).map(p => productCard(p, add)));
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
    ...(o.returns.length ? [el('hr'), ...o.returns.map(r => r.kind === 'retur'
      ? row(`Retur ${r.name} x${r.qty}`, `-${rp(r.amount)}`)
      : el('div', {}, `Tukar ${r.name} -> ${r.new_name} x${r.qty}`))] : []),
    el('hr'),
    el('p', {}, 'Terima kasih'),
  );
  $('#ulang').hidden = false;
  $('#ulang').onclick = () => { printReceipt(o); };
  window.print();
}

let lastOrders = '';
let dicari = 0; // nomor pesanan yang sedang dicari, 0 = tampilkan daftar
function orderCard(o) {
  const act = (action) => run(async () => {
    if (!confirm(action === 'lunas' ? `Dana ${rp(o.total)} sudah benar-benar masuk?` : `Batalkan pesanan #${o.id}?`)) return;
    await api(`/api/kasir/pesanan/${o.id}/${action}`, {});
    await refresh();
  });
  return el('div', { className: 'card' },
    el('strong', {}, `#${o.id} · ${o.source} · ${o.status} · ${o.method} · ${rp(o.total)}`),
    o.customer && el('div', { className: 'muted' }, `${o.customer} · ${o.phone} · ${o.address || 'Ambil di toko'}`),
    o.progress && el('div', {}, `Pengerjaan: ${o.progress === 'siap' ? (o.delivery === 'ambil' ? 'siap diambil' : 'dikirim') : o.progress}`),
    el('div', { className: 'muted' }, o.items.map(i => `${i.name} × ${i.qty}`).join(', ')),
    !!o.voucher && el('div', { className: 'muted' }, `Voucher ${o.voucher} · potongan ${rp(o.discount)}`),
    ...o.returns.map(r => el('div', { className: 'muted' }, r.kind === 'retur'
      ? `Retur ${r.name} × ${r.qty} · ${rp(r.amount)} (${r.method}) · ${r.reason}`
      : `Tukar ${r.name} → ${r.new_name} × ${r.qty} · ${r.reason}`)),
    !!o.proof_at && o.status !== 'batal' && el('button', { type: 'button', className: 'alt', textContent: `Lihat bukti bayar (${jam(o.proof_at)})`, onclick: () => openProof(o) }),
    !!o.voided_at && el('div', { className: 'muted' }, `Dibatalkan ${jam(o.voided_at)} oleh ${o.voided_by}: ${o.void_reason}`),
    el('div', { className: 'row' },
      o.status === 'menunggu' && el('button', { textContent: 'Konfirmasi lunas', onclick: () => act('lunas') }),
      o.status === 'menunggu' && el('button', { className: 'alt', textContent: 'Batalkan', onclick: () => act('batal') }),
      !!o.progress && o.progress !== 'selesai' && el('button', {
        textContent: o.progress === 'siap' ? 'Tandai selesai' : o.delivery === 'ambil' ? 'Tandai siap diambil' : 'Tandai dikirim',
        onclick: () => run(async () => { await api(`/api/kasir/pesanan/${o.id}/lanjut`, {}); await refresh(); }),
      }),
      o.status === 'lunas' && el('button', { className: 'alt', textContent: 'Cetak struk', onclick: () => printReceipt(o) }),
      o.status === 'lunas' && o.items.some(i => i.qty > i.returned) && el('button', { className: 'alt', textContent: 'Retur / tukar', onclick: () => openReturn(o) }),
      o.status === 'lunas' && me.role === 'admin' && !o.returns.some(r => r.kind === 'retur') && el('button', { className: 'alt', textContent: 'Batalkan penjualan', onclick: () => openVoid(o) }),
    ),
  );
}
function drawOrders(orders, found) {
  const waiting = orders.filter(o => o.status === 'menunggu').length;
  $('#jumlah').textContent = waiting ? `(${waiting})` : '';
  const shown = found ? [found] : orders;
  const snapshot = JSON.stringify([shown, me.role, !!found]);
  if (snapshot === lastOrders) return;
  lastOrders = snapshot;
  $('#semua-pesanan').hidden = !found;
  $('#pesanan').replaceChildren(...shown.map(orderCard));
}

function openProof(o) {
  $('#bukti-judul').textContent = `Bukti bayar #${o.id} · ${rp(o.total)}`;
  $('#bukti-gambar').src = `/api/kasir/bukti/${o.id}?v=${encodeURIComponent(o.proof_at)}`;
  $('#d-bukti').showModal();
}

let returnOrder = null;
function openReturn(o) {
  returnOrder = o;
  const f = $('#retur');
  f.reset();
  $('#retur-pesan').textContent = '';
  $('#retur-judul').textContent = `Retur / tukar #${o.id}`;
  f.elements.kind.options[1].disabled = me.role !== 'admin';
  f.elements.itemId.replaceChildren(...o.items.filter(i => i.qty > i.returned)
    .map(i => el('option', { value: i.id, textContent: `${i.name} (${i.qty - i.returned} pcs)` })));
  f.elements.method.value = o.method === 'tunai' ? 'tunai' : 'transfer';
  drawReturn();
  $('#d-retur').showModal();
}

// Isian mengikuti jenis dan barang yang dipilih.
function drawReturn() {
  const f = $('#retur').elements;
  const item = returnOrder.items.find(i => i.id === Number(f.itemId.value));
  const tukar = f.kind.value === 'tukar';
  f.qty.max = item.qty - item.returned;
  f.newVariantId.hidden = !tukar;
  f.newVariantId.required = tukar;
  f.method.hidden = tukar;
  const others = products.find(p => p.id === item.product_id)?.variants.filter(v => v.id !== item.variant_id && v.stock > 0) ?? [];
  f.newVariantId.replaceChildren(...others.map(v => el('option', { value: v.id, textContent: `${v.color} · ${v.size} (stok ${v.stock})` })));
  $('#retur-info').textContent = tukar
    ? (others.length ? 'Harga tetap, tidak ada uang tambahan. Untuk ganti produk lain: retur, lalu jual baru.' : 'Tidak ada ukuran atau warna lain yang stoknya tersedia.')
    : 'Uang yang dikembalikan sudah memperhitungkan diskon. Ongkir tidak dikembalikan.';
}

let voidId = 0;
function openVoid(o) {
  voidId = o.id;
  $('#void').reset();
  $('#void-pesan').textContent = '';
  $('#void-judul').textContent = `Batalkan #${o.id} · ${rp(o.total)}`;
  $('#d-void').showModal();
}

let passwordUser = null; // null = password sendiri, selain itu akun kasir yang direset admin
function openPassword(user) {
  passwordUser = user;
  const f = $('#password');
  f.reset();
  f.elements.old.hidden = !!user;
  f.elements.old.required = !user;
  $('#password-pesan').textContent = '';
  $('#password-judul').textContent = user ? `Password baru untuk ${user.username}` : 'Ganti password';
  $('#d-password').showModal();
}

let variantKey = '';
function drawVariants() {
  const p = products.find(x => x.id === Number($('#varian-produk').value));
  if (!p) return;
  // Digambar ulang hanya bila varian berubah (bukan stoknya), supaya ketikan tidak hilang.
  const key = JSON.stringify([p.id, p.variants.map(v => [v.id, v.sku, v.size, v.color, v.hex])]);
  if (key === variantKey) return;
  variantKey = key;
  const opsi = values => values.map(v => el('option', { value: v, textContent: v }));
  $('#nama-warna').elements.from.replaceChildren(...opsi([...new Set(p.variants.map(v => v.color))]));
  $('#nama-ukuran').elements.from.replaceChildren(...opsi([...new Set(p.variants.map(v => v.size))].sort(urutUkuran)));
  isiHex();
  const aksi = (url, data) => run(async () => { await api(url, data); await refresh(); });
  $('#daftar-varian').replaceChildren(...p.variants.map(v => {
    const sku = el('input', { value: v.sku, maxLength: 40 });
    sku.setAttribute('aria-label', `SKU ${v.color} ${v.size}`);
    return el('div', { className: 'baris-varian' }, el('span', {}, `${v.color} · ${v.size}`), sku,
      el('button', { type: 'button', className: 'alt', textContent: 'Simpan SKU', onclick: () => aksi('/api/admin/varian/sku', { variantId: v.id, sku: sku.value }) }),
      el('button', { type: 'button', className: 'alt', textContent: 'Hapus', onclick: () => {
        if (confirm(`Hapus varian ${v.color} ${v.size}? Stok ${v.stock} ikut terhapus.`)) aksi('/api/admin/varian/hapus', { variantId: v.id });
      } }));
  }));
}

// Isi pemilih warna bulatan sesuai warna yang sedang dipilih.
function isiHex() {
  const p = products.find(x => x.id === Number($('#varian-produk').value));
  const f = $('#nama-warna').elements;
  const color = f.from.value;
  const hex = p?.variants.find(v => v.color === color)?.hex || WARNA[color.toLowerCase()] || '#9a9a9a';
  f.hex.value = hex.length === 4 ? `#${[...hex.slice(1)].map(c => c + c).join('')}` : hex;
}

let lastProducts = '';
const opsiProduk = p => el('option', { value: p.id, textContent: p.hidden ? `${p.name} (disembunyikan)` : p.name });
function fillEdit() {
  const p = products.find(x => x.id === Number($('#ubah-produk').value));
  if (!p) return;
  const f = $('#ubah');
  f.elements.name.value = p.name; f.price.value = p.price; if (![...f.category.options].some(o => o.value === p.category)) f.category.add(new Option(p.category));
  $('#sembunyi').textContent = p.hidden ? 'Tampilkan lagi' : 'Sembunyikan produk';
  f.elements.cost.value = p.cost || '';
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
      stat('Rata-rata', rp(r.count ? Math.round(r.revenue / r.count) : 0)), stat('Diskon', rp(r.discount)), stat('Retur', rp(r.returned))),
    el('section', { className: 'card' }, el('h2', {}, 'Laba kotor'),
      baris('Penjualan barang (sesudah diskon, tanpa ongkir)', rp(r.profit.sales)),
      baris('Harga modal', `−${rp(r.profit.cost)}`),
      el('div', { className: 'row' }, el('strong', {}, 'Laba kotor'), el('strong', {}, rp(r.profit.gross))),
      !!r.profit.unknown && el('p', { className: 'muted' }, `Belum termasuk penjualan ${rp(r.profit.unknown)} yang harga modalnya belum diisi saat terjual.`),
      el('p', { className: 'muted' }, 'Belum dikurangi biaya operasional seperti sewa, gaji, dan listrik.')),
    el('section', { className: 'card' }, el('h2', {}, 'Omzet per hari (hari yang ada penjualan)'),
      el('div', { className: 'grafik' }, ...r.daily.map(d => {
        const bar = el('i');
        bar.style.height = `${Math.round(Math.max(0, d.revenue) / max * 100)}px`;
        return el('div', { title: rp(d.revenue) }, bar, el('small', {}, d.day.slice(5)));
      }))),
    el('div', { className: 'kelola' }, list('Terlaris', r.top.map(t => [t.name, `${t.qty} pcs`])),
      list('Laba terbesar', r.profit.top.map(t => [t.name, rp(t.profit)])),
      list('Per metode bayar (sebelum retur)', r.methods.map(m => [m.method, rp(m.revenue)])),
      list('Stok menipis (≤ 3)', r.low.map(v => [`${v.sku} ${v.name}`, String(v.stock)]))),
  );
}

async function drawHistory() {
  const id = $('#riwayat-produk').value;
  const rows = await api(`/api/admin/riwayat-stok${id ? `/${id}` : ''}`);
  if (id !== $('#riwayat-produk').value) return; // pilihan sudah diganti selagi memuat
  isi($('#daftar-riwayat'), ...(rows.length ? rows.map(r => el('div', { className: 'riwayat' },
    baris(r.label, `${r.delta > 0 ? '+' : '−'}${Math.abs(r.delta)} → ${r.after}`),
    el('div', { className: 'muted' }, [jam(r.at), r.reason + (r.order_id ? ` #${r.order_id}` : ''), r.user, r.note].filter(Boolean).join(' · ')),
  )) : [el('p', { className: 'muted' }, 'Belum ada perubahan stok yang tercatat.')]));
}

async function drawUsers() {
  const users = await api('/api/admin/pengguna');
  $('#daftar-akun').replaceChildren(...users.map(u => el('div', { className: 'row' },
    el('span', {}, `${u.username}${u.active ? '' : ' (nonaktif)'}`),
    el('span', { className: 'pilih' },
      el('button', { type: 'button', className: 'alt', textContent: 'Ganti password', onclick: () => openPassword(u) }),
      el('button', { type: 'button', className: 'alt', textContent: u.active ? 'Nonaktifkan' : 'Aktifkan',
        onclick: () => run(async () => { await api('/api/admin/pengguna/ubah', { id: u.id }); await drawUsers(); }) })))));
  $('#pengaturan').elements.diskonKasir.value = (await api('/api/admin/pengaturan')).diskonKasir;
  $('#pengaturan-hasil').textContent = '';
  const b = await api('/api/admin/backup');
  $('#backup-info').textContent = !b.aktif ? 'Backup otomatis dimatikan.'
    : b.galat ? `Backup otomatis GAGAL: ${b.galat}`
      : `Otomatis tiap ${b.jam} jam. Terakhir: ${b.terakhir ? jam(b.terakhir) : 'belum ada'}. Tersimpan ${b.jumlah} dari maksimal ${b.simpan} salinan di server.`;
}

async function refresh() {
  me = await api('/api/kasir/saya');
  $('#siapa').textContent = `· ${me.name}`;
  for (const b of document.querySelectorAll('.admin')) b.hidden = me.role !== 'admin';
  const [list, orders, shift, found] = await Promise.all([api('/api/kasir/produk'), api('/api/kasir/pesanan'), api('/api/kasir/shift'),
    dicari ? api(`/api/kasir/pesanan/${dicari}`) : null]);
  $('#ganti-password').hidden = me.role === 'admin';
  $('#suara').hidden = false;
  $('#jual').discount.placeholder = me.maxDiskon == null ? 'Diskon manual (Rp)' : `Diskon manual (Rp), maks. ${me.maxDiskon}%`;
  if (JSON.stringify(list) !== lastProducts) {
    lastProducts = JSON.stringify(list);
    products = list;
    drawProducts();
    const chosen = $('#pilih-varian').value;
    $('#pilih-varian').replaceChildren(...list.flatMap(p => p.variants.map(v =>
      el('option', { value: v.id, textContent: `${v.sku} — ${p.name} (stok ${v.stock})` }))));
    if (chosen) $('#pilih-varian').value = chosen;
    const product = $('#pilih-produk').value;
    $('#pilih-produk').replaceChildren(...list.map(opsiProduk));
    if (product) $('#pilih-produk').value = product;
    const edited = $('#ubah-produk').value;
    $('#ubah-produk').replaceChildren(...list.map(opsiProduk));
    if (edited) $('#ubah-produk').value = edited;
    const dipilih = $('#warna-produk').value;
    $('#warna-produk').replaceChildren(...list.map(opsiProduk));
    if (dipilih) $('#warna-produk').value = dipilih;
    // Isian stok hanya digambar ulang bila produk atau ukurannya berubah, supaya ketikan tidak hilang.
    drawColorForm();
    const terpilih = $('#ukuran-produk').value;
    $('#ukuran-produk').replaceChildren(...list.map(opsiProduk));
    if (terpilih) $('#ukuran-produk').value = terpilih;
    drawSizeForm();
    fillEdit();
    const varian = $('#varian-produk').value;
    $('#varian-produk').replaceChildren(...list.map(opsiProduk));
    if (varian) $('#varian-produk').value = varian;
    drawVariants();
    drawPhotos();
    const riwayat = $('#riwayat-produk').value;
    $('#riwayat-produk').replaceChildren(el('option', { value: '', textContent: 'Semua produk' }), ...list.map(opsiProduk));
    $('#riwayat-produk').value = riwayat;
    // Stok berubah berarti ada catatan baru.
    if (!$('#tab-kelola').hidden) await drawHistory();
  }
  drawOrders(orders, found);
  cekPesananBaru(orders);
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
  await api('/api/admin/stok', { variantId: Number(data.variantId), delta: Number(data.delta), note: data.note });
  form.delta.value = '';
  form.elements.note.value = '';
  await refresh();
});

submit('#ubah', async data => {
  await api('/api/admin/produk/ubah', { ...data, id: Number(data.id), price: Number(data.price), cost: Number(data.cost) });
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

submit('#cari-pesanan', async data => {
  const id = Number(data.id);
  await api(`/api/kasir/pesanan/${id}`); // nomor yang tidak ada tidak mengubah daftar
  dicari = id;
  await refresh();
});
$('#semua-pesanan').onclick = () => run(async () => { dicari = 0; $('#cari-pesanan').reset(); await refresh(); });

// Pesan galat dialog tampil di dalam dialog, bukan di halaman yang tertutup.
for (const b of document.querySelectorAll('[data-tutup]')) b.onclick = () => b.closest('dialog').close();
function dialogSubmit(id, fn) {
  $(id).onsubmit = async e => {
    e.preventDefault();
    const button = e.submitter;
    button.disabled = true;
    try { await fn(Object.fromEntries(new FormData(e.target)), e.target); }
    catch (err) { $(`${id}-pesan`).textContent = err.message; }
    finally { button.disabled = false; }
  };
}
dialogSubmit('#void', async data => {
  const { untracked } = await api(`/api/admin/pesanan/${voidId}/void`, { reason: data.reason, restock: data.restock === 'on' });
  $('#d-void').close();
  await refresh();
  say(untracked ? 'Penjualan dibatalkan. Kas asalnya sudah ditutup dan kasmu belum dibuka, jadi pengembalian uang ini tidak tercatat di kas mana pun.' : 'Penjualan dibatalkan.');
});
dialogSubmit('#password', async data => {
  if (passwordUser) await api('/api/admin/pengguna/password', { id: passwordUser.id, password: data.password });
  else await api('/api/kasir/password', { old: data.old, password: data.password });
  $('#d-password').close();
  say('Password diganti.');
});
$('#ganti-password').onclick = () => openPassword(null);
dialogSubmit('#retur', async data => {
  if (!confirm(data.kind === 'tukar' ? 'Proses tukar barang?' : 'Proses retur dan kembalikan uang?')) return;
  const { amount, untracked } = await api(`/api/kasir/pesanan/${returnOrder.id}/retur`, { kind: data.kind, itemId: Number(data.itemId),
    qty: Number(data.qty), newVariantId: Number(data.newVariantId), method: data.method, reason: data.reason, restock: data.restock === 'on' });
  $('#d-retur').close();
  await refresh();
  say(data.kind === 'tukar' ? 'Barang ditukar.' : `Retur dicatat. Kembalikan ${rp(amount)} ke pembeli.${untracked ? ' Kasmu belum dibuka, jadi tidak tercatat di kas mana pun.' : ''}`);
});
$('#retur').elements.kind.onchange = drawReturn;
$('#retur').elements.itemId.onchange = drawReturn;

// Pemberitahuan pesanan baru. Yang sudah ada saat halaman dibuka tidak dibunyikan.
let dikenal = null;
let audio = null;
let bersuara = true;
try { bersuara = localStorage.getItem('suara') !== 'mati'; } catch {}
const labelSuara = () => { $('#suara').textContent = bersuara ? '🔔 Suara nyala' : '🔕 Suara mati'; };
// Browser baru mengizinkan suara setelah halaman disentuh.
const siapkanSuara = () => { try { audio ??= new AudioContext(); audio.resume(); } catch {} };
document.addEventListener('pointerdown', siapkanSuara);
document.addEventListener('keydown', siapkanSuara);
function bunyi() {
  if (!bersuara || audio?.state !== 'running') return;
  [880, 1175].forEach((hz, i) => {
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    const mulai = audio.currentTime + i * 0.18;
    osc.frequency.value = hz;
    gain.gain.setValueAtTime(0.25, mulai);
    gain.gain.exponentialRampToValueAtTime(0.001, mulai + 0.16);
    osc.connect(gain).connect(audio.destination);
    osc.start(mulai);
    osc.stop(mulai + 0.16);
  });
}
$('#suara').onclick = () => {
  bersuara = !bersuara;
  try { localStorage.setItem('suara', bersuara ? 'nyala' : 'mati'); } catch {}
  labelSuara();
  siapkanSuara();
  setTimeout(bunyi, 100); // contoh bunyi saat dinyalakan
};
labelSuara();

const belumDilihat = new Map(); // kunci -> teks pemberitahuan
function cekPesananBaru(orders) {
  const kini = new Map();
  for (const o of orders) {
    if (o.source !== 'online' || o.status !== 'menunggu') continue;
    kini.set(`${o.id}`, `Pesanan baru #${o.id} · ${rp(o.total)}`);
    if (o.proof_at) kini.set(`${o.id}:${o.proof_at}`, `Bukti bayar masuk untuk #${o.id}`);
  }
  if (dikenal) {
    const baru = [...kini].filter(([k]) => !dikenal.has(k));
    for (const [k, teks] of baru) belumDilihat.set(k, teks);
    if (baru.length) bunyi();
  }
  dikenal = new Set(kini.keys());
  for (const k of belumDilihat.keys()) if (!kini.has(k)) belumDilihat.delete(k); // sudah ditangani
  if (!$('#tab-pesanan').hidden && !document.hidden) belumDilihat.clear();
  drawNotif();
}
function drawNotif() {
  $('#notif').hidden = !belumDilihat.size;
  $('#notif span').textContent = [...belumDilihat.values()].join(' · ');
  document.title = belumDilihat.size ? `(${belumDilihat.size}) Pesanan baru · Kasir` : 'Kasir';
}
$('#lihat-notif').onclick = () => {
  $('[data-tab="pesanan"]').click();
  $('#semua-pesanan').click();
  belumDilihat.clear();
  drawNotif();
};
submit('#pengaturan', async data => {
  await api('/api/admin/pengaturan', { diskonKasir: Number(data.diskonKasir) });
  $('#pengaturan-hasil').textContent = 'Batas disimpan.';
});
$('#sembunyi').onclick = () => run(async () => {
  const p = products.find(x => x.id === Number($('#ubah-produk').value));
  if (!p || (!p.hidden && !confirm(`Sembunyikan ${p.name} dari toko dan kasir?`))) return;
  await api('/api/admin/produk/sembunyi', { id: p.id });
  await refresh();
});
$('#varian-produk').onchange = drawVariants;
$('#riwayat-produk').onchange = () => run(drawHistory);
$('#nama-warna').elements.from.onchange = isiHex;
submit('#nama-warna', async (data, form) => {
  await api('/api/admin/varian/nama', { productId: Number($('#varian-produk').value), kind: 'color', from: data.from, to: data.to, hex: data.hex });
  form.elements.to.value = '';
  await refresh();
});
submit('#nama-ukuran', async (data, form) => {
  await api('/api/admin/varian/nama', { productId: Number($('#varian-produk').value), kind: 'size', from: data.from, to: data.to });
  form.elements.to.value = '';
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
    if (tab.dataset.tab === 'kelola') run(drawHistory);
    if (tab.dataset.tab === 'akun') run(drawUsers);
    if (tab.dataset.tab === 'voucher') run(drawVouchers);
  };
}

$('#cari').oninput = drawProducts;
$('#cari').onkeydown = e => {
  if (e.key !== 'Enter') return;
  e.preventDefault();
  const sku = e.target.value.trim().toUpperCase();
  for (const p of dijual()) {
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
