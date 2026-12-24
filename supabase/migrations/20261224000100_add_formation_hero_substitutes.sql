-- Store author-tested per-hero substitutes directly on each formation_heroes slot.
-- Example: On No_Name_Edit TS guides, Alna -> [Saitama, Fidella] in Team 1 Slot 1.
alter table public.formation_heroes
  add column if not exists substitute_hero_ids int[] not null default '{}';
