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

async function tampil() {
  try {
    const [o, shop] = await Promise.all([api(`/api/pesanan/${token}`), api('/api/toko')]);
    ingatPesanan(token);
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
      shop.wa && el('a', { className: 'tombol', href: waLink(shop.wa, pesan), target: '_blank', rel: 'noopener',
        textContent: menunggu ? 'Konfirmasi via WhatsApp' : 'Hubungi toko via WhatsApp' }),
      shop.retur && el('p', { className: 'muted' }, shop.retur),
      el('p', { className: 'muted' }, menunggu
        ? 'Pesanan yang belum dikonfirmasi lunas sampai batas waktu otomatis batal. Halaman ini bisa dibuka lagi lewat menu Pesanan saya.'
        : 'Pesanan ini tersimpan di menu Pesanan saya pada perangkat ini.'),
    );
    if (menunggu || (o.progress && o.progress !== 'selesai')) setTimeout(tampil, 10000);
  } catch (err) {
    $('#isi').textContent = err.message;
  }
}
tampil();
