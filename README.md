# Toko Online + Kasir (fashion)

Toko online dan kasir memakai satu database, jadi stoknya selalu sama.

## Menjalankan
Butuh Node.js 22.13 atau lebih baru. Tidak perlu `npm install`.

    # macOS / Linux
    ADMIN_PASSWORD='ganti-password-ini' DEMO=1 npm start

    # Windows PowerShell
    $env:ADMIN_PASSWORD='ganti-password-ini'; $env:DEMO='1'; npm start

- Toko: http://localhost:3000
- Kasir: http://localhost:3000/kasir
- Tes: `npm test`

`DEMO=1` mengisi contoh produk bila database masih kosong. Jangan pakai untuk toko asli.

## Pengaturan
| Variabel | Fungsi |
|---|---|
| ADMIN_PASSWORD | Password kasir (wajib, min. 8 karakter) |
| SHOP_NAME | Nama toko di web dan struk |
| BANK_INFO | Contoh: `BCA 1234567890 a.n. Nama` |
| ONGKIR | Ongkir tetap dalam rupiah, default 0 (gratis) |
| WA_NUMBER | Nomor WhatsApp toko, mis. `0812...` atau `62812...`. Bila kosong, tombol WhatsApp tidak tampil |
| RETUR_INFO | Aturan tukar/retur toko, ditampilkan di halaman produk dan pesanan. Bila kosong, tidak tampil |
| MAKS_PCS_ONLINE | Maksimal barang per pesanan online, default 12 |
| MAKS_BELUM_BAYAR | Maksimal pesanan belum dibayar per nomor HP, default 2 |
| TRUST_PROXY | Isi `1` hanya bila di belakang reverse proxy yang menambahkan `X-Forwarded-For`. Pembatas percobaan jadi membaca alamat pembeli, dan cookie diberi `Secure` bila `X-Forwarded-Proto` https |
| BACKUP_JAM | Jarak antar backup otomatis, default 24. Isi `0` untuk mematikan |
| BACKUP_SIMPAN | Jumlah salinan yang disimpan, default 14 |
| BACKUP_DIR | Folder backup, default `backup/`. Sebaiknya di disk lain atau folder yang disinkronkan |
| PORT | Default 3000 |
| DB_FILE | Lokasi database, default `toko.db` |

**Foto produk:** maksimal 5 per produk, dikelola di **Stok & Produk**, bagian *Foto produk*. Bisa unggah beberapa sekaligus, pilih foto utama, dan hapus. Disimpan di database. Foto dari versi lama dipindahkan otomatis (tabel lama disimpan sebagai `photos_lama`).

**QRIS:** simpan gambar QRIS asli milik toko sebagai `public/qris.png`.

## Alur
1. Pembeli memesan, stok langsung ditahan, status *menunggu*.
2. Pembeli membayar lewat QRIS/transfer.
3. Kasir mengecek mutasi rekening, lalu klik **Konfirmasi lunas** (atau Batalkan).
4. Pesanan yang tidak dikonfirmasi dalam 24 jam batal dan stok kembali. Bila pembeli sudah mengunggah bukti bayar, batasnya 72 jam.

## Menu toko
Laki-laki: Baju, Celana, Aksesoris. Perempuan: Baju, Hijab, Celana, Rok, Aksesoris. Halaman Cari, Suka, dan Keranjang.
Atur gender dan kategori tiap produk di **Stok & Produk**. Daftar suka dan keranjang tersimpan di browser pembeli.

## Fitur belanja
- **Halaman produk** (`#/produk/ID`): bisa dibagikan sebagai tautan, ada panduan ukuran dan produk terkait.
- **Filter** ukuran, warna, dan stok tersedia.
- **Pesanan saya**: daftar pesanan dari browser itu, dengan batas waktu bayar, tombol salin, dan konfirmasi WhatsApp.

### Panduan ukuran
Isi di **Stok & Produk** (Ubah produk atau Produk baru). Baris pertama judul kolom, lalu satu ukuran per baris, dipisah titik koma:

    Ukuran; Lingkar dada (cm); Panjang (cm)
    S; 96; 68
    M; 100; 70

Angka pada data DEMO hanya contoh. Ukur sendiri produk aslimu.

## Fitur kasir
- **Tahan transaksi**: simpan keranjang sementara, lanjutkan nanti. Tersimpan di perangkat kasir itu dan stok tidak dikunci.
- **Kas**: buka dengan modal awal, tutup dengan uang hasil hitungan. Selisihnya tercatat. Hanya penjualan saat kas terbuka yang dihitung.
- **Unduh CSV** (admin): penjualan lunas, pemisah titik koma.

## Notifikasi pesanan baru
Saat ada pesanan online atau bukti bayar baru, kasir menampilkan pita kuning, mengubah judul tab, dan membunyikan nada. Halaman kasir harus tetap terbuka, dicek tiap 5 detik (browser bisa memperlambatnya pada tab di latar belakang). Bunyi baru aktif setelah halaman diklik sekali. Tombol *Suara* untuk mematikannya.

## Bukti bayar
Pembeli mengunggah foto atau tangkapan layar di halaman status pesanan. Kasir membukanya di kartu pesanan. Gambar bisa dipalsukan, jadi tetap cek mutasi rekening. Bukti tersimpan di database (ikut backup) dan dihapus bila pesanan batal. Isinya data pribadi.

## Laporan laba
Isi *Harga modal* per produk di **Stok & Produk** (hanya admin yang melihatnya). Harga modal dicatat saat barang terjual, jadi penjualan sebelum diisi tidak masuk hitungan laba dan ditampilkan terpisah. Laba kotor = penjualan barang sesudah diskon, tanpa ongkir, dikurangi harga modal.

## Retur dan tukar ukuran
Tombol *Retur / tukar* di kartu pesanan lunas.
- **Tukar** (kasir atau admin): ganti ke ukuran atau warna lain dari produk yang sama, harga tetap.
- **Retur** (admin): sebagian atau semua barang, uang dihitung sesudah diskon, ongkir tidak dikembalikan. Pengembalian tunai dikurangkan dari kas admin yang sedang terbuka. Retur tercatat di laporan dan CSV pada tanggal retur.
- Barang rusak: hilangkan centang *masukkan ke stok*.
- Pesanan yang sudah diretur tidak bisa dibatalkan seluruhnya; retur sisa barangnya.
- Kuota voucher tidak kembali karena retur. Batas hari retur tidak dipaksakan sistem.

## Menambah warna
Di **Stok & Produk**, bagian *Tambah warna*: pilih produk, isi nama warna, pilih warna bulatan, dan stok tiap ukuran. Varian dibuat untuk semua ukuran produk itu, SKU otomatis (mis. `P1-SAG-1`).

## Menambah ukuran
Di **Stok & Produk**, bagian *Tambah ukuran*: pilih produk, isi ukuran (mis. `XL`), dan stok tiap warna. Varian dibuat untuk semua warna produk itu, SKU otomatis (mis. `P1-HIT-XL`). Panduan ukuran tidak ikut berubah; tambahkan barisnya lewat *Ubah produk*.

## Membatalkan penjualan lunas
Di tab **Pesanan**, admin klik *Batalkan penjualan*, isi alasan, dan pilih apakah barang kembali ke stok. Cari transaksi lama dengan nomornya. Uang dikembalikan manual. Kuota voucher kembali, dan penjualan keluar dari laporan dan CSV. Bila kas asalnya sudah ditutup, pengembalian tunai dikurangkan dari kas admin yang sedang terbuka (bila ada).

## Menyembunyikan produk dan memperbaiki varian
Di **Stok & Produk**: tombol *Sembunyikan produk* ada di *Ubah produk*. Bagian *Perbaiki / hapus varian* untuk mengganti nama warna atau ukuran, mengubah SKU, dan menghapus varian. Varian terakhir tidak bisa dihapus.

## Akun dan diskon
Kasir mengganti password sendiri lewat tombol di atas. Admin bisa menggantinya di tab **Akun**. Di tab yang sama diatur batas diskon manual kasir (default 10%).

## Pembatasan pesanan online
Pesanan online dibatasi jumlah barangnya dan jumlah yang belum dibayar per nomor HP. Ini mempersulit, tetapi tidak mencegah sepenuhnya, orang yang memakai banyak nomor palsu.

## Riwayat stok
Di **Stok & Produk**, bagian *Riwayat stok* (admin): setiap perubahan stok beserta waktu, jumlah, sisa, penyebab, nomor pesanan, pelaku, dan catatan. Bisa disaring per produk; 200 terbaru yang ditampilkan. Pencatatan dimulai sejak versi ini, jadi perubahan sebelumnya tidak ada.

## Backup dan pemulihan
Server menyalin database ke `backup/` secara otomatis (saat mulai bila sudah waktunya, lalu berkala) dan membuang yang paling lama. Admin juga bisa **mengunduh backup** di tab **Akun**. Salinan di server yang sama tidak menolong bila disknya rusak, jadi unduh rutin atau arahkan `BACKUP_DIR` ke tempat lain. Foto produk ikut tersimpan; `public/qris.png` dan pengaturan variabel tidak.

**Memulihkan:**
1. Matikan server.
2. Pindahkan `toko.db`, `toko.db-wal`, dan `toko.db-shm` (bila ada) ke tempat lain.
3. Salin berkas backup menjadi `toko.db`.
4. Jalankan server lagi.

## Voucher dan promo
Dibuat admin di tab **Voucher**: kode, potongan persen atau rupiah, potongan maksimal, minimal belanja, kuota, dan tanggal berakhir. Centang *Umumkan sebagai promo* agar tampil di beranda dan keranjang.

- Potongan hanya berlaku untuk barang, tidak untuk ongkir. Satu pesanan satu voucher.
- Berlaku di toko online dan kasir. Di kasir bisa digabung dengan diskon manual.
- Kuota terpakai saat pesanan dibuat, dan kembali bila pesanan batal atau kedaluwarsa.
- Kuota tidak dibatasi per pembeli.
- Voucher yang salah dibuat: nonaktifkan, lalu buat kode baru.

## Peran
- **admin** (password = ADMIN_PASSWORD): semua menu, termasuk laporan, stok, produk, voucher, dan akun.
- **kasir** (dibuat admin di tab Akun): jual, diskon, kelola pesanan, dan kas sendiri.

## Cetak struk
Lewat dialog cetak browser, diformat untuk printer thermal 58 mm. Matikan header/footer di dialog cetak.

## Sebelum dipakai sungguhan
- Pasang di hosting dengan **HTTPS** di belakang reverse proxy dengan `TRUST_PROXY=1`, supaya cookie diberi `Secure`.
- Unduh backup secara rutin dan coba pulihkan sesekali.
- Konfirmasi pembayaran masih manual. Untuk otomatis, sambungkan payment gateway (mis. Midtrans atau Xendit).
- Ongkir masih satu tarif tetap.
- Di belakang reverse proxy, set `TRUST_PROXY=1`. Tanpa itu pembatas percobaan membaca IP proxy, sehingga batasnya berlaku bersama.
