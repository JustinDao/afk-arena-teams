#!/usr/bin/env python3
"""Generate compact, investment-tiered hero skill-similarity lookup data from Supabase public.hero_skills.

Reads all heroes + hero_skills from Supabase, builds structured quantitative + mechanical
profiles across 4 investment tiers (base, 203, 309e30, 409e60) by slicing Signature Item,
Furniture, and Engraving unlock blocks, and outputs a typed TypeScript module at:
  src/app/features/lineups/recommender/hero-skill-similarity.data.ts

Usage:
  set -a && source .env.local && set +a
  python3 tools/build-hero-skill-similarity.py --benchmark --inspect Palmer,Lavatune,Skylan,Sion,Albedo,Singnis,Hestia
"""

import argparse
from collections import Counter, defaultdict
import json
import os
import re
import urllib.request
from pathlib import Path

OUT_TS = Path("src/app/features/lineups/recommender/hero-skill-similarity.data.ts")

# Tier definitions: (tier_key, max_si, max_furn, max_eng)
# Ordered so each consecutive step unlocks one clean breakpoint:
#   base -> 203 (+SI20/3F) -> 203e30 (+E30) -> 209e30 (+9F) -> 309e30 (+SI30) -> 309e60 (+E60) -> 409e60 (+SI40)
INVESTMENT_TIERS = (
    ("base",   -1, 0,  0),
    ("t203",   20, 3,  0),
    ("t20330", 20, 3, 30),
    ("t20930", 20, 9, 30),
    ("t30930", 30, 9, 30),
    ("t30960", 30, 9, 60),
    ("t40960", 40, 9, 60),
)

SI_MARKER_RE = re.compile(r"(?:\[\s*(?:Unlocked at\s*)?\+?|\|\s*\+?)(10|20|30|40)\b", re.I)
FURN_MARKER_RE = re.compile(r"\[\s*(3|9)(?:/9|\s+furniture)", re.I)
ENG_MARKER_RE = re.compile(r"(?:\|\s*|\[Engraving\s*)(30|60)\b", re.I)

# Matches sentences where an effect benefits allies (excluding death/trigger clauses like "when an ally dies").
ALLY_MENTION_RE = re.compile(
    r"\b(?:allies|allied heroes|allied hero|allied|teammates?|friendly heroes|"
    r"frontline ally|weakest ally|linked ally|oathsworn|adjacent allies|"
    r"highest (?:initial )?attack rating|allied target)\b",
    re.I,
)
ALLY_TRIGGER_ONLY_RE = re.compile(
    r"\b(?:when|whenever|if|each time|after)\s+(?:an?\s+)?(?:allied|ally|teammate)[^.,;]{0,35}?(?:dies?|is defeated|is slain|falls?|takes? damage|is alive|casts?)",
    re.I,
)

# Faction-conditional ally buff detector (e.g., Albedo's "Dimensional allies").
FACTION_BUFF_RE = re.compile(
    r"\b(Lightbearer|Mauler|Wilder|Graveborn|Celestial|Hypogean|Dimensional|Draconis)\s+(?:allied\s+)?(?:heroes|allies|units?)\b",
    re.I,
)

# Strip cap / boss-reduction clauses before extracting numeric magnitudes so
# "up to 400% of Attack Rating" or "cannot exceed 200%" don't inflate buff/damage values.
CAP_STRIP_RES = (
    re.compile(r"(?:up to|cannot exceed|no more than|capped at|maximum of)\s+\d+%\s*(?:of[^.,;]{0,45}?(?:attack rating|atk|health|hp|defense))", re.I),
    re.compile(r"(?:reduced by|decreased by)\s+\d+%\s*(?:against|versus|when fighting)\s+boss(?:es)?", re.I),
    re.compile(r"against\s+boss(?:es)?[^.,;]{0,35}?\d+%", re.I),
)

STACK_RE = re.compile(
    r"(?:stack(?:s|ing)?\s+up to|up to|maximum of|max(?:imum)?)\s+(\d+)\s*(?:times|stacks?)",
    re.I,
)

# Core quantitative & mechanical features over full skill + SI + Furniture + Engraving + SP text.
# Supports bidirectional phrasing ("Attack Rating by 40%" OR "40% Attack Rating", "takes 40% less damage").
# Tuple: (key, label, unit_scale, weight, regex, is_num, max_cap, max_stack_raw)
FEATURE_DEFS = (
    ("atk_buff",       "ATK buff",        25.0, 1.3, re.compile(r"(?:(?:increas\w+|boost\w+|rais\w+|gain\w+|grant\w+)[^.,;]{0,55}?(?:attack rating|atk)[^.,;]{0,30}?(\d+)%|(?:increas\w+|boost\w+|rais\w+|gain\w+|grant\w+)[^.,;]{0,30}?(\d+)%\s+(?:increased\s+|additional\s+|more\s+|bonus\s+)?(?:attack rating|atk)\b)", re.I), True, 300, 45),
    ("dmg_amp",        "DMG amp",         35.0, 1.5, re.compile(r"(?:(?:damage (?:dealt|taken|received)|more damage|additional damage|amplif\w+[^.,;]{0,20}?damage)[^.,;]{0,40}?(\d+)%|(\d+)%\s+(?:more|additional|increased)\s+damage\b)", re.I), True, 300, 45),
    ("crit_cda",       "Crit/CDA",        15.0, 1.2, re.compile(r"(?:(?:crit rating|crit damage(?: amplification)?|critical strike|cda)[^.,;]{0,35}?(\d+)(?!%)|(\d+)\s+(?:points?\s+of\s+)?(?:additional\s+|increased\s+)?(?:crit rating|crit damage(?: amplification)?|cda)\b)", re.I), True, 120, 30),
    ("haste",          "Haste",           15.0, 1.1, re.compile(r"(?:\bhaste[^.,;]{0,35}?(\d+)(?!%)|(\d+)\s+(?:points?\s+of\s+)?(?:additional\s+|increased\s+)?haste\b)", re.I), True, 120, 30),
    ("energy_feed",    "energy",         100.0, 1.4, re.compile(r"(?:restor\w+|recover\w+|gain\w+|grant\w+)[^.,;]{0,45}?(\d+)\s*(?:points? of )?energy", re.I), True, 800, 120),
    ("energy_drain",   "energy drain",   100.0, 1.1, re.compile(r"(?:drain\w+|reduc\w+|los\w+|steal\w+)[^.,;]{0,45}?(\d+)\s*(?:points? of )?energy", re.I), True, 800, 100),
    ("shield",         "shields",        150.0, 1.3, re.compile(r"\bshield[^.,;]{0,45}?(\d+)%", re.I), True, 1200, 200),
    ("heal",           "healing",        100.0, 1.3, re.compile(r"(?:heal\w*|recover\w*|restor\w+)[^.,;]{0,40}?(?:health|hp)[^.,;]{0,30}?(\d+)%", re.I), True, 1000, 100),
    ("dmg_reduction",  "DMG resist",      20.0, 1.2, re.compile(r"(?:(?:reduc\w+[^.,;]{0,30}?damage (?:taken|received)|damage reduction|less damage)[^.,;]{0,30}?(\d+)%|(\d+)%\s+(?:less|reduced)\s+damage\b)", re.I), True, 100, 30),
    ("burst_mult",     "burst DMG",      150.0, 1.4, re.compile(r"(?:deals?|inflicts?|damage\s+(?:equal\s+to|of))[^.,;]{0,40}?(\d{3,4})%\s*(?:of[^.,;]{0,30}?)?(?:attack|atk|dragonspeak|divine)", re.I), True, 1500, 0),
    ("normal_atk_dps", "normal-ATK DPS",   1.0, 1.3, re.compile(r"(?:normal attacks?[^.,;]{0,35}?(?:deal|trigger|additional|crit|pierce|enhanced|speed|damage)|attack speed[^.,;]{0,25}?increas)", re.I), False, 0, 0),
    ("erosion",        "Erosion",         15.0, 1.3, re.compile(r"(?:\berosion\b[^.,;]{0,30}?(\d+)(?!%)|(\d+)\s+(?:points?\s+of\s+)?erosion\b)", re.I), True, 100, 25),
    ("erosion_kit",    "Erosion",          1.0, 1.1, re.compile(r"\berosion\b", re.I), False, 0, 0),
    ("mp_pp",          "MP/PP",           15.0, 1.2, re.compile(r"(?:(?:magic pierce|physical pierce|\bMP\b|\bPP\b)[^.,;]{0,30}?(\d+)(?!%)|(\d+)\s+(?:points?\s+of\s+)?(?:magic pierce|physical pierce|\bMP\b|\bPP\b))", re.I), True, 100, 25),
    ("hp_pct_dmg",     "HP% DMG",          1.0, 1.3, re.compile(r"(?:max(?:imum)? health|current health)[^.,;]{0,35}?(?:damage|health loss|loses? health)", re.I), False, 0, 0),
    ("health_loss",    "health loss",      1.0, 1.4, re.compile(r"(?:health loss|loses? health|dragonspeak damage|divine damage)", re.I), False, 0, 0),
    ("cheat_death",    "cheat-death",      1.0, 1.4, re.compile(r"(?:fatal damage|invincib\w*|cannot die|cheat death|untargetable|immune to damage)", re.I), False, 0, 0),
    ("cc_control",     "CC",               1.0, 1.1, re.compile(r"(?:stun\w*|freez\w*|petrif\w*|fear\w*|charm\w*|taunt\w*|horrif\w*|silenc\w*|banish\w*|knock\w*)", re.I), False, 0, 0),
    ("cc_immune",      "CC immunity",      1.0, 1.2, re.compile(r"(?:immune to control|control immun\w*|immunity to control)", re.I), False, 0, 0),
    ("def_shred",      "DEF/res shred",    1.0, 1.2, re.compile(r"(?:reduc\w+|lower\w+|decreas\w+)[^.,;]{0,40}?(?:defense|physical resist|magic resist|tenacity|damage resist)", re.I), False, 0, 0),
    ("summon",         "summons",          1.0, 1.0, re.compile(r"\b(?:summons?\s+(?:a|an|the|\d|up\s+to|two|three|his|her|its)|spawns?\s+(?:a|an|the|\d))\b", re.I), False, 0, 0),
    ("cleanse",        "cleanse",          1.0, 1.1, re.compile(r"(?:dispel\w*|cleans\w*|remov\w+[^.,;]{0,25}?debuff)", re.I), False, 0, 0),
    ("stat_share",     "stat share",       1.0, 1.4, re.compile(r"(?:gains?\s+\d+%[^.,;]{0,30}?(?:initial|attributes|attack|insight|tenacity)|shares?[^.,;]{0,30}?attributes|attribute-sharing)", re.I), False, 0, 0),
    ("buff_ext",       "buff/debuff ext",  1.0, 1.0, re.compile(r"(?:extend\w*[^.,;]{0,30}?(?:duration|buff|debuff)|cannot be dispelled|undispellable)", re.I), False, 0, 0),
)

# Additive ally-directed support dimensions so team buffers don't collide with selfish carries
# (e.g. Lavatune vs Saitama) without fragmenting core mechanic overlap.
ALLY_DIM_SPECS = (
    ("ally_buff_kit",    "ally buffs",   1.7, re.compile(r"(?:attack rating|atk|crit|haste|damage|pierce|\bMP\b|\bPP\b|erosion|attributes)", re.I)),
    ("ally_battery_kit", "ally energy",  1.6, re.compile(r"\benergy\b", re.I)),
    ("ally_sustain_kit", "ally sustain", 1.5, re.compile(r"(?:heal\w*|health|hp|shield|damage (?:taken|received)|less damage|fatal damage|cannot die|immune to damage)", re.I)),
)

# Unique signature mechanics that have no true 1-for-1 clone; penalize candidates lacking them.
SIGNATURE_MECHANICS = (
    ("entry_delay",        re.compile(r"(?:delays?[^.]{0,40}?enter|entering the battlefield[^.]{0,40}?delay|d[eé]j[aà]\s+vu|0\.75\s*s)", re.I)),
    ("frontline_immunity", re.compile(r"(?:winter's call|other frontline ally[^.]{0,40}?immune)", re.I)),
    ("time_stop",          re.compile(r"(?:time freezes|time trap|freezes? time|time suspension|suspends? time|pauses? time)", re.I)),
)

LABEL_BY_KEY = {k: lbl for k, lbl, *_ in FEATURE_DEFS}
for k, lbl, *_ in ALLY_DIM_SPECS:
    LABEL_BY_KEY[k] = lbl


def http_json(url, key):
    req = urllib.request.Request(url, headers={"apikey": key, "Authorization": f"Bearer {key}"})
    with urllib.request.urlopen(req, timeout=20) as r:
        return json.loads(r.read().decode("utf-8"))


def fetch_all(supa_url, key, path):
    out, offset = [], 0
    while True:
        batch = http_json(f"{supa_url}/rest/v1/{path}&limit=1000&offset={offset}", key)
        if not batch:
            break
        out.extend(batch)
        offset += len(batch)
        if len(batch) < 1000:
            break
    return out


def slice_by_level(text, marker_re, max_level, include_preamble=True):
    """Keep only unlock sections whose numeric threshold is <= max_level."""
    if not text or max_level < 0:
        return ""
    matches = list(marker_re.finditer(text))
    if not matches:
        return text if include_preamble and max_level > 0 else ""
    kept = []
    if include_preamble:
        kept.append(text[: matches[0].start()])
    for idx, m in enumerate(matches):
        lvl = int(m.group(1))
        end = matches[idx + 1].start() if idx + 1 < len(matches) else len(text)
        if lvl <= max_level:
            kept.append(text[m.start() : end])
    return "\n".join(kept)


def clean_sentence_for_nums(sent):
    s = sent
    for pat in CAP_STRIP_RES:
        s = pat.sub(" ", s)
    return s


def extract_profile_from_blocks(hero, blocks):
    full = "\n".join(blocks)
    num_hits = defaultdict(list)
    bool_hits = Counter()
    ally_hits = Counter()

    for block in blocks:
        sentences = [s.strip() for s in re.split(r"(?<=[.!?])\s+|\n+", block) if s.strip()]
        for sent in sentences:
            cleaned = clean_sentence_for_nums(sent)
            stack_m = STACK_RE.search(sent)
            stacks = min(100, int(stack_m.group(1))) if stack_m else 1

            for key, _lbl, _scale, _w, pat, is_num, max_cap, max_stack_raw in FEATURE_DEFS:
                ms = pat.findall(cleaned if is_num else sent)
                if not ms:
                    continue
                if is_num:
                    for x in ms:
                        raw_num = next((g for g in x if g), "") if isinstance(x, tuple) else x
                        if isinstance(raw_num, str) and raw_num.isdigit():
                            v = int(raw_num)
                            if stacks > 1 and max_stack_raw > 0 and v <= max_stack_raw:
                                v = min(max_cap if max_cap else 1000, v * stacks)
                            num_hits[key].append(v)
                else:
                    bool_hits[key] += len(ms)

            if ALLY_MENTION_RE.search(sent) and not ALLY_TRIGGER_ONLY_RE.search(sent):
                for akey, _albl, _aw, apat in ALLY_DIM_SPECS:
                    if apat.search(sent):
                        ally_hits[akey] += 1

    vec = {}
    for key, _lbl, unit_scale, w, _pat, is_num, max_cap, _msr in FEATURE_DEFS:
        if is_num:
            nums = num_hits.get(key)
            if nums:
                mx = min(max_cap, max(nums)) if max_cap else max(nums)
                eff_mx = max(0, mx - 250) if key == "burst_mult" else mx
                mag = min(10.0, eff_mx / unit_scale) * (1.0 + 0.10 * min(4, len(nums) - 1))
                vec[key] = w * mag
            else:
                vec[key] = 0.0
        else:
            cnt = bool_hits.get(key, 0)
            vec[key] = w * min(6.0, float(cnt) * 1.15) if cnt else 0.0

    for akey, _albl, aw, _apat in ALLY_DIM_SPECS:
        cnt = ally_hits.get(akey, 0)
        vec[akey] = aw * min(6.0, float(cnt) * 1.4) if cnt else 0.0

    ally_score = sum(vec[k] for k, *_ in ALLY_DIM_SPECS) + vec["stat_share"]
    carry_score = vec["burst_mult"] + vec["normal_atk_dps"] + vec["hp_pct_dmg"] + vec["health_loss"]
    support_ratio = ally_score / (ally_score + carry_score) if (ally_score + carry_score) > 0 else 0.5

    faction_buffs = {m.group(1).lower() for m in FACTION_BUFF_RE.finditer(full)}
    sigs = {k for k, pat in SIGNATURE_MECHANICS if pat.search(full)}
    return {
        "id": hero["id"],
        "name": hero["name"],
        "class": hero.get("class") or "",
        "faction": hero.get("faction") or "",
        "is_awakened": bool(hero.get("is_awakened")),
        "vec": vec,
        "support_ratio": support_ratio,
        "faction_buffs": faction_buffs,
        "sigs": sigs,
    }


def extract_tiered_profiles(hero, skill_row):
    """Build 4 investment-tier skill profiles: base, t203, t30930, t40960."""
    skills = skill_row.get("skills") or []
    base_blocks = [s.get("description", "") for s in skills if isinstance(s, dict) and s.get("description")]
    if skill_row.get("sp_skill"):
        base_blocks.append(str(skill_row["sp_skill"]))

    si_raw = str(skill_row.get("signature_item") or "")
    furn_raw = str(skill_row.get("furniture") or "")
    eng_raw = str(skill_row.get("engraving") or "")

    tiered = {}
    for tkey, max_si, max_furn, max_eng in INVESTMENT_TIERS:
        blocks = list(base_blocks)
        if max_si >= 0 and si_raw:
            s = slice_by_level(si_raw, SI_MARKER_RE, max_si, include_preamble=True)
            if s.strip():
                blocks.append(s)
        if max_furn > 0 and furn_raw:
            f = slice_by_level(furn_raw, FURN_MARKER_RE, max_furn, include_preamble=False)
            if f.strip():
                blocks.append(f)
        if max_eng > 0 and eng_raw:
            e = slice_by_level(eng_raw, ENG_MARKER_RE, max_eng, include_preamble=False)
            if e.strip():
                blocks.append(e)
        tiered[tkey] = extract_profile_from_blocks(hero, blocks)
    return tiered


def directional_ruzicka(target_v, cand_v):
    """Magnitude-aware replacement similarity (target -> candidate).
    Penalizes downgrades (cand < target) at full weight, while extra strength (cand > target)
    is discounted by 0.55x so stronger modern kits aren't punished for having bigger numbers.
    """
    num = 0.0
    den = 0.0
    for k in target_v:
        a = target_v[k]
        b = cand_v[k]
        if a <= 0.0 and b <= 0.0:
            continue
        num += min(a, b)
        den += a + 0.55 * max(0.0, b - a)
    return num / den if den > 0.0 else 0.0


def compute_similarity(target_p, cand_p):
    raw_sim = directional_ruzicka(target_p["vec"], cand_p["vec"])
    cls_bonus = 0.06 if (target_p["class"] and target_p["class"] == cand_p["class"]) else 0.0
    fac_bonus = 0.025 if (target_p["faction"] and target_p["faction"] == cand_p["faction"]) else 0.0

    # Faction-conditional buffer alignment (e.g., Albedo buffing Dimensional allies -> Athena/Fidella).
    cand_fac = (cand_p["faction"] or "").lower()
    if cand_fac and cand_fac in target_p["faction_buffs"]:
        fac_bonus += 0.11

    # Penalize Tank <-> pure Ranger/Mage carry mismatch (stops Thoran outranking Ranger carries for Skylan).
    tank_carry_pen = 0.0
    t_cls, c_cls = target_p["class"], cand_p["class"]
    if (
        (t_cls in ("Ranger", "Mage") and target_p["support_ratio"] < 0.25 and c_cls == "Tank")
        or (t_cls == "Tank" and c_cls in ("Ranger", "Mage") and cand_p["support_ratio"] < 0.25)
    ):
        tank_carry_pen = 0.07

    role_diff = abs(target_p["support_ratio"] - cand_p["support_ratio"])
    role_pen = max(0.0, (role_diff - 0.35) * 0.22)
    missing_sigs = target_p["sigs"] - cand_p["sigs"]
    sig_pen = 0.22 * len(missing_sigs)
    return max(0.0, min(0.99, raw_sim + cls_bonus + fac_bonus - tank_carry_pen - role_pen - sig_pen))


def load_formation_data(supa_url, key):
    fh_rows = fetch_all(supa_url, key, "formation_heroes?select=formation_id,hero_id,substitute_hero_ids")
    usage = Counter()
    for r in fh_rows:
        usage[r["hero_id"]] += 1
    return usage, fh_rows


def run_benchmark(supa_url, key, full_profiles, eligible_cands, fh_rows):
    form_rows = fetch_all(supa_url, key, "formations?select=id,submission_id,slot_key,parent_slot_key")
    s0 = http_json(f"{supa_url}/rest/v1/submissions?select=*&limit=1", key)[0]
    mode_col = "mode_id" if "mode_id" in s0 else ("mode_slug" if "mode_slug" in s0 else "mode")
    sub_rows = fetch_all(supa_url, key, f"submissions?select=id,{mode_col}")
    sub_mode = {s["id"]: s[mode_col] for s in sub_rows}

    gt_swaps = defaultdict(Counter)
    by_form = defaultdict(set)
    for r in fh_rows:
        hid = r["hero_id"]
        by_form[r["formation_id"]].add(hid)
        for shid in (r.get("substitute_hero_ids") or []):
            if shid != hid:
                gt_swaps[hid][shid] += 3

    by_bucket = defaultdict(list)
    for f in form_rows:
        hset = by_form.get(f["id"])
        if not hset or len(hset) != 5:
            continue
        mode = sub_mode.get(f["submission_id"], "")
        base_slot = f.get("parent_slot_key") or f.get("slot_key") or ""
        if str(mode) in ("treasure-scramble", "3"):
            base_slot = "ts"
        by_bucket[(mode, base_slot)].append(frozenset(hset))

    for sets in by_bucket.values():
        uniq = list(set(sets))
        for i in range(len(uniq)):
            for j in range(i + 1, len(uniq)):
                diff = uniq[i] ^ uniq[j]
                if len(diff) == 2:
                    a, c = tuple(diff)
                    gt_swaps[a][c] += 1
                    gt_swaps[c][a] += 1

    eligible_set = set(eligible_cands)
    hits1 = hits3 = hits5 = hits10 = total = 0
    mrr_sum = 0.0
    for hid, subs in gt_swaps.items():
        if hid not in full_profiles:
            continue
        valid_subs = {s for s, cnt in subs.items() if cnt >= 2 and s in eligible_set}
        if not valid_subs:
            continue
        p = full_profiles[hid]
        ranked = sorted(
            ((compute_similarity(p, full_profiles[ohid]), ohid) for ohid in eligible_cands if ohid != hid),
            reverse=True,
        )
        top_ids = [ohid for _, ohid in ranked]
        total += 1
        first_rank = min((top_ids.index(s) + 1 for s in valid_subs if s in top_ids), default=999)
        if first_rank <= 1:
            hits1 += 1
        if first_rank <= 3:
            hits3 += 1
        if first_rank <= 5:
            hits5 += 1
        if first_rank <= 10:
            hits10 += 1
        if first_rank < 999:
            mrr_sum += 1.0 / first_rank

    print(f"\nBenchmark over {total} heroes with recurring real guide swaps (cnt>=2):")
    print(f"  Hit@1={hits1/total:.1%}, Hit@3={hits3/total:.1%}, Hit@5={hits5/total:.1%}, Hit@10={hits10/total:.1%}, MRR={mrr_sum/total:.3f}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--top-k", type=int, default=10, help="Top similar heroes to store per hero")
    ap.add_argument("--min-sim", type=float, default=0.45, help="Minimum directional Ruzicka similarity threshold")
    ap.add_argument("--min-usage", type=int, default=2, help="Minimum total DB formation appearances to be eligible as a candidate")
    ap.add_argument("--inspect", default="", help="Comma-separated hero names to print detailed top matches")
    ap.add_argument("--benchmark", action="store_true", help="Evaluate Hit@K and MRR against real 1-for-1 guide swaps")
    args = ap.parse_args()

    supa_url = os.environ.get("SUPABASE_URL", "https://leqttkaxdsjyjsmeiqaw.supabase.co")
    key = os.environ["SUPABASE_SERVICE_ROLE_KEY"]

    heroes = {h["id"]: h for h in http_json(f"{supa_url}/rest/v1/heroes?select=id,name,faction,class,is_awakened&limit=500", key)}
    skill_rows = http_json(f"{supa_url}/rest/v1/hero_skills?select=hero_id,skills,signature_item,furniture,engraving,sp_skill&limit=500", key)
    usage, fh_rows = load_formation_data(supa_url, key)

    tiered_profiles = {}
    for sr in skill_rows:
        h = heroes.get(sr["hero_id"])
        if not h:
            continue
        tiered_profiles[h["id"]] = extract_tiered_profiles(h, sr)

    full_profiles = {hid: tp["t40960"] for hid, tp in tiered_profiles.items()}
    eligible_cands = [ohid for ohid in full_profiles if usage.get(ohid, 0) >= args.min_usage]
    print(f"Built 4-tier skill profiles for {len(full_profiles)} heroes ({len(eligible_cands)} active candidates with >={args.min_usage} DB uses).")

    similarity_map = {}
    for hid, p in sorted(full_profiles.items()):
        cands = []
        for ohid in eligible_cands:
            if ohid == hid:
                continue
            op_full = full_profiles[ohid]
            sim_full = compute_similarity(p, op_full)
            if sim_full < args.min_sim:
                continue

            # Compute candidate similarity at [base, 203, 203e30, 209e30, 309e30, 309e60, 409e60].
            t_raw = [
                compute_similarity(p, tiered_profiles[ohid][tkey])
                for tkey, *_ in INVESTMENT_TIERS[:-1]
            ] + [sim_full]
            # Clamp downward from max tier so unlocking SI/Furn/Eng never reduces similarity.
            t_mono = list(t_raw)
            for i in range(len(t_mono) - 2, -1, -1):
                t_mono[i] = min(t_mono[i], t_mono[i + 1])

            shared = sorted(
                ((k, min(p["vec"][k], op_full["vec"][k])) for k in p["vec"] if p["vec"][k] > 0 and op_full["vec"][k] > 0),
                key=lambda x: -x[1],
            )
            traits = []
            for k, _ in shared:
                lbl = LABEL_BY_KEY[k]
                if lbl not in traits:
                    traits.append(lbl)
                if len(traits) == 3:
                    break
            cands.append((sim_full, ohid, [round(x, 3) for x in t_mono], traits))

        cands.sort(key=lambda x: -x[0])
        top = cands[: args.top_k]
        if top:
            similarity_map[hid] = [
                {"hid": ohid, "sim": round(sim, 3), "tiers": tiers, "traits": traits}
                for sim, ohid, tiers, traits in top
            ]

    # Write compact TypeScript data file
    lines = [
        "// Auto-generated by tools/build-hero-skill-similarity.py from Supabase public.hero_skills.",
        "// Do not edit manually; re-run after adding new heroes to public.hero_skills.",
        "",
        "export interface HeroSkillMatch {",
        "  readonly hid: number;",
        "  readonly sim: number;",
        "  /** Similarity at candidate investment tiers: [base, 203, 203e30, 209e30, 309e30, 309e60, 409e60]. */",
        "  readonly tiers: readonly [number, number, number, number, number, number, number];",
        "  readonly traits: readonly string[];",
        "}",
        "",
        "export const HERO_SKILL_SIMILARITY: Readonly<Record<number, readonly HeroSkillMatch[]>> = {",
    ]
    for hid in sorted(similarity_map.keys()):
        entries = similarity_map[hid]
        compact = ", ".join(
            f"{{ hid: {e['hid']}, sim: {e['sim']}, tiers: {json.dumps(e['tiers'])}, traits: {json.dumps(e['traits'])} }}"
            for e in entries
        )
        lines.append(f"  {hid}: [{compact}],")
    lines.append("};")
    lines.append("")

    OUT_TS.write_text("\n".join(lines), encoding="utf-8")
    print(f"Wrote {len(similarity_map)} hero similarity lists to {OUT_TS} ({OUT_TS.stat().st_size / 1024:.1f} KB).")

    if args.benchmark:
        run_benchmark(supa_url, key, full_profiles, eligible_cands, fh_rows)

    if args.inspect:
        wanted = [w.strip().lower() for w in args.inspect.split(",") if w.strip()]
        for w in wanted:
            matches = [p for p in full_profiles.values() if p["name"].lower() == w]
            if not matches:
                matches = [p for p in full_profiles.values() if w in p["name"].lower()]
            for p in matches[:1]:
                print(f"\n=== {p['name']} (#{p['id']}, {p['class']}, {p['faction']}, sup={p['support_ratio']:.2f}, fb={sorted(p['faction_buffs'])}) ===")
                top = similarity_map.get(p["id"], [])
                if not top:
                    print("  (no high-confidence skill clone >= min-sim)")
                for e in top[:5]:
                    op = full_profiles[e["hid"]]
                    t_str = ", ".join(f"{x:.2f}" for x in e["tiers"])
                    print(f"  -> {op['name']:22s} ({op['class']:7s}) tiers=[{t_str}] | {', '.join(e['traits'])}")


if __name__ == "__main__":
    main()
