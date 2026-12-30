-- Store parsed AFK Arena hero skill descriptions (Skills, SI, Furniture, Engraving, SP)
-- sourced from afk-arena.fandom.com MediaWiki API via tools/fetch-hero-skills.py.

create table if not exists public.hero_skills (
  hero_id integer primary key references public.heroes(id) on delete cascade,
  wiki_title text not null,
  wiki_role text,
  skills jsonb not null default '[]'::jsonb,
  signature_item text,
  furniture text,
  engraving text,
  sp_skill text,
  source_url text,
  fetched_at timestamptz not null default now()
);

alter table public.hero_skills enable row level security;

do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'hero_skills' and policyname = 'hero_skills_public_read'
  ) then
    create policy hero_skills_public_read on public.hero_skills
      for select using (true);
  end if;
end $$;
