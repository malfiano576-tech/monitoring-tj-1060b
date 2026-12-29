-- ============================================================
-- MONITORING TJ-1060B — riwayat dibedakan per menu (idempoten)
-- Jalankan SATU KALI di Supabase Dashboard > SQL Editor pada project
-- yang sama, SETELAH migration-tj-1060b.sql. Aman dijalankan ulang.
--
-- Migration ini hanya MENAMBAH tabel tj_menu_records untuk riwayat
-- Settingan / Cetakan / Foil yang disimpan sendiri-sendiri.
-- Tabel/data Folder Glue dan tj_reports lama TIDAK diubah/dihapus.
-- Riwayat operator lama tetap di tj_reports dan tampil sebagai
-- riwayat Operator.
--
-- Keamanan:
--   * Pending/rejected tidak bisa membaca/menulis riwayat menu.
--   * Operator approved: lihat semua riwayat menu, tambah atas nama
--     sendiri, ubah riwayat sendiri. Tidak bisa menghapus.
--   * Hanya admin approved yang bisa menghapus riwayat menu.
-- ============================================================

create extension if not exists pgcrypto;

create table if not exists public.tj_menu_records (
  id uuid primary key default gen_random_uuid(),
  record_type text not null
    check (record_type in ('settingan', 'cetakan', 'foil')),
  data jsonb not null default '{}'::jsonb
    check (jsonb_typeof(data) = 'object'),
  operator_id uuid not null references public.profiles (id),
  operator_name text not null default '',
  client_request_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Kolom tambahan bila tabel pernah dibuat versi lebih awal (idempoten).
alter table public.tj_menu_records add column if not exists record_type text;
alter table public.tj_menu_records add column if not exists data jsonb not null default '{}'::jsonb;
alter table public.tj_menu_records add column if not exists operator_id uuid references public.profiles (id);
alter table public.tj_menu_records add column if not exists operator_name text not null default '';
alter table public.tj_menu_records add column if not exists client_request_id uuid;
alter table public.tj_menu_records add column if not exists created_at timestamptz not null default now();
alter table public.tj_menu_records add column if not exists updated_at timestamptz not null default now();

create index if not exists tj_menu_records_type_created_idx
  on public.tj_menu_records (record_type, created_at desc);
create index if not exists tj_menu_records_created_idx
  on public.tj_menu_records (created_at desc);
create index if not exists tj_menu_records_operator_idx
  on public.tj_menu_records (operator_id, created_at desc);
-- Anti-dobel: satu client_request_id hanya boleh jadi satu riwayat menu.
create unique index if not exists tj_menu_records_client_request_id_uidx
  on public.tj_menu_records (client_request_id)
  where client_request_id is not null;

-- ---------- Trigger: nama penyimpan + updated_at konsisten ----------
create or replace function public.tj_prepare_menu_record()
returns trigger
language plpgsql security definer set search_path = public
as $$
declare
  v_nama text;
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
  new.data := coalesce(new.data, '{}'::jsonb);
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists tj_menu_records_prepare on public.tj_menu_records;
create trigger tj_menu_records_prepare
  before insert or update on public.tj_menu_records
  for each row execute function public.tj_prepare_menu_record();

-- ---------- Aktifkan RLS ----------
alter table public.tj_menu_records enable row level security;

revoke all on public.tj_menu_records from anon;
revoke all on public.tj_menu_records from authenticated;
grant select, insert, update, delete on public.tj_menu_records to authenticated;

-- ---------- Policy tj_menu_records (hanya pengguna approved) ----------
drop policy if exists tj_menu_records_select_member on public.tj_menu_records;
create policy tj_menu_records_select_member on public.tj_menu_records
  for select to authenticated
  using (public.is_approved_member());

drop policy if exists tj_menu_records_insert_own on public.tj_menu_records;
create policy tj_menu_records_insert_own on public.tj_menu_records
  for insert to authenticated
  with check (public.is_approved_member() and operator_id = auth.uid());

drop policy if exists tj_menu_records_update_own on public.tj_menu_records;
create policy tj_menu_records_update_own on public.tj_menu_records
  for update to authenticated
  using (public.is_approved_member() and operator_id = auth.uid())
  with check (public.is_approved_member() and operator_id = auth.uid());

drop policy if exists tj_menu_records_update_admin on public.tj_menu_records;
create policy tj_menu_records_update_admin on public.tj_menu_records
  for update to authenticated
  using (public.is_admin())
  with check (public.is_admin());

-- Hanya admin approved yang bisa menghapus riwayat menu.
drop policy if exists tj_menu_records_delete_admin on public.tj_menu_records;
create policy tj_menu_records_delete_admin on public.tj_menu_records
  for delete to authenticated
  using (public.is_admin());
