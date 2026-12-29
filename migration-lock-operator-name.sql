-- Kunci nama operator: satu orang hanya bisa laporan dengan satu nama
-- yang sama, yaitu nama panggilan yang dimasukkan saat mendaftar.
-- Admin dikecualikan dan boleh laporan atas nama operator lain.
-- Berlaku untuk laporan Folder Glue, laporan TJ-1060B, dan riwayat menu
-- TJ-1060B. Riwayat lama tidak diubah; aturan ini berlaku saat laporan
-- baru disimpan atau laporan diubah.

create or replace function public.lock_operator_name()
returns trigger
language plpgsql security definer set search_path = public
as $$
declare
  v_nama text;
  v_role text;
begin
  select nama, role into v_nama, v_role
    from public.profiles where id = new.operator_id;
  if v_nama is null or trim(v_nama) = '' then
    raise exception 'Nama panggilan akun ini belum ada';
  end if;
  if v_role = 'admin' then
    -- Admin dikecualikan: boleh laporan atas nama operator lain.
    new.operator_name := coalesce(nullif(trim(coalesce(new.operator_name, '')), ''), trim(v_nama));
  else
    -- Setiap email operator hanya satu nama panggilan, terkunci.
    new.operator_name := trim(v_nama);
  end if;
  return new;
end;
$$;

revoke all on function public.lock_operator_name() from public, anon, authenticated;

drop trigger if exists zzz_lock_operator_name on public.reports;
create trigger zzz_lock_operator_name
  before insert or update on public.reports
  for each row execute function public.lock_operator_name();

drop trigger if exists zzz_lock_operator_name on public.tj_reports;
create trigger zzz_lock_operator_name
  before insert or update on public.tj_reports
  for each row execute function public.lock_operator_name();

drop trigger if exists zzz_lock_operator_name on public.tj_menu_records;
create trigger zzz_lock_operator_name
  before insert or update on public.tj_menu_records
  for each row execute function public.lock_operator_name();

-- Satu nama yang disetujui hanya untuk satu akun.
create unique index if not exists profiles_approved_nama_uidx
  on public.profiles (lower(trim(nama)))
  where status = 'approved';
