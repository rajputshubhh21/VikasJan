create extension if not exists pgcrypto;

create table if not exists public.complaints (
  id uuid primary key default gen_random_uuid(),
  tracking_id text not null unique
    check (tracking_id ~ '^JS-[0-9]{4}-[A-F0-9]{32}$'),
  name text not null,
  phone text not null,
  category text not null,
  area text not null,
  address text not null,
  description text not null,
  severity text not null default 'Normal'
    check (severity in ('Normal', 'Urgent', 'Critical')),
  status text not null default 'Submitted'
    check (status in ('Submitted', 'Under Review', 'In Progress', 'Resolved')),
  location text not null default '',
  photo_path text,
  user_id uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists idx_complaints_created_at
  on public.complaints (created_at desc);

create index if not exists idx_complaints_user_id_created_at
  on public.complaints (user_id, created_at desc)
  where user_id is not null;

create table if not exists public.complaint_admins (
  user_id uuid primary key references auth.users(id) on delete cascade
);

alter table public.complaints enable row level security;
alter table public.complaint_admins enable row level security;

revoke all on public.complaints from public, anon, authenticated;
grant select, update on public.complaints to authenticated;
revoke all on public.complaint_admins from public, anon, authenticated;

create or replace function public.is_complaint_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.complaint_admins
    where user_id = (select auth.uid())
  );
$$;

revoke all on function public.is_complaint_admin() from public, anon;
grant execute on function public.is_complaint_admin() to authenticated;

drop policy if exists "Users can read own complaints" on public.complaints;
drop policy if exists "Admins can read complaints" on public.complaints;
drop policy if exists "Users or admins can read complaints" on public.complaints;
create policy "Users or admins can read complaints"
  on public.complaints for select to authenticated
  using (
    (select auth.uid()) = user_id
    or (select public.is_complaint_admin())
  );

drop policy if exists "Admins can update complaints" on public.complaints;
create policy "Admins can update complaints"
  on public.complaints for update to authenticated
  using ((select public.is_complaint_admin()))
  with check ((select public.is_complaint_admin()));

create or replace function public.submit_public_complaint(
  p_tracking_id text,
  p_name text,
  p_phone text,
  p_category text,
  p_area text,
  p_address text,
  p_description text,
  p_severity text,
  p_location text default '',
  p_photo_path text default null
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
begin
  if nullif(btrim(p_tracking_id), '') is null
     or upper(btrim(p_tracking_id)) !~ '^JS-[0-9]{4}-[A-F0-9]{32}$'
     or nullif(btrim(p_name), '') is null
     or length(btrim(p_name)) > 120
     or nullif(btrim(p_phone), '') is null
     or btrim(p_phone) !~ '^[0-9]{10}$'
     or nullif(btrim(p_category), '') is null
     or p_category not in (
       'Roads & potholes', 'Water supply', 'Drainage & sewage',
       'Garbage & sanitation', 'Streetlights', 'Public property', 'Other'
     )
     or nullif(btrim(p_area), '') is null
     or length(btrim(p_area)) > 160
     or nullif(btrim(p_address), '') is null
     or length(btrim(p_address)) > 300
     or nullif(btrim(p_description), '') is null
     or length(btrim(p_description)) < 15
     or length(btrim(p_description)) > 5000
     or length(coalesce(p_location, '')) > 80 then
    raise exception 'Please provide all required complaint details.';
  end if;

  if p_severity is null or p_severity not in ('Normal', 'Urgent', 'Critical') then
    raise exception 'Invalid complaint severity.';
  end if;

  if p_photo_path is not null
     and (split_part(p_photo_path, '/', 1) <> 'complaints'
          or length(p_photo_path) > 250) then
    raise exception 'Invalid complaint photo path.';
  end if;

  insert into public.complaints (
    tracking_id, name, phone, category, area, address, description,
    severity, location, photo_path, user_id
  ) values (
    upper(btrim(p_tracking_id)), btrim(p_name), btrim(p_phone),
    btrim(p_category), btrim(p_area), btrim(p_address),
    btrim(p_description), p_severity, coalesce(btrim(p_location), ''),
    p_photo_path, (select auth.uid())
  );

  return upper(btrim(p_tracking_id));
end;
$$;

revoke all on function public.submit_public_complaint(
  text, text, text, text, text, text, text, text, text, text
) from public;
grant execute on function public.submit_public_complaint(
  text, text, text, text, text, text, text, text, text, text
) to anon, authenticated;

create or replace function public.get_complaint_stats()
returns table(total bigint, under_review bigint, in_progress bigint, resolved bigint)
language sql
stable
security definer
set search_path = ''
as $$
  select
    count(*)::bigint,
    count(*) filter (where status in ('Submitted', 'Under Review'))::bigint,
    count(*) filter (where status = 'In Progress')::bigint,
    count(*) filter (where status = 'Resolved')::bigint
  from public.complaints;
$$;

revoke all on function public.get_complaint_stats() from public;
grant execute on function public.get_complaint_stats() to anon, authenticated;

create or replace function public.get_complaint_by_tracking_id(p_tracking_id text)
returns table(
  tracking_id text,
  category text,
  area text,
  address text,
  description text,
  severity text,
  status text,
  location text,
  created_at timestamptz
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    c.tracking_id, c.category, c.area, c.address, c.description,
    c.severity, c.status, c.location, c.created_at
  from public.complaints as c
  where c.tracking_id = upper(btrim(p_tracking_id))
  limit 1;
$$;

revoke all on function public.get_complaint_by_tracking_id(text) from public;
grant execute on function public.get_complaint_by_tracking_id(text)
  to anon, authenticated;

insert into storage.buckets (
  id, name, public, file_size_limit, allowed_mime_types
) values (
  'complaint-photos',
  'complaint-photos',
  false,
  5242880,
  array['image/jpeg', 'image/png', 'image/webp']
)
on conflict (id) do update set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "Anyone can upload complaint photos" on storage.objects;
create policy "Anyone can upload complaint photos"
  on storage.objects for insert to anon, authenticated
  with check (
    bucket_id = 'complaint-photos'
    and (storage.foldername(name))[1] = 'complaints'
  );

drop policy if exists "Admins can read complaint photos" on storage.objects;
create policy "Admins can read complaint photos"
  on storage.objects for select to authenticated
  using (
    bucket_id = 'complaint-photos'
    and (select public.is_complaint_admin())
  );

notify pgrst, 'reload schema';
