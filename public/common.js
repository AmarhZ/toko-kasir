// Dipakai halaman toko, pesanan, dan kasir. Semua teks dipasang lewat DOM (aman dari XSS).
const $ = s => document.querySelector(s);
const rp = n => 'Rp' + n.toLocaleString('id-ID');

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter(c => c !== null && c !== undefined && c !== false));
  return node;
}

// Ganti isi kotak; bagian bersyarat yang kosong (false, 0, '') dilewati.
const isi = (box, ...nodes) => box.replaceChildren(...nodes.filter(Boolean));

async function api(url, data) {
  const res = await fetch(url, data && {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
  });
  const json = await res.json();
  if (!res.ok) throw Object.assign(new Error(json.error), { status: res.status });
  return json;
}

// Simpanan di browser ini saja. Bisa tidak tersedia (mode privat), jadi jangan sampai error.
const baca = key => { try { return JSON.parse(localStorage.getItem(key)) || []; } catch { return []; } };
const simpan = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch {} };
const ingatPesanan = token => simpan('pesanan', [token, ...baca('pesanan').filter(t => t !== token)].slice(0, 20));

const STATUS = { menunggu: 'Menunggu pembayaran', lunas: 'Lunas', batal: 'Dibatalkan' };
const namaProgres = o => ['Diproses', o.delivery === 'ambil' ? 'Siap diambil' : 'Dikirim', 'Selesai'];
const urutanProgres = o => ['diproses', 'siap', 'selesai'].indexOf(o.progress);
const waLink = (nomor, teks) => `https://wa.me/${nomor}?text=${encodeURIComponent(teks)}`;

// Perkecil foto ke maks. 800px dan ubah ke JPEG sebelum dikirim.
async function shrinkPhoto(file, max = 800) {
  const image = await createImageBitmap(file).catch(() => { throw new Error('File foto tidak bisa dibaca'); });
  const scale = Math.min(1, max / Math.max(image.width, image.height));
  const canvas = el('canvas', { width: Math.round(image.width * scale), height: Math.round(image.height * scale) });
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff'; // latar transparan (PNG) jadi putih
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.8);
}

// Keranjang: Map variantId -> {variantId, name, price, qty}
function addToCart(cart, product, variant) {
  const line = cart.get(variant.id) || { variantId: variant.id, name: `${product.name} (${variant.size}, ${variant.color})`, price: product.price, qty: 0 };
  if (line.qty < variant.stock) line.qty++;
  cart.set(variant.id, line);
}

const cartTotal = cart => [...cart.values()].reduce((sum, l) => sum + l.price * l.qty, 0);

// Cocokkan keranjang tersimpan dengan harga dan stok terbaru. true bila ada yang berubah.
function syncCart(cart, products) {
  let berubah = false;
  for (const [id, line] of cart) {
    const p = products.find(x => x.variants.some(v => v.id === id));
    const v = p?.variants.find(x => x.id === id);
    if (!v?.stock) {
      cart.delete(id);
      berubah = true;
      continue;
    }
    const qty = Math.min(line.qty, v.stock);
    berubah ||= qty !== line.qty || p.price !== line.price;
    Object.assign(line, { price: p.price, qty });
  }
  return berubah;
}

function renderCart(box, cart, onChange) {
  box.replaceChildren(...[...cart.values()].map(l => el('div', { className: 'row' },
    el('span', {}, `${l.name} × ${l.qty}`),
    el('button', { type: 'button', className: 'alt', textContent: '−', onclick: () => {
      if (--l.qty === 0) cart.delete(l.variantId);
      onChange();
    } }),
  )), el('strong', {}, `Total ${rp(cartTotal(cart))}`));
}

const WARNA = { hitam: '#222', putih: '#fff', merah: '#b3262d', biru: '#2456a6', navy: '#1f2a4d', krem: '#dccfae', abu: '#9a9a9a', hijau: '#3f6b4a', kuning: '#e8c547', coklat: '#7a5436', pink: '#e8a0b4' };
const ILUSTRASI = ['Baju', 'Celana', 'Rok', 'Hijab', 'Aksesoris'];
const URUTAN_UKURAN = ['XXS', 'XS', 'S', 'M', 'L', 'XL', 'XXL', '3XL', 'ALL SIZE'];
const stokTotal = p => p.variants.reduce((n, v) => n + v.stock, 0);
const pilihan = new Map(); // productId -> variantId, supaya pilihan tidak hilang saat daftar dimuat ulang

function urutUkuran(a, b) {
  const rank = s => { const i = URUTAN_UKURAN.indexOf(s.toUpperCase()); return i < 0 ? 99 : i; };
  return rank(a) - rank(b) || a.localeCompare(b, 'id', { numeric: true });
}

const foto = (p, id = p.photo) => el('img', { className: 'foto', loading: 'lazy', alt: id ? p.name : `Ilustrasi ${p.category}`,
  src: id ? `/api/foto/${id}` : `/art-${ILUSTRASI.includes(p.category) ? p.category.toLowerCase() : 'baju'}.svg` });

// "10% (maks Rp20.000)" atau "Rp15.000", ditambah syarat bila ada.
function ketVoucher(v) {
  const potongan = v.type === 'persen' ? `${v.value}%${v.max_discount ? ` (maks ${rp(v.max_discount)})` : ''}` : rp(v.value);
  return [`Potongan ${potongan}`, v.min_total && `min. belanja ${rp(v.min_total)}`,
    v.expires && `sampai ${new Date(`${v.expires}T00:00`).toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric' })}`].filter(Boolean).join(' · ');
}

// Cek voucher ke server hanya bila kode atau isi keranjang berubah.
function voucherChecker(redraw) {
  let key = '';
  const state = { code: '', discount: 0, message: '' };
  return (code, cart) => {
    const kode = code.trim().toUpperCase();
    const items = [...cart.values()].map(l => ({ variantId: l.variantId, qty: l.qty }));
    const next = kode && items.length ? JSON.stringify([kode, items, cartTotal(cart)]) : '';
    if (next !== key) {
      key = next;
      Object.assign(state, { code: '', discount: 0, message: next ? 'Memeriksa voucher…' : '' });
      if (next) api('/api/voucher/cek', { code: kode, items }).then(
        r => ({ ...r, message: `Voucher ${r.code} dipakai: hemat ${rp(r.discount)}` }),
        e => ({ message: e.message }),
      ).then(r => { if (key === next) { Object.assign(state, r); redraw(); } });
    }
    return state;
  };
}

// Apakah varian lolos filter ukuran, warna, dan ketersediaan.
const cocok = (v, f) => (!f.size || v.size === f.size) && (!f.color || v.color === f.color) && (!(f.size || f.color || f.tersedia) || v.stock > 0);

// Varian yang ditampilkan: pilihan pembeli, lalu yang sesuai filter, lalu yang masih ada stoknya.
const varianAktif = (p, filter = {}) => p.variants.find(x => x.id === pilihan.get(p.id))
  || p.variants.find(x => x.stock > 0 && cocok(x, filter))
  || p.variants.find(x => x.stock > 0)
  || p.variants[0];

function chip(text, pressed, onclick, disabled = false) {
  const button = el('button', { type: 'button', className: 'chip', textContent: text, onclick, disabled });
  button.setAttribute('aria-pressed', pressed);
  return button;
}

// Warna berupa kotak contoh (atau teks bila nama warnanya tidak dikenal).
function swatch(color, pressed, onclick, custom) {
  const hex = custom || WARNA[color.toLowerCase()];
  const button = el('button', { type: 'button', className: hex ? 'swatch' : 'chip', title: color, textContent: hex ? '' : color, onclick });
  if (hex) button.style.backgroundColor = hex;
  button.setAttribute('aria-label', `Warna ${color}`);
  button.setAttribute('aria-pressed', pressed);
  return button;
}

// Tombol warna dan ukuran satu produk; redraw dipanggil setelah pilihan berubah.
function variantPicker(p, v, redraw) {
  const choose = next => { pilihan.set(p.id, next.id); redraw(); };
  const colors = [...new Set(p.variants.map(x => x.color))].map(color => {
    const same = p.variants.filter(x => x.color === color);
    return swatch(color, color === v.color, () => choose(same.find(x => x.size === v.size && x.stock > 0) || same.find(x => x.stock > 0) || same[0]), same[0].hex);
  });
  const sizes = p.variants.filter(x => x.color === v.color).sort((a, b) => urutUkuran(a.size, b.size)).map(x => chip(x.size, x.id === v.id, () => choose(x), x.stock === 0));
  return { colors: el('div', { className: 'pilih' }, ...colors), sizes: el('div', { className: 'pilih' }, ...sizes) };
}

// Kartu produk. link: nama dan foto membuka halaman produk. filter: pilihan awal mengikuti filter.
function productCard(p, onAdd, { link = false, like = null, filter } = {}) {
  const card = el('div', { className: 'card produk' });
  const ke = (node, props) => link ? el('a', { href: `#/produk/${p.id}`, ...props }, node) : node;
  const redraw = () => {
    const v = varianAktif(p, filter);
    const pick = variantPicker(p, v, redraw);
    isi(card,
      el('div', { className: 'bingkai' },
        ke(foto(p), { tabIndex: -1 }),
        stokTotal(p) <= 5 && el('span', { className: 'label', textContent: stokTotal(p) ? 'Stok menipis' : 'Habis' }),
        like && likeButton(p, like)),
      el('h3', {}, ke(p.name)),
      el('div', { className: 'harga' }, rp(p.price)),
      el('div', { className: 'muted' }, `Warna: ${v.color}`),
      pick.colors,
      el('div', { className: 'muted' }, `Ukuran: ${v.size} · stok ${v.stock}`),
      pick.sizes,
      el('button', { type: 'button', className: 'tambah', textContent: v.stock ? 'Tambah ke keranjang' : 'Habis', disabled: !v.stock, onclick: () => onAdd(p, v) }),
    );
  };
  redraw();
  return card;
}

// Filter dan urutkan daftar produk.
function filterProducts(products, { q = '', category = '', sort = '' }) {
  const needle = q.trim().toLowerCase();
  const list = products.filter(p => (!category || p.category === category) &&
    (!needle || p.name.toLowerCase().includes(needle) || p.variants.some(v => v.sku.toLowerCase().includes(needle))));
  if (sort === 'murah') list.sort((a, b) => a.price - b.price);
  if (sort === 'mahal') list.sort((a, b) => b.price - a.price);
  if (sort === 'baru') list.sort((a, b) => b.id - a.id);
  return list;
}

// Tombol kategori di atas daftar produk (kasir).
function renderCategories(box, products, current, onPick) {
  box.replaceChildren(...['', ...new Set(products.map(p => p.category))].map(c => chip(c || 'Semua', c === current, () => onPick(c))));
}

function likeButton(p, like) {
  const on = like.has(p.id);
  const button = el('button', { type: 'button', className: 'suka', textContent: on ? '♥' : '♡', onclick: () => like.toggle(p.id) });
  button.setAttribute('aria-pressed', on);
  button.setAttribute('aria-label', `Suka ${p.name}`);
  return button;
}
