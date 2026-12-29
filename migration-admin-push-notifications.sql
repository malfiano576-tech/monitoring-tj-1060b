-- Notifikasi push langsung ke HP admin untuk update Folder Glue & TJ-1060B.
-- Tambahan saja: tidak mengubah tabel, data, menu, atau akun yang sudah ada.
--
-- admin_push_subscriptions: langganan notifikasi HP admin. Hanya admin
-- approved yang bisa membaca/menulis langganannya sendiri (RLS).
-- admin_push_vapid_keys: kunci pengirim notifikasi. Dibuat otomatis oleh
-- Edge Function notify-admin-update dan hanya bisa diakses server
-- (service_role); tidak ada policy untuk anon/pengguna login.

create table if not exists public.admin_push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  app_source text not null default 'folder_glue'
    check (app_source in ('folder_glue', 'tj_1060b')),
  user_agent text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists admin_push_subscriptions_user_idx
  on public.admin_push_subscriptions (user_id);

alter table public.admin_push_subscriptions enable row level security;

drop policy if exists admin_push_subscriptions_select on public.admin_push_subscriptions;
create policy admin_push_subscriptions_select
  on public.admin_push_subscriptions
  for select
  to authenticated
  using (public.is_admin() and user_id = auth.uid());

drop policy if exists admin_push_subscriptions_insert on public.admin_push_subscriptions;
create policy admin_push_subscriptions_insert
  on public.admin_push_subscriptions
  for insert
  to authenticated
  with check (public.is_admin() and user_id = auth.uid());

drop policy if exists admin_push_subscriptions_update on public.admin_push_subscriptions;
create policy admin_push_subscriptions_update
  on public.admin_push_subscriptions
  for update
  to authenticated
  using (public.is_admin() and user_id = auth.uid())
  with check (public.is_admin() and user_id = auth.uid());

drop policy if exists admin_push_subscriptions_delete on public.admin_push_subscriptions;
create policy admin_push_subscriptions_delete
  on public.admin_push_subscriptions
  for delete
  to authenticated
  using (public.is_admin() and user_id = auth.uid());

revoke all on public.admin_push_subscriptions from public, anon;
grant select, insert, update, delete on public.admin_push_subscriptions to authenticated;

create table if not exists public.admin_push_vapid_keys (
  id integer primary key check (id = 1),
  public_key text not null,
  private_jwk jsonb not null,
  created_at timestamptz not null default now()
);

alter table public.admin_push_vapid_keys enable row level security;
revoke all on public.admin_push_vapid_keys from public, anon, authenticated;
