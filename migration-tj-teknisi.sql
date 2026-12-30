-- Peran khusus Teknisi/Operator TJ-1060B (2026-12-30)
-- profiles dipakai bersama Folder Glue: role 'teknisi' diperlakukan
-- sebagai operator biasa di Folder Glue (is_approved_member hanya
-- memeriksa status). Di TJ, teknisi boleh insert/update laporan dan
-- catatan menu (termasuk milik operator lain), tetapi TIDAK boleh
-- delete: policy delete tetap is_admin() saja dan tidak diubah.
-- Insert laporan/catatan menu teknisi tetap memakai policy own yang
-- sudah ada (operator_id = auth.uid()).

alter table public.profiles drop constraint if exists profiles_role_check;
alter table public.profiles add constraint profiles_role_check check (role in ('admin', 'operator', 'teknisi'));

create or replace function public.is_tj_teknisi()
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.role = 'teknisi' and p.status = 'approved'
  );
$$;
revoke all on function public.is_tj_teknisi() from public;
grant execute on function public.is_tj_teknisi() to authenticated;

create or replace function public.tj_can_edit_report(p_report_id uuid)
returns boolean
language sql stable security definer set search_path = public
as $$
  select public.is_approved_member() and exists (
    select 1 from public.tj_reports r
    where r.id = p_report_id
      and (r.operator_id = auth.uid() or public.is_admin() or public.is_tj_teknisi())
  );
$$;
revoke all on function public.tj_can_edit_report(uuid) from public;
grant execute on function public.tj_can_edit_report(uuid) to authenticated;

drop policy if exists tj_reports_update_teknisi on public.tj_reports;
create policy tj_reports_update_teknisi on public.tj_reports
  for update to authenticated
  using (public.is_tj_teknisi())
  with check (public.is_tj_teknisi());

drop policy if exists tj_menu_records_update_teknisi on public.tj_menu_records;
create policy tj_menu_records_update_teknisi on public.tj_menu_records
  for update to authenticated
  using (public.is_tj_teknisi())
  with check (public.is_tj_teknisi());
