-- Add new Awakened Celestial hero Singnis (id 264, Celestial Support, Intelligence, Control)
-- and capture the previously unmigrated Dec 2026 CDN additions (Hestia, Ais Wallenstein, Regal Frostwing).
insert into heroes (id, slug, name, faction, class, hero_type, role, rarity, is_awakened) values
  (262, 'hestia', 'Hestia', 'Dimensional', 'Support', 'intelligence', 'Buffer', 'elite', false),
  (263, 'ais-wallenstein', 'Ais Wallenstein', 'Dimensional', 'Ranger', 'agility', 'Continuous Damage', 'elite', false),
  (264, 'awakened-singnis', 'Singnis', 'Celestial', 'Support', 'intelligence', 'Control', 'legendary', true)
on conflict (id) do update set
  slug = excluded.slug, name = excluded.name, faction = excluded.faction, class = excluded.class,
  hero_type = excluded.hero_type, role = excluded.role, rarity = excluded.rarity, is_awakened = excluded.is_awakened;

update heroes
set rec_category = 'awakened'
where id = 264
  and rec_category is null;

insert into pets (id, slug, name, pet_type) values
  (6031, 'regal-frostwing', 'Regal Frostwing', 'awakened')
on conflict (id) do update set
  slug = excluded.slug, name = excluded.name, pet_type = excluded.pet_type;
