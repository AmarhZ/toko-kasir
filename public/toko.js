const MENU = {
  pria: { label: 'Laki-laki', items: ['Baju', 'Celana', 'Aksesoris'] },
  wanita: { label: 'Perempuan', items: ['Baju', 'Hijab', 'Celana', 'Rok', 'Aksesoris'] },
};

// Ikon subkategori (garis sederhana, grid 24x24).
const IKON = {
  Semua: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
  Baju: 'M8 3 3 6l2 5 2-1v11h10V10l2 1 2-5-5-3c-1 3-7 3-8 0Z',
  Celana: 'M6 3h12l1 18h-5l-2-12-2 12H5L6 3ZM6 6h12',
  Rok: 'M8 4h8l4 16c-5 2-11 2-16 0L8 4ZM8 7h8M11 7l-2 14M13 7l2 14',
  Hijab: 'M12 3c-4 0-6 3-6 7 0 4-1 7-3 10 6 2 12 2 18 0-2-3-3-6-3-10 0-4-2-7-6-7ZM12 7a3 4 0 1 0 0 8 3 4 0 0 0 0-8Z',
  Aksesoris: 'M5 9h14v11H5zM8 9V8a4 4 0 0 1 8 0v1',
};
function icon(d) {
  const make = tag => document.createElementNS('http://www.w3.org/2000/svg', tag);
  const svg = make('svg');
  svg.setAttribute('class', 'ikon');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = make('path');
  path.setAttribute('d', d);
  svg.append(path);
  return svg;
}

// Keranjang, daftar suka, dan token pesanan disimpan di browser pembeli.
const cart = new Map(baca('keranjang').map(l => [l.variantId, l]));
const liked = new Set(baca('suka'));
let products = [];
let shop = { ongkir: 0 };
let promos = [];
const cekVoucher = voucherChecker(() => drawCart());
let loaded = false;
const saring = { size: '', color: '', tersedia: false };
let saringHalaman = ''; // filter dikosongkan saat pindah ke menu lain

const like = {
  has: id => liked.has(id),
  toggle: id => {
    if (!liked.delete(id)) liked.add(id);
    simpan('suka', [...liked]);
    render();
  },
};

let toastTimer;
function add(p, v) {
  addToCart(cart, p, v);
  changed();
  $('#toast').textContent = `${p.name} (${v.size}, ${v.color}) ada di keranjang`;
  $('#toast').classList.add('tampil');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('#toast').classList.remove('tampil'), 2200);
  const badge = $('#jumlah-keranjang'); // putar ulang animasi lencana
  badge.classList.remove('denyut'); void badge.offsetWidth; badge.classList.add('denyut');
}

function changed() {
  simpan('keranjang', [...cart.values()]);
  drawCart();
}

function drawCart() {
  const lines = [...cart.values()];
  const count = lines.reduce((n, l) => n + l.qty, 0);
  $('#jumlah-keranjang').textContent = count || '';
  const stockOf = id => products.flatMap(p => p.variants).find(v => v.id === id)?.stock ?? 0;
  const step = (l, d) => { l.qty += d; if (l.qty <= 0) cart.delete(l.variantId); changed(); };
  const button = (text, label, onclick, disabled) => {
    const b = el('button', { type: 'button', className: 'alt', textContent: text, onclick, disabled });
    b.setAttribute('aria-label', label);
    return b;
  };
  $('#keranjang').replaceChildren(...(lines.length ? [
    ...lines.map(l => el('div', { className: 'row baris' },
      el('span', {}, el('div', {}, l.name), el('div', { className: 'muted' }, `${rp(l.price)} × ${l.qty} = ${rp(l.price * l.qty)}`)),
      el('span', { className: 'row' },
        button('−', `Kurangi ${l.name}`, () => step(l, -1)),
        button('+', `Tambah ${l.name}`, () => step(l, 1), l.qty >= stockOf(l.variantId))))),
    el('strong', {}, `Total barang ${rp(cartTotal(cart))}`),
  ] : [el('p', {}, 'Keranjang masih kosong.'), el('a', { href: '#/', textContent: 'Mulai belanja' })]));
  $('#pesan-tombol').disabled = !lines.length;
  const send = $('#delivery').value === 'kirim';
  $('#alamat').hidden = !send;
  $('#alamat').required = send;
  $('#ongkir').textContent = send ? `Ongkir ${rp(shop.ongkir)}` : '';

  const v = cekVoucher($('#voucher').value, cart);
  $('#voucher-info').textContent = v.message;
  const total = cartTotal(cart);
  const ongkir = send ? shop.ongkir : 0;
  const row = (a, b) => el('div', { className: 'row' }, el('span', {}, a), el('span', {}, b));
  isi($('#rincian'), ...(lines.length ? [
    row('Barang', rp(total)),
    v.discount > 0 && row(`Voucher ${v.code}`, `−${rp(v.discount)}`),
    ongkir > 0 && row('Ongkir', rp(ongkir)),
    el('strong', {}, row('Total bayar', rp(total - v.discount + ongkir))),
  ] : []));
  drawPromos();
}

function pakai(code) {
  $('#voucher').value = code;
  if (route().page !== 'keranjang') location.hash = '#/keranjang';
  else drawCart();
}

function drawPromos() {
  const kartu = v => el('div', { className: 'promo' },
    el('span', {}, el('strong', {}, v.code), el('span', { className: 'muted' }, ketVoucher(v))),
    el('button', { type: 'button', className: 'alt', textContent: 'Pakai', onclick: () => pakai(v.code) }));
  isi($('#promo-beranda'), promos.length && el('h2', { className: 'seksi' }, 'Promo'),
    promos.length && el('div', { className: 'daftar-promo' }, ...promos.map(kartu)));
  isi($('#promo-keranjang'), ...promos.map(kartu));
}

/* ---------- Halaman produk ---------- */

// Teks tersimpan: baris pertama judul kolom, mis. "Ukuran; Panjang\nS; 68".
function panduanUkuran(p) {
  const [head, ...rows] = p.size_chart.split('\n').map(l => l.split(';').map(c => c.trim()));
  const baris = (cells, tag) => el('tr', {}, ...cells.map(c => el(tag, { textContent: c })));
  isi($('#panduan'),
    el('div', { className: 'row' }, el('h2', {}, 'Panduan ukuran'),
      el('button', { type: 'button', className: 'link', textContent: 'Tutup', onclick: () => $('#panduan').close() })),
    el('p', { className: 'muted' }, p.name),
    el('div', { className: 'gulir' }, el('table', { className: 'ukuran' },
      el('thead', {}, baris(head, 'th')), el('tbody', {}, ...rows.map(r => baris(r, 'td'))))),
    el('p', { className: 'muted' }, 'Ukur pakaian yang sudah pas di badanmu, lalu bandingkan dengan tabel ini.'),
    shop.wa && el('a', { href: waLink(shop.wa, `Halo ${shop.name}, saya masih bingung memilih ukuran ${p.name}.`), target: '_blank', rel: 'noopener', textContent: 'Masih ragu? Tanya lewat WhatsApp' }),
  );
  history.pushState({ panduan: true }, ''); // tombol "back" menutup panduan, bukan meninggalkan produk
  $('#panduan').showModal();
}

function jejak(p) {
  const gender = p.gender !== 'unisex' ? p.gender : saringHalaman;
  const menu = MENU[gender];
  return [
    el('a', { href: '#/', textContent: 'Beranda' }),
    ...(menu ? [' › ', el('a', { href: `#/${gender}`, textContent: menu.label })] : []),
    ...(menu?.items.includes(p.category) ? [' › ', el('a', { href: `#/${gender}/${p.category.toLowerCase()}`, textContent: p.category })] : []),
  ];
}

// Foto besar dengan deretan foto kecil di bawahnya.
function galeri(p) {
  let pilih = fotoPilihan.get(p.id);
  if (!p.photos.includes(pilih)) pilih = p.photo;
  const besar = foto(p, pilih);
  const kecil = p.photos.map((id, i) => {
    const b = el('button', { type: 'button', onclick: () => {
      fotoPilihan.set(p.id, id);
      besar.src = `/api/foto/${id}`;
      for (const other of kecil) other.setAttribute('aria-pressed', other === b);
    } }, foto(p, id));
    b.setAttribute('aria-label', `Foto ${i + 1}`);
    b.setAttribute('aria-pressed', id === pilih);
    return b;
  });
  return el('div', { className: 'galeri' }, el('div', { className: 'bingkai' }, besar, likeButton(p, like)),
    kecil.length > 1 && el('div', { className: 'thumbs' }, ...kecil));
}

const fotoPilihan = new Map(); // productId -> foto yang sedang dilihat

function drawDetail(id) {
  const box = $('#hal-detail');
  const p = products.find(x => x.id === id);
  if (!p) {
    return isi(box, el('p', {}, loaded ? 'Produk tidak ditemukan.' : 'Memuat…'),
      loaded && el('a', { href: '#/', textContent: 'Kembali ke beranda' }));
  }
  const info = el('div', { className: 'info' });
  const redraw = () => {
    const v = varianAktif(p, saring);
    const pick = variantPicker(p, v, redraw);
    const tanya = `Halo ${shop.name}, saya mau tanya tentang ${p.name} (${v.size}, ${v.color}).`;
    isi(info,
      el('p', { className: 'jejak' }, ...jejak(p)),
      el('h1', {}, p.name),
      el('div', { className: 'harga' }, rp(p.price)),
      el('div', { className: 'muted' }, `Warna: ${v.color}`),
      pick.colors,
      el('div', { className: 'row' }, el('span', { className: 'muted' }, `Ukuran: ${v.size}`),
        !!p.size_chart && el('button', { type: 'button', className: 'link', textContent: 'Panduan ukuran', onclick: () => panduanUkuran(p) })),
      pick.sizes,
      el('p', { className: v.stock && v.stock <= 3 ? 'sisa' : 'muted' }, !v.stock ? 'Habis' : v.stock <= 3 ? `Tinggal ${v.stock} lagi` : `Stok ${v.stock}`),
      el('button', { type: 'button', className: 'tambah', textContent: v.stock ? 'Tambah ke keranjang' : 'Habis', disabled: !v.stock, onclick: () => add(p, v) }),
      shop.wa && el('a', { className: 'tombol garis', href: waLink(shop.wa, tanya), target: '_blank', rel: 'noopener', textContent: 'Tanya via WhatsApp' }),
      el('p', {}, p.description || 'Belum ada deskripsi.'),
      el('details', { open: true },
        el('summary', {}, 'Pengambilan & pengiriman'),
        el('ul', {}, ...[
          'Ambil di toko tanpa biaya tambahan',
          shop.name !== undefined && (shop.ongkir ? `Kirim ke alamat: ongkir ${rp(shop.ongkir)} per pesanan` : 'Kirim ke alamat: gratis ongkir'),
          'Pesanan yang belum dibayar dalam 24 jam otomatis batal',
          shop.retur,
        ].filter(Boolean).map(t => el('li', {}, t)))),
    );
  };
  redraw();
  const mirip = x => x.id !== p.id && stokTotal(x) > 0 && (x.gender === p.gender || [x.gender, p.gender].includes('unisex'));
  const terkait = [...products.filter(x => mirip(x) && x.category === p.category),
    ...products.filter(x => mirip(x) && x.category !== p.category)].slice(0, 4);
  isi(box,
    el('div', { className: 'detail-produk' }, galeri(p), info),
    terkait.length && el('h2', { className: 'seksi' }, 'Produk terkait'),
    terkait.length && el('div', { className: 'grid' }, ...terkait.map(x => productCard(x, add, { link: true, like }))),
  );
}

/* ---------- Pesanan saya ---------- */

async function drawOrders() {
  const box = $('#daftar-pesanan');
  const tokens = baca('pesanan');
  if (!tokens.length) return isi(box, el('p', {}, 'Belum ada pesanan dari perangkat ini.'), el('a', { href: '#/', textContent: 'Mulai belanja' }));
  const hasil = await Promise.all(tokens.map(token => api(`/api/pesanan/${token}`).then(o => ({ token, o }), error => ({ token, error }))));
  const hilang = hasil.filter(h => h.error?.status === 404).map(h => h.token);
  if (hilang.length) simpan('pesanan', baca('pesanan').filter(t => !hilang.includes(t)));
  isi(box,
    ...hasil.filter(h => h.o).map(({ token, o }) => el('a', { className: 'card pesanan', href: `/pesanan?t=${token}` },
      el('div', { className: 'row' }, el('strong', {}, `Pesanan #${o.id}`),
        el('span', { className: `status ${o.status}` }, o.progress ? namaProgres(o)[urutanProgres(o)] : STATUS[o.status])),
      el('div', { className: 'muted' }, new Date(o.created_at).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' })),
      el('div', {}, o.items.map(i => `${i.name} × ${i.qty}`).join(', ')),
      el('div', { className: 'row' }, el('strong', {}, rp(o.total)), el('span', {}, 'Lihat status →')))),
    hasil.some(h => h.error && h.error.status !== 404) && el('p', { className: 'msg' }, 'Sebagian pesanan gagal dimuat, coba lagi nanti.'),
    el('button', { type: 'button', className: 'link', textContent: 'Hapus riwayat di perangkat ini', onclick: () => {
      if (!confirm('Hapus daftar ini dari perangkat? Pesanannya sendiri tidak dibatalkan.')) return;
      simpan('pesanan', []);
      render();
    } }),
  );
}

/* ---------- Daftar produk dan filter ---------- */

function kosongkanSaring() {
  Object.assign(saring, { size: '', color: '', tersedia: false });
  pilihan.clear();
}

function drawSaring(base) {
  const sizes = [...new Set([...base.flatMap(p => p.variants.map(v => v.size)), saring.size].filter(Boolean))].sort(urutUkuran);
  const colors = [...new Set([...base.flatMap(p => p.variants.map(v => v.color)), saring.color].filter(Boolean))];
  const set = (key, value) => { saring[key] = value; pilihan.clear(); render(); };
  const label = text => el('span', { className: 'muted' }, text);
  isi($('#saring'),
    sizes.length > 1 && el('div', { className: 'pilih' }, label('Ukuran'),
      ...sizes.map(s => chip(s, saring.size === s, () => set('size', saring.size === s ? '' : s)))),
    colors.length > 1 && el('div', { className: 'pilih' }, label('Warna'),
      ...colors.map(c => swatch(c, saring.color === c, () => set('color', saring.color === c ? '' : c),
        base.flatMap(p => p.variants).find(v => v.color === c && v.hex)?.hex))),
    base.length > 0 && el('div', { className: 'pilih' }, chip('Stok tersedia', saring.tersedia, () => set('tersedia', !saring.tersedia))),
    !!(saring.size || saring.color || saring.tersedia) && el('button', { type: 'button', className: 'link', textContent: 'Hapus filter',
      onclick: () => { kosongkanSaring(); render(); } }),
  );
}

// Animasi masuk hanya saat pindah halaman, bukan setiap kali daftar digambar ulang.
let animTimer;
function animate() {
  document.body.classList.add('masuk');
  clearTimeout(animTimer);
  animTimer = setTimeout(() => document.body.classList.remove('masuk'), 1200);
}

// Rute: #/  #/pria  #/wanita/rok  #/produk/3  #/cari  #/suka  #/keranjang  #/pesanan
function route() {
  const [page = '', sub = ''] = location.hash.replace(/^#\/?/, '').split('/');
  return { page, sub };
}

function render() {
  const { page, sub } = route();
  for (const a of document.querySelectorAll('[data-nav]')) a.classList.toggle('aktif', a.dataset.nav === page);
  $('#jumlah-suka').textContent = products.filter(p => liked.has(p.id)).length || '';
  $('#nav-pesanan').hidden = !baca('pesanan').length;

  const menu = MENU[page];
  $('#sub').hidden = !menu;
  if (menu) {
    $('#sub').replaceChildren(...['', ...menu.items].map(item => el('a', {
      href: item ? `#/${page}/${item.toLowerCase()}` : `#/${page}`,
      className: sub === item.toLowerCase() ? 'aktif' : '',
    }, icon(IKON[item || 'Semua']), item || 'Semua')));
  }

  const daftar = !!menu || page === 'cari' || page === 'suka';
  const home = !daftar && !['keranjang', 'produk', 'pesanan'].includes(page);
  $('#hal-beranda').hidden = !home;
  $('#hal-produk').hidden = !daftar;
  $('#hal-detail').hidden = page !== 'produk';
  $('#hal-keranjang').hidden = page !== 'keranjang';
  $('#hal-pesanan').hidden = page !== 'pesanan';
  $('#cari').hidden = page !== 'cari';
  if (page === 'keranjang') return drawCart();
  if (page === 'produk') return drawDetail(Number(sub));
  if (page === 'pesanan') return drawOrders();
  if (home) {
    const newest = filterProducts([...products], { sort: 'baru' }).slice(0, 4);
    return isi($('#terbaru'), ...newest.map(p => productCard(p, add, { link: true, like })));
  }

  if (page !== saringHalaman) { saringHalaman = page; kosongkanSaring(); }
  const item = menu?.items.find(i => i.toLowerCase() === sub);
  let base = products;
  if (menu) base = base.filter(p => (p.gender === page || p.gender === 'unisex') && (item ? p.category === item : menu.items.includes(p.category)));
  if (page === 'suka') base = base.filter(p => liked.has(p.id));
  const q = page === 'cari' ? $('#cari').value : '';
  base = filterProducts([...base], { q, sort: $('#urut').value });
  drawSaring(base);
  const tampil = base.filter(p => p.variants.some(v => cocok(v, saring)));

  $('#judul').textContent = menu ? `${menu.label}${item ? ` · ${item}` : ''}` : { cari: 'Cari produk', suka: 'Produk yang disukai' }[page];
  const kosong = !loaded ? 'Memuat…' : base.length ? 'Tidak ada produk yang cocok dengan filter ini.'
    : page === 'suka' ? 'Belum ada produk yang disukai. Tekan ♡ pada produk.'
    : q ? 'Tidak ada produk yang cocok dengan pencarian.' : 'Belum ada produk di sini.';
  $('#info').textContent = tampil.length ? `${tampil.length} produk` : kosong;
  isi($('#produk'), ...tampil.map(p => productCard(p, add, { link: true, like, filter: saring })));
}

async function refresh() {
  products = await api('/api/produk');
  loaded = true;
  syncCart(cart, products);
  promos = await api('/api/promo');
  render();
  changed();
}

// Tombol "back" dari halaman produk mengembalikan posisi gulir daftar.
const posisi = new Map();
history.scrollRestoration = 'manual';
window.onhashchange = e => {
  const dari = new URL(e.oldURL).hash;
  posisi.set(dari, window.scrollY);
  $('#panduan').close();
  $('#pesan').textContent = '';
  render();
  const kembali = dari.startsWith('#/produk/') && route().page !== 'produk';
  window.scrollTo({ top: kembali ? posisi.get(location.hash) ?? 0 : 0, behavior: 'instant' });
  if (!kembali) animate();
  if (!kembali && route().page === 'cari') $('#cari').focus();
};
window.addEventListener('popstate', () => $('#panduan').close());
$('#panduan').onclose = () => { if (history.state?.panduan) history.back(); };
$('#cari').oninput = render;
$('#urut').onchange = render;
$('#delivery').onchange = drawCart;
$('#pakai-voucher').onclick = drawCart;
$('#voucher').onchange = drawCart;
$('#voucher').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); drawCart(); } }; // Enter tidak langsung memesan

$('#checkout').onsubmit = async e => {
  e.preventDefault();
  $('#pesan').textContent = '';
  const button = $('#pesan-tombol');
  button.disabled = true; // cegah pesanan dobel
  try {
    const data = Object.fromEntries(new FormData(e.target));
    const { token } = await api('/api/pesanan', { ...data, items: [...cart.values()] });
    ingatPesanan(token);
    cart.clear();
    simpan('keranjang', []);
    e.target.elements.voucher.value = '';
    location.href = `/pesanan?t=${token}`;
  } catch (err) {
    $('#pesan').textContent = err.message;
    await refresh();
  }
};

// Kembali dengan tombol "back" setelah memesan: muat ulang isi keranjang.
window.onpageshow = e => { if (e.persisted) location.reload(); };

animate();
api('/api/toko').then(s => {
  shop = s;
  $('#nama').textContent = s.name;
  $('#nama-kaki').textContent = s.name;
  document.title = s.name;
  drawCart();
  if (route().page === 'produk') render();
});
render(); // tautan produk yang dibagikan langsung menampilkan "Memuat…"
refresh();
