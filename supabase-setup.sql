-- Media Shelf: run this once in Supabase → SQL Editor → New query → Run.
-- It creates the table that holds your synced collection, and locks it so
-- each account can only ever see and change its own items.

create table if not exists public.media_items (
  id uuid primary key,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  title text not null,
  creator text,
  year int,
  category text,
  format text,
  photo text,            -- the photo, compressed, stored as text
  notes text,
  created_at timestamptz,
  updated_at timestamptz not null,
  deleted boolean not null default false,
  server_updated_at timestamptz not null default now()
);

create index if not exists media_items_user_changes on public.media_items (user_id, server_updated_at);

-- Stamp every insert/update with the server's clock so devices can ask "what changed since…".
create or replace function public.media_items_touch() returns trigger
language plpgsql as $$
begin
  new.server_updated_at := clock_timestamp();
  if tg_op = 'UPDATE' then new.user_id := old.user_id; end if;
  return new;
end $$;

drop trigger if exists media_items_touch on public.media_items;
create trigger media_items_touch before insert or update on public.media_items
for each row execute function public.media_items_touch();

-- Security: only the signed-in owner can read or write their rows.
alter table public.media_items enable row level security;

drop policy if exists "Owners manage their items" on public.media_items;
create policy "Owners manage their items" on public.media_items
  for all to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- Version 2: flexible column for extra details (barcode, loans, wishlist, extra photos, ...)
alter table public.media_items add column if not exists extra jsonb not null default '{}'::jsonb;
