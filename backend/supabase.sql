-- Run this once in the Supabase SQL editor for the project used by backend/.env.
-- The backend writes through a server-only service_role key.
create table if not exists public.booth_videos (
  filename text primary key,
  name text not null,
  email text,
  phone text,
  registered_at timestamptz,
  video_url text,
  share_url text,
  created_at timestamptz not null default now()
);

alter table public.booth_videos enable row level security;
