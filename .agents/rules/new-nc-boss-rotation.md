# Nightmare Corridor — New Boss Rotation Checklist

Whenever Nightmare Corridor rotates in a new Round 6 boss (dropping the oldest Round 1 boss and shifting Rounds 2–6 up to Rounds 1–5), **ALWAYS complete all 5 steps**:

1. **Verify the exact boss name & 6-boss order**
   - Check the guide's `CURRENT BOSS ROTATION` header (or an in-game battle screenshot) for the exact English boss name and verify that Rounds 1–5 match Rounds 2–6 of the previous cycle.

2. **Insert the new boss into Supabase `targets`**
   - Insert `{ mode_id: 2, slug: '<kebab-case-name>', name: '<Exact Boss Name>' }` into `public.targets` and capture its new `id` (`<new_target_id>`).

3. **Insert all 6 rows into Supabase `nightmare_corridor_cycle_bosses` (CRITICAL)**
   - `UserDataService.loadReferenceData()` builds the NC cycle dropdown strictly from `nightmare_corridor_cycle_bosses`. If this table is skipped, the new cycle will **not** appear in Lineups or Recommendations!
   - Insert 6 rows with `cycle_anchor_id = <new_target_id>` and `position = 1..6` pointing `boss_target_id` to the 5 shifted bosses (positions 1–5) and `<new_target_id>` (position 6).

4. **Update `src/app/features/lineups/models.ts`**
   - Add the new boss to `MODES` (`nightmare-corridor`) in `targets`, `targetSlugs`, and `targetFormations` (with all 6 `{ key, label }` boss entries in order).

5. **Import guides under the new cycle & refresh pool**
   - Point new NC submissions to `target_id = <new_target_id>` with the new 6 `slot_key` / `slot_label` values, then call `POST /rest/v1/rpc/refresh_recommendation_pool`.
