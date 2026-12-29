-- Hasil per menit manual (aditif, non-destruktif)
-- Kolom lama hasil_per_jam tidak diubah atau dihapus; laporan lama tetap terbaca.
alter table public.tj_reports add column if not exists hasil_per_menit numeric;



