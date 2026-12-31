# Hero Skills Dataset (`public.hero_skills`)

Parsed AFK Arena hero skill descriptions (all 4 skills + exact multipliers, Signature Item, 3F/9F Furniture, E30/E60 Engraving, and Awakened SP) are stored in Supabase in **`public.hero_skills`** (1 row per Ascended/Awakened/Highborn/Dimensional hero).

## Source & Update Cadence
- **Primary source:** `https://afk-arena.fandom.com/api.php` (MediaWiki JSON API, no auth required). New heroes typically appear on Fandom **~1–2 weeks after release**.
- **Day-1 automatic fallback:** `https://www.afk.global/afk-arena/characters/<slug>` — updated immediately on test/live release (used automatically whenever Fandom doesn't have a page yet, e.g. `Hestia`, `Ais Wallenstein`, `Singnis`).
- **Awakened hero naming:** Fandom uses `"<Name> - <Subtitle>"` (e.g., `Hybris - Mirror of Kings`, `Gavus - Keeper of Order`, `Theowyn - Queen of Bound Souls`). `tools/fetch-hero-skills.py` resolves these automatically via MediaWiki search and verifies the page is Awakened (never mixing with a base 4F hero).

## How to Sync Newly Added / Missing Heroes
Whenever a new hero is added to `public.heroes` (or ~1–2 weeks after a hero release to check if its Fandom page is live), run:

```bash
set -a && source .env.local && set +a
python3 tools/fetch-hero-skills.py --upload-supabase --only-missing
```

This only queries heroes in `public.heroes` (excluding `Common`/`Rare` fodder) that do **not** yet have a row in `public.hero_skills`, parses their Fandom wikitext, and upserts any newly available pages.

After syncing new heroes, regenerate the skill-similarity dataset used by the lineup recommender:

```bash
set -a && source .env.local && set +a
python3 tools/build-hero-skill-similarity.py --benchmark
```

### Useful Flags
- `--only-missing` — Only check heroes missing from `public.hero_skills` (fast, safe to run anytime).
- `--upload-supabase` — Upsert results into `public.hero_skills` (requires `SUPABASE_SERVICE_ROLE_KEY` in `.env.local`).
- `--db /path/to/hero-skills.sqlite` — Also cache results + `raw_wikitext` locally for offline analysis.
- `--from-sqlite /path/to/hero-skills.sqlite` — Bulk-upload an existing SQLite cache to Supabase without re-querying Fandom.

### Troubleshooting a Missing Hero
1. Check if a page exists on Fandom under a different spelling or subtitle:
   ```bash
   curl -fsSL "https://afk-arena.fandom.com/api.php?action=query&list=search&srsearch=<HeroName>&format=json"
   ```
2. If the title is ambiguous or uses special punctuation, add an entry to `PAGE_TITLE_OVERRIDES` in `tools/fetch-hero-skills.py` (`"<slug>": "<Exact Fandom Title>"`) and re-run with `--upload-supabase --only-missing`.
3. If the page exists but was skipped by `is_valid_hero_wikitext()`, inspect its `== Section ==` headers — some Fandom editors bold headings (e.g. `== '''Skills''' ==`) or use `== Realm ==` for Awakened SP.

## Schema (`public.hero_skills`)
| Column | Type | Description |
|---|---|---|
| `hero_id` | `integer` (PK, FK → `heroes.id`) | Hero ID |
| `wiki_title` | `text` | Resolved Fandom page title |
| `wiki_role` | `text` | Role from Fandom infobox (e.g., `Burst Damage`, `Regen`) |
| `skills` | `jsonb` | Array of `{ "name": string, "description": string }` |
| `signature_item` | `text` | Cleaned Signature Item (+0/+10/+20/+30/+40) text |
| `furniture` | `text` | Cleaned 3F/9F Furniture text |
| `engraving` | `text` | Cleaned E30/E60 Engraving text |
| `sp_skill` | `text` | Awakened SP skill text (also present in `skills` for some heroes) |
| `source_url` | `text` | Direct link to the Fandom wiki page |
| `fetched_at` | `timestamptz` | Last sync timestamp |
