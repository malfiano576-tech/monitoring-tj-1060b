-- ============================================================
-- MONITORING TJ-1060B — migration tabel terpisah (idempoten)
-- Jalankan SATU KALI di Supabase Dashboard > SQL Editor pada project
-- yang sama dengan Folder Glue. Aman dijalankan ulang.
--
-- Prasyarat: schema Folder Glue sudah pernah dijalankan, sehingga
-- tabel public.profiles dan fungsi is_approved_member()/is_admin()
-- sudah ada. Migration ini TIDAK mengubah tabel, data, policy, atau
-- bucket Folder Glue; hanya menambah objek berawalan tj_ dan bucket
-- privat tj-report-photos.
--
-- Keamanan:
--   * Akun/profiles yang sama dipakai lagi. Admin
--     malfiano576@gmail.com dan operator approved yang sudah ada bisa
--     langsung masuk; pendaftar baru tetap pending sampai disetujui.
--   * Pending/rejected tidak bisa membaca/menulis data TJ apa pun.
--   * Operator approved: lihat semua laporan TJ, tambah laporan atas
--     nama sendiri, ubah laporan sendiri. Tidak bisa hapus
--     laporan/foto.
--   * Hanya admin approved yang bisa menghapus laporan dan foto TJ.
--   * Foto di bucket PRIVAT tj-report-photos, dibuka lewat signed URL.
-- ============================================================

create extension if not exists pgcrypto;

-- ---------- Tabel laporan TJ-1060B ----------
create table if not exists public.tj_reports (
  id uuid primary key default gen_random_uuid(),
  report_date date not null default (timezone('Asia/Jakarta', now()))::date,
  shift text not null check (shift in ('pagi', 'malam')),
  operator_id uuid not null references public.profiles (id),
  operator_name text not null,
  product text not null check (length(trim(product)) > 0),
  -- Settingan
  material_name text not null default '',
  material_gsm numeric(10,2) not null default 0 check (material_gsm >= 0),
  heater_temperature numeric(6,2) not null default 0 check (heater_temperature >= 0),
  -- Operator
  incoming_qty integer not null default 0 check (incoming_qty >= 0),
  additional_qty integer not null default 0 check (additional_qty >= 0),
  good_qty integer not null default 0 check (good_qty >= 0),
  reject_qty integer not null default 0 check (reject_qty >= 0),
  remaining_qty integer not null default 0 check (remaining_qty >= 0),
  has_next_additional boolean not null default false,
  status text not null default 'berjalan' check (status in ('berjalan', 'selesai')),
  notes text not null default '',
  -- Cetakan
  mold_name text not null default '',
  mold_size text not null default '',
  mold_qty integer not null default 0 check (mold_qty >= 0),
  mold_material text not null default '',
  mold_condition text not null default ''
    check (mold_condition in ('', 'Baik', 'Kotor, perlu dibersihkan',
                              'Ada bagian rusak', 'Perlu perbaikan')),
  mold_condition_notes text not null default '',
  -- Foil
  foil_size text not null default '',
  foil_qty text not null default '',
  foil_color text not null default '',
  foil_code text not null default '',
  foil_incoming_qty integer not null default 0 check (foil_incoming_qty >= 0),
  foil_used_qty integer not null default 0 check (foil_used_qty >= 0),
  foil_remaining_qty integer not null default 0 check (foil_remaining_qty >= 0),
  foil_size_notes text not null default '',
  client_request_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Kolom tambahan bila tabel pernah dibuat versi lebih awal (idempoten).
alter table public.tj_reports add column if not exists material_name text not null default '';
alter table public.tj_reports add column if not exists material_gsm numeric(10,2) not null default 0;
alter table public.tj_reports add column if not exists heater_temperature numeric(6,2) not null default 0;
alter table public.tj_reports add column if not exists incoming_qty integer not null default 0;
alter table public.tj_reports add column if not exists additional_qty integer not null default 0;
alter table public.tj_reports add column if not exists remaining_qty integer not null default 0;
alter table public.tj_reports add column if not exists has_next_additional boolean not null default false;
alter table public.tj_reports add column if not exists status text not null default 'berjalan';
alter table public.tj_reports add column if not exists mold_name text not null default '';
alter table public.tj_reports add column if not exists mold_size text not null default '';
alter table public.tj_reports add column if not exists mold_qty integer not null default 0;
alter table public.tj_reports add column if not exists mold_material text not null default '';
alter table public.tj_reports add column if not exists mold_condition text not null default '';
alter table public.tj_reports add column if not exists mold_condition_notes text not null default '';
alter table public.tj_reports add column if not exists foil_size text not null default '';
alter table public.tj_reports add column if not exists foil_qty text not null default '';
alter table public.tj_reports add column if not exists foil_color text not null default '';
alter table public.tj_reports add column if not exists foil_code text not null default '';
alter table public.tj_reports add column if not exists foil_incoming_qty integer not null default 0;
alter table public.tj_reports add column if not exists foil_used_qty integer not null default 0;
alter table public.tj_reports add column if not exists foil_remaining_qty integer not null default 0;
alter table public.tj_reports add column if not exists foil_size_notes text not null default '';
alter table public.tj_reports add column if not exists client_request_id uuid;

create table if not exists public.tj_reject_causes (
  id uuid primary key default gen_random_uuid(),
  report_id uuid not null references public.tj_reports (id) on delete cascade,
  cause text not null check (length(trim(cause)) > 0),
  qty integer not null check (qty > 0),
  created_at timestamptz not null default now()
);

create table if not exists public.tj_report_photos (
  id uuid primary key default gen_random_uuid(),
  report_id uuid not null references public.tj_reports (id) on delete cascade,
  storage_path text not null unique,
  uploaded_by uuid not null references public.profiles (id),
  created_at timestamptz not null default now()
);

create index if not exists tj_reports_date_idx
  on public.tj_reports (report_date desc);
create index if not exists tj_reports_product_idx
  on public.tj_reports (lower(product));
create index if not exists tj_reports_status_idx
  on public.tj_reports (status, report_date desc);
-- Anti-dobel: satu client_request_id hanya boleh jadi satu laporan.
create unique index if not exists tj_reports_client_request_id_uidx
  on public.tj_reports (client_request_id)
  where client_request_id is not null;
create unique index if not exists tj_reject_causes_report_cause_uidx
  on public.tj_reject_causes (report_id, lower(trim(cause)));
create index if not exists tj_reject_causes_report_idx
  on public.tj_reject_causes (report_id);
create index if not exists tj_report_photos_report_idx
  on public.tj_report_photos (report_id);

-- ---------- Fungsi bantu RLS khusus TJ ----------
-- is_approved_member() dan is_admin() sudah ada dari schema Folder
-- Glue dan dipakai bersama; definisinya tidak diubah di sini.
create or replace function public.tj_can_edit_report(p_report_id uuid)
returns boolean
language sql stable security definer set search_path = public
as $$
  select public.is_approved_member() and exists (
    select 1 from public.tj_reports r
    where r.id = p_report_id
      and (r.operator_id = auth.uid() or public.is_admin())
  );
$$;

revoke all on function public.tj_can_edit_report(uuid) from public;
grant execute on function public.tj_can_edit_report(uuid) to authenticated;

-- ---------- Trigger laporan: sisa bahan/foil + status konsisten ----------
-- Nama operator manual dari form dipertahankan; nama profil hanya
-- dipakai bila form kosong.
--   bahan sisa = bahan datang + tambahan - hasil - reject
--   sisa foil  = foil datang - foil terpakai
--   bahan sisa 0 + tidak ada tambahan berikutnya = selesai
create or replace function public.tj_prepare_report()
returns trigger
language plpgsql security definer set search_path = public
as $$
declare
  v_nama text;
  v_sisa integer;
  v_foil_sisa integer;
begin
  select nama into v_nama from public.profiles where id = new.operator_id;
  if v_nama is null then
    raise exception 'Operator tidak ditemukan di profiles';
  end if;
  if new.operator_name is null or trim(new.operator_name) = '' then
    new.operator_name := v_nama;
  else
    new.operator_name := trim(new.operator_name);
  end if;
  new.product := trim(new.product);
  new.material_name := trim(coalesce(new.material_name, ''));
  new.material_gsm := coalesce(new.material_gsm, 0);
  new.heater_temperature := coalesce(new.heater_temperature, 0);
  new.incoming_qty := coalesce(new.incoming_qty, 0);
  new.additional_qty := coalesce(new.additional_qty, 0);
  new.good_qty := coalesce(new.good_qty, 0);
  new.reject_qty := coalesce(new.reject_qty, 0);
  new.has_next_additional := coalesce(new.has_next_additional, false);
  new.notes := trim(coalesce(new.notes, ''));
  new.mold_name := trim(coalesce(new.mold_name, ''));
  new.mold_size := trim(coalesce(new.mold_size, ''));
  new.mold_qty := coalesce(new.mold_qty, 0);
  new.mold_material := trim(coalesce(new.mold_material, ''));
  new.mold_condition := trim(coalesce(new.mold_condition, ''));
  new.mold_condition_notes := trim(coalesce(new.mold_condition_notes, ''));
  new.foil_size := trim(coalesce(new.foil_size, ''));
  new.foil_qty := trim(coalesce(new.foil_qty, ''));
  new.foil_color := trim(coalesce(new.foil_color, ''));
  new.foil_code := trim(coalesce(new.foil_code, ''));
  new.foil_incoming_qty := coalesce(new.foil_incoming_qty, 0);
  new.foil_used_qty := coalesce(new.foil_used_qty, 0);
  new.foil_size_notes := trim(coalesce(new.foil_size_notes, ''));

  v_sisa := new.incoming_qty + new.additional_qty - new.good_qty - new.reject_qty;
  if v_sisa < 0 then
    raise exception 'Bahan sisa tidak boleh minus (%): bahan datang + tambahan lebih kecil dari hasil + reject', v_sisa;
  end if;
  new.remaining_qty := v_sisa;

  v_foil_sisa := new.foil_incoming_qty - new.foil_used_qty;
  if v_foil_sisa < 0 then
    raise exception 'Sisa foil tidak boleh minus (%): foil terpakai melebihi foil datang', v_foil_sisa;
  end if;
  new.foil_remaining_qty := v_foil_sisa;

  new.status := case
    when v_sisa = 0 and not new.has_next_additional then 'selesai'
    else 'berjalan'
  end;
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists tj_reports_prepare on public.tj_reports;
create trigger tj_reports_prepare
  before insert or update on public.tj_reports
  for each row execute function public.tj_prepare_report();

-- ---------- Trigger: total rincian reject tidak boleh melebihi reject ----------
create or replace function public.tj_check_cause_total()
returns trigger
language plpgsql security definer set search_path = public
as $$
declare
  v_report_id uuid;
  v_reject integer;
  v_total integer;
begin
  v_report_id := coalesce(new.report_id, old.report_id);
  select reject_qty into v_reject from public.tj_reports where id = v_report_id;
  if v_reject is null then
    return coalesce(new, old);
  end if;
  select coalesce(sum(qty), 0) into v_total
  from public.tj_reject_causes where report_id = v_report_id;
  if v_total > v_reject then
    raise exception 'Total rincian reject (%) melebihi jumlah reject (%)', v_total, v_reject;
  end if;
  return coalesce(new, old);
end;
$$;

drop trigger if exists tj_reject_causes_check_total on public.tj_reject_causes;
create trigger tj_reject_causes_check_total
  after insert or update on public.tj_reject_causes
  for each row execute function public.tj_check_cause_total();

create or replace function public.tj_check_report_reject_not_below_causes()
returns trigger
language plpgsql security definer set search_path = public
as $$
declare v_total integer;
begin
  select coalesce(sum(qty), 0) into v_total
  from public.tj_reject_causes where report_id = new.id;
  if new.reject_qty < v_total then
    raise exception 'Jumlah reject (%) lebih kecil dari total rincian reject (%)', new.reject_qty, v_total;
  end if;
  return new;
end;
$$;

drop trigger if exists tj_reports_check_reject_total on public.tj_reports;
create trigger tj_reports_check_reject_total
  before update of reject_qty on public.tj_reports
  for each row execute function public.tj_check_report_reject_not_below_causes();

-- ---------- Aktifkan RLS ----------
alter table public.tj_reports enable row level security;
alter table public.tj_reject_causes enable row level security;
alter table public.tj_report_photos enable row level security;

revoke all on public.tj_reports, public.tj_reject_causes, public.tj_report_photos from anon;
revoke all on public.tj_reports, public.tj_reject_causes, public.tj_report_photos from authenticated;
grant select, insert, update, delete on public.tj_reports to authenticated;
grant select, insert, update, delete on public.tj_reject_causes to authenticated;
grant select, insert, update, delete on public.tj_report_photos to authenticated;

-- ---------- Policy tj_reports (hanya pengguna approved) ----------
drop policy if exists tj_reports_select_member on public.tj_reports;
create policy tj_reports_select_member on public.tj_reports
  for select to authenticated
  using (public.is_approved_member());

drop policy if exists tj_reports_insert_own on public.tj_reports;
create policy tj_reports_insert_own on public.tj_reports
  for insert to authenticated
  with check (public.is_approved_member() and operator_id = auth.uid());

drop policy if exists tj_reports_update_own on public.tj_reports;
create policy tj_reports_update_own on public.tj_reports
  for update to authenticated
  using (public.is_approved_member() and operator_id = auth.uid())
  with check (public.is_approved_member() and operator_id = auth.uid());

drop policy if exists tj_reports_update_admin on public.tj_reports;
create policy tj_reports_update_admin on public.tj_reports
  for update to authenticated
  using (public.is_admin())
  with check (public.is_admin());

-- Hanya admin approved yang bisa menghapus laporan TJ.
drop policy if exists tj_reports_delete_admin on public.tj_reports;
create policy tj_reports_delete_admin on public.tj_reports
  for delete to authenticated
  using (public.is_admin());

-- ---------- Policy tj_reject_causes ----------
drop policy if exists tj_causes_select_member on public.tj_reject_causes;
create policy tj_causes_select_member on public.tj_reject_causes
  for select to authenticated
  using (public.is_approved_member());

drop policy if exists tj_causes_insert_editor on public.tj_reject_causes;
create policy tj_causes_insert_editor on public.tj_reject_causes
  for insert to authenticated
  with check (public.tj_can_edit_report(report_id));

drop policy if exists tj_causes_update_editor on public.tj_reject_causes;
create policy tj_causes_update_editor on public.tj_reject_causes
  for update to authenticated
  using (public.tj_can_edit_report(report_id))
  with check (public.tj_can_edit_report(report_id));

drop policy if exists tj_causes_delete_editor on public.tj_reject_causes;
create policy tj_causes_delete_editor on public.tj_reject_causes
  for delete to authenticated
  using (public.tj_can_edit_report(report_id));

-- ---------- Policy tj_report_photos (metadata) ----------
drop policy if exists tj_photos_select_member on public.tj_report_photos;
create policy tj_photos_select_member on public.tj_report_photos
  for select to authenticated
  using (public.is_approved_member());

drop policy if exists tj_photos_insert_editor on public.tj_report_photos;
create policy tj_photos_insert_editor on public.tj_report_photos
  for insert to authenticated
  with check (
    uploaded_by = auth.uid()
    and public.tj_can_edit_report(report_id)
    and split_part(storage_path, '/', 1) = report_id::text
    and split_part(storage_path, '/', 2) = auth.uid()::text
  );

-- Hanya admin approved yang bisa menghapus metadata foto TJ.
drop policy if exists tj_photos_delete_admin on public.tj_report_photos;
create policy tj_photos_delete_admin on public.tj_report_photos
  for delete to authenticated
  using (public.is_admin());

-- ---------- Bucket foto privat terpisah + policy storage ----------
insert into storage.buckets (id, name, public)
values ('tj-report-photos', 'tj-report-photos', false)
on conflict (id) do update set public = false;

drop policy if exists tj_report_photos_storage_select on storage.objects;
create policy tj_report_photos_storage_select on storage.objects
  for select to authenticated
  using (bucket_id = 'tj-report-photos' and public.is_approved_member());

drop policy if exists tj_report_photos_storage_insert on storage.objects;
create policy tj_report_photos_storage_insert on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'tj-report-photos'
    and (storage.foldername(name))[2] = auth.uid()::text
    and public.tj_can_edit_report(((storage.foldername(name))[1])::uuid)
  );

-- Hanya admin approved yang bisa menghapus file foto TJ.
drop policy if exists tj_report_photos_storage_delete_admin on storage.objects;
create policy tj_report_photos_storage_delete_admin on storage.objects
  for delete to authenticated
  using (bucket_id = 'tj-report-photos' and public.is_admin());

-- Tidak ada policy update storage: file foto tidak bisa ditimpa/diubah.
