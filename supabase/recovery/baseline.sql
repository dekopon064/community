-- Disposable local fixture. Supabase-managed primitives and pre-history tables only.
set client_min_messages = warning;
create role anon;
create role authenticated;
create role service_role bypassrls;
create schema auth;
create table auth.users(id uuid primary key);
create function auth.uid() returns uuid language sql stable as $$
select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
grant usage on schema auth to anon, authenticated, service_role;
create schema storage;
create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
create table storage.objects(id uuid primary key);
alter table storage.buckets enable row level security;
alter table storage.objects enable row level security;
create table public.curations(id uuid primary key default gen_random_uuid(),slug text not null unique,category text,title text not null,summary text,content text not null,created_at timestamptz not null default now());
alter table public.curations enable row level security;
create table public.qna_entries(id uuid primary key default gen_random_uuid());
alter table public.qna_entries enable row level security;
insert into public.curations(slug,title,summary,content) values('baseline-one','one','one','one'),('baseline-two','two','two','two');
