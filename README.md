# MONITORING TJ-1060B

Aplikasi PWA terpisah untuk laporan mesin stamping foil panas **TJ-1060B**.
Tema dan cara pakai sama dengan aplikasi Folder Glue, tetapi data laporan
sepenuhnya terpisah: tabel `tj_reports`, `tj_reject_causes`,
`tj_report_photos`, `tj_menu_records` untuk riwayat
Settingan/Cetakan/Foil, dan bucket foto privat `tj-report-photos`.
Data Folder Glue tidak dimasukkan dan tidak disentuh.

## Menu

Menu atas: **Settingan | Operator | Cetakan | Foil**

- **Settingan** — nama bahan, tebal bahan (gsm), suhu heater (°C).
- **Operator** — shift pagi/malam, nama operator manual, nama barang/order,
  bahan datang, tambahan bahan datang, hasil produksi, reject/waste,
  rincian reject (keterangan + jumlah, tambah keterangan, total dan belum
  dirinci), foto reject kamera/galeri maksimal 10, bahan sisa otomatis,
  tambahan bahan berikutnya, catatan, status MENU 0 / BERJALAN /
  BAHAN HABIS — SELESAI.
- **Cetakan** — nama cetakan, ukuran cetakan, jumlah cetakan, bahan
  cetakan, kondisi cetakan, keterangan kondisi.
- **Foil** — ukuran foil, jumlah foil, warna foil, kode foil, foil datang,
  foil terpakai, sisa foil otomatis, keterangan ukuran.
- **Tiap menu bisa simpan sendiri**: **Simpan Settingan**,
  **Simpan Operator**, **Simpan Cetakan**, dan **Simpan Foil**.
  Simpan Settingan/Cetakan/Foil hanya menyimpan data menu itu ke riwayat
  sendiri, tidak mengosongkan isian menu lain, dan tidak membuat laporan
  operator dobel. Simpan Operator tetap menyimpan laporan operator ke
  `tj_reports` beserta rincian reject, foto, status, dan rumus yang sama.
- **Riwayat Laporan TJ-1060B** di bawah, mulai kosong, dengan filter
  **Semua | Settingan | Operator | Cetakan | Foil**. Setiap kartu diberi
  label jenisnya dan hanya menampilkan data menu itu; riwayat operator lama
  tampil sebagai **Operator**. Pencarian bekerja pada riwayat gabungan,
  edit hanya pemilik/admin, dan hapus hanya admin.

Rumus:

- Bahan sisa = bahan datang + tambahan bahan datang − hasil produksi − reject/waste
- Sisa foil = foil datang − foil terpakai

Setelah simpan satu kali (anti-dobel `client_request_id`):

- Bila **berjalan**: bahan sisa menjadi bahan datang shift berikutnya,
  sisa foil menjadi foil datang berikutnya, shift berganti, nama operator
  kosong untuk diisi manual, settingan/cetakan/foil identitas tetap terisi.
- Bila **selesai**: menu angka kembali 0 setelah simpan, riwayat tetap ada.

Angka ribuan bertitik langsung saat mengetik. Pilihan barang hanya berasal
dari riwayat TJ-1060B sendiri.

## Akun dan keamanan

- Memakai project Supabase yang sama dengan Folder Glue dan tabel
  `profiles` yang sama, jadi admin dan operator yang sudah approved bisa
  langsung masuk tanpa daftar ulang.
- Operator baru daftar sendiri memakai email dan kata sandinya, konfirmasi
  email, lalu menunggu persetujuan admin. Akun pending tidak bisa melihat
  laporan atau foto apa pun.
- Operator approved bisa menambah laporan atas namanya sendiri dan
  memperbaiki laporannya sendiri. Operator tidak bisa menghapus laporan
  atau foto.
- Hanya admin approved yang bisa menghapus laporan dan foto, menyetujui /
  menolak / menonaktifkan operator, serta mengubah shift dan peran operator
  lain dari Panel admin. Admin tidak bisa menurunkan/menonaktifkan dirinya
  sendiri.
- Foto tersimpan di bucket privat `tj-report-photos` dan dibuka lewat
  signed URL setelah login sebagai pengguna approved.
- `config.js` hanya berisi URL project dan publishable key. Jangan pernah
  mengisi kunci rahasia server di aplikasi ini.

## File

Semua file di root folder agar mudah diunggah lewat GitHub web:

- `index.html`, `app.js`, `styles.css`, `config.js`
- `manifest.webmanifest`, `service-worker.js`
- `icon-192.png`, `icon-512.png`, `icon-maskable-512.png`,
  `apple-touch-icon.png`
- `migration-tj-1060b.sql` — dijalankan di project Supabase yang sudah ada
- `migration-tj-menu-history.sql` — menambah riwayat per menu
  (`tj_menu_records`), dijalankan setelah migration TJ pertama
- `schema.sql` — hanya untuk instal baru dari nol
- `README.md`

## Langkah deploy (belum dilakukan)

1. **Database**: buka Supabase Dashboard project yang sama dengan Folder
   Glue → SQL Editor → jalankan seluruh isi `migration-tj-1060b.sql` satu
   kali. Migration ini idempoten dan hanya menambah objek `tj_` serta
   bucket `tj-report-photos`; tabel/data Folder Glue tidak diubah.
   Setelah itu jalankan juga seluruh isi `migration-tj-menu-history.sql`
   satu kali agar tombol Simpan Settingan/Cetakan/Foil dan filter riwayat
   per menu aktif. Migration kedua ini hanya menambah tabel
   `tj_menu_records` beserta RLS/policy-nya.
   Jangan menjalankan `schema.sql` di project yang sudah berjalan kecuali
   memang instal baru dari nol.
2. **Auth redirect**: di Supabase Authentication → URL Configuration,
   tambahkan URL GitHub Pages aplikasi TJ ini sebagai Redirect URL
   (misalnya `https://<user>.github.io/<repo-tj>/` dan
   `https://<user>.github.io/<repo-tj>/**`) agar konfirmasi email dan lupa
   kata sandi dari aplikasi TJ kembali ke aplikasi TJ, bukan Folder Glue.
   Site URL yang sudah ada jangan diganti tanpa memeriksa dampaknya ke
   aplikasi Folder Glue.
3. **Hosting**: buat repository GitHub baru terpisah untuk TJ-1060B, unggah
   semua file root di folder ini (termasuk `config.js` yang sudah berisi
   publishable key project yang sama), lalu aktifkan GitHub Pages dari
   branch `main`, folder `/(root)`.
4. **Uji live**: masuk sebagai admin, pastikan menu
   Settingan | Operator | Cetakan | Foil tampil, riwayat kosong, buat satu
   laporan percobaan, periksa bahan sisa dan sisa foil, lalu hapus laporan
   percobaan sebagai admin bila tidak diperlukan.
5. **Instal di HP**: Android Chrome → menu ⋮ → Instal aplikasi / Tambahkan
   ke layar utama. iPhone Safari → Bagikan → Tambahkan ke Layar Utama.

## Catatan

- Refresh cepat: menu tampil dulu, cache lokal per pengguna hanya untuk
  akun approved, data terbaru dimuat di belakang, dan isian yang sedang
  diketik tidak hilang.
- Jam berjalan memakai zona waktu Asia/Jakarta (WIB).
