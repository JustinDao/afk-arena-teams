-- Add new Celestial hero Fidella (id 261, Celestial Warrior, Strength, Continuous Damage).
insert into heroes (id, slug, name, faction, class, hero_type, role, rarity, is_awakened) values
  (261, 'fidella', 'Fidella', 'Celestial', 'Warrior', 'strength', 'Continuous Damage', 'elite', false)
on conflict (id) do update set
  slug = excluded.slug, name = excluded.name, faction = excluded.faction, class = excluded.class,
  hero_type = excluded.hero_type, role = excluded.role, rarity = excluded.rarity, is_awakened = excluded.is_awakened;

update heroes
set rec_category = 'cele-hypo'
where id = 261
  and rec_category is null;
