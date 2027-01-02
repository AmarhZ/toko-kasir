const token = new URLSearchParams(location.search).get('t');

function steps(o) {
  const at = urutanProgres(o);
  return el('ol', { className: 'langkah' }, ...namaProgres(o).map((n, i) => el('li', { className: i <= at ? 'sudah' : '', textContent: n })));
}

// Tombol salin hanya ada bila browser mengizinkan (HTTPS atau localhost).
function salin(teks, label) {
  if (!teks || !navigator.clipboard) return null;
  const button = el('button', { type: 'button', className: 'alt', textContent: label });
  button.onclick = () => navigator.clipboard.writeText(teks).then(() => { button.textContent = 'Tersalin ✓'; }, () => {});
  return button;
}

// Dibuat sekali supaya file yang sudah dipilih tidak hilang saat halaman disegarkan.
const pilihBukti = el('input', { type: 'file', accept: 'image/*' });
pilihBukti.setAttribute('aria-label', 'Foto bukti bayar');
const infoBukti = el('p', { className: 'muted' });
const kirimBukti = el('button', { type: 'button', textContent: 'Kirim bukti' });
kirimBukti.onclick = async () => {
  const file = pilihBukti.files[0];
  if (!file) { infoBukti.textContent = 'Pilih foto atau tangkapan layar dulu.'; return; }
  kirimBukti.disabled = true;
  infoBukti.textContent = 'Mengirim…';
  try {
    let photo = await shrinkPhoto(file, 1200);
    if (photo.length > 600_000) photo = await shrinkPhoto(file); // foto kamera yang terlalu besar
    await api(`/api/pesanan/${token}/bukti`, { photo });
    pilihBukti.value = '';
    infoBukti.textContent = '';
    clearTimeout(jadwal);
    await tampil();
  } catch (err) {
    infoBukti.textContent = err.message;
  } finally {
    kirimBukti.disabled = false;
  }
};

const formBukti = o => el('div', { className: 'bukti' },
  el('strong', {}, o.proof_at ? 'Bukti terkirim ✓ Menunggu dicek toko.' : 'Sudah bayar? Kirim buktinya'),
  pilihBukti, kirimBukti, infoBukti);

let jadwal = 0;
let gambar = '';
async function tampil() {
  try {
    const [o, shop] = await Promise.all([api(`/api/pesanan/${token}`), api('/api/toko')]);
    ingatPesanan(token);
    // Tidak digambar ulang bila tidak ada yang berubah, supaya pilihan file tidak terganggu.
    if (JSON.stringify(o) === gambar) { jadwal = setTimeout(tampil, 10000); return; }
    const menunggu = o.status === 'menunggu';
    let bayar = null;
    if (menunggu && o.method === 'transfer') bayar = el('p', {}, `Transfer ke: ${shop.bank}`);
    if (menunggu && o.method === 'qris') {
      const img = el('img', { src: '/qris.png', alt: 'QRIS toko', width: 260 });
      img.onerror = () => img.replaceWith(el('p', {}, 'QRIS belum dipasang, hubungi toko.'));
      bayar = el('div', {}, el('p', {}, 'Scan QRIS berikut dan masukkan nominal persis:'), img);
    }
    const batas = o.expires_at && new Date(o.expires_at).toLocaleString('id-ID', { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
    const rekening = o.method === 'transfer' && shop.bank.match(/\d[\d -]{4,}\d/)?.[0].replace(/\D/g, '');
    const pesan = menunggu
      ? `Halo ${shop.name}, saya sudah membayar pesanan #${o.id} sebesar ${rp(o.total)}. Mohon dicek ya.`
      : `Halo ${shop.name}, saya mau tanya tentang pesanan #${o.id}.`;
    isi($('#isi'),
      el('h2', {}, `Pesanan #${o.id} — ${STATUS[o.status]}`),
      batas && el('p', { className: 'batas' }, `Bayar sebelum ${batas}`),
      ...o.items.map(i => el('div', {}, `${i.name} × ${i.qty} = ${rp(i.price * i.qty)}`)),
      !!o.discount && el('div', {}, `${o.voucher ? `Voucher ${o.voucher}` : 'Diskon'} −${rp(o.discount)}`),
      !!o.shipping && el('div', {}, `Ongkir ${rp(o.shipping)}`),
      el('strong', {}, `Total ${rp(o.total)}`),
      o.progress && steps(o),
      bayar,
      menunggu && el('div', { className: 'pilih' }, salin(String(o.total), 'Salin nominal'), salin(rekening, 'Salin no. rekening')),
      menunggu && formBukti(o),
      ...o.returns.map(r => el('div', { className: 'muted' }, r.kind === 'retur'
        ? `Retur ${r.name} × ${r.qty} · dana kembali ${rp(r.amount)}`
        : `Ditukar: ${r.name} → ${r.new_name} × ${r.qty}`)),
      shop.wa && el('a', { className: 'tombol', href: waLink(shop.wa, pesan), target: '_blank', rel: 'noopener',
        textContent: menunggu ? 'Konfirmasi via WhatsApp' : 'Hubungi toko via WhatsApp' }),
      shop.retur && el('p', { className: 'muted' }, shop.retur),
      el('p', { className: 'muted' }, menunggu
        ? 'Pesanan yang belum dikonfirmasi lunas sampai batas waktu otomatis batal. Halaman ini bisa dibuka lagi lewat menu Pesanan saya.'
        : 'Pesanan ini tersimpan di menu Pesanan saya pada perangkat ini.'),
    );
    gambar = JSON.stringify(o);
    if (menunggu || (o.progress && o.progress !== 'selesai')) jadwal = setTimeout(tampil, 10000);
  } catch (err) {
    $('#isi').textContent = err.message;
  }
}
tampil();
