create table if not exists public.fleet_items (
  owner_id uuid not null references auth.users (id) on delete cascade,
  id uuid not null,
  kind text not null check (kind in ('vehicle', 'checklist', 'maintenance', 'fuel', 'expense', 'document')),
  slot smallint,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  is_deleted boolean not null default false,
  primary key (owner_id, id),
  constraint fleet_items_valid_slot check (
    (kind = 'vehicle' and slot is not null and slot > 0)
    or (kind <> 'vehicle' and slot is null)
  )
);

alter table public.fleet_items drop constraint if exists fleet_items_check;
alter table public.fleet_items drop constraint if exists fleet_items_kind_check;
alter table public.fleet_items add constraint fleet_items_kind_check
  check (kind in ('vehicle', 'checklist', 'maintenance', 'fuel', 'expense', 'document'));
alter table public.fleet_items drop constraint if exists fleet_items_valid_slot;
alter table public.fleet_items add constraint fleet_items_valid_slot check (
  (kind = 'vehicle' and slot is not null and slot > 0)
  or (kind <> 'vehicle' and slot is null)
);

alter table public.fleet_items enable row level security;

drop policy if exists "Users can read their own fleet" on public.fleet_items;
create policy "Users can read their own fleet"
  on public.fleet_items for select
  to authenticated
  using ((select auth.uid()) = owner_id);

drop policy if exists "Users can add to their own fleet" on public.fleet_items;
create policy "Users can add to their own fleet"
  on public.fleet_items for insert
  to authenticated
  with check ((select auth.uid()) = owner_id);

drop policy if exists "Users can update their own fleet" on public.fleet_items;
create policy "Users can update their own fleet"
  on public.fleet_items for update
  to authenticated
  using ((select auth.uid()) = owner_id)
  with check ((select auth.uid()) = owner_id);

drop policy if exists "Users can delete their own fleet" on public.fleet_items;
create policy "Users can delete their own fleet"
  on public.fleet_items for delete
  to authenticated
  using ((select auth.uid()) = owner_id);

grant select, insert, update on table public.fleet_items to authenticated;

create index if not exists fleet_items_owner_kind_idx
  on public.fleet_items (owner_id, kind);

alter table public.fleet_items replica identity full;
do $$
begin
  alter publication supabase_realtime add table public.fleet_items;
exception
  when duplicate_object then null;
  when undefined_object then null;
end
$$;
