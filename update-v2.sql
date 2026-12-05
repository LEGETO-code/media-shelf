-- Media Shelf version 2: run this ONCE in Supabase -> SQL Editor -> New query -> Run.
-- Adds one flexible column that holds the new details (barcode, loans, wishlist, extra photos, ...).
alter table public.media_items add column if not exists extra jsonb not null default '{}'::jsonb;
