-- ====================================================================
-- VikasJan / VikasJan | Additive Supabase Auth Migration
-- Run this in Supabase Dashboard -> SQL Editor AFTER supabase-setup.sql
-- Adds optional citizen ownership (user_id) so signed-in users can view
-- their own submitted complaints on the protected #account route while
-- keeping public anonymous submission working.
-- ====================================================================

alter table public.complaints
  add column if not exists user_id uuid references auth.users(id) on delete set null;

create index if not exists idx_complaints_user_id_created_at
  on public.complaints (user_id, created_at desc)
  where user_id is not null;

-- Ensure RLS stays enabled and explicit SELECT grant is in place.
alter table public.complaints enable row level security;
grant select on public.complaints to authenticated;

drop policy if exists "Users can read own complaints" on public.complaints;
create policy "Users can read own complaints"
  on public.complaints for select to authenticated
  using ((select auth.uid()) = user_id);

-- Update submit_public_complaint to record auth.uid() server-side.
-- Signature stays identical (10 parameters) for backward compatibility.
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

notify pgrst, 'reload schema';
