#!/usr/bin/env python3
"""Fetch full AFK Arena hero skills (Skills, SI, Furniture, Engraving, SP)
from afk-arena.fandom.com MediaWiki API into a local SQLite database.

Usage:
  python3 tools/fetch-hero-skills.py --db /path/to/hero-skills.sqlite [--limit N] [--meta-only]
"""

import argparse
import concurrent.futures
import html as html_lib
import json
import os
import re
import sqlite3
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

FANDOM_API = "https://afk-arena.fandom.com/api.php"
AFK_GLOBAL_BASE = "https://www.afk.global/afk-arena/characters"
USER_AGENT = "afk-arena-teams-skill-fetcher/1.0"

# Known Fandom page title overrides where search/name matching can be ambiguous
PAGE_TITLE_OVERRIDES = {
    "elijah-lailah": "Elijah & Lailah",
    "adrian-elyse": "Adrian & Elyse",
    "judy-punch": "Judy & Punch",
    "canisa-ruke": "Canisa & Ruke",
    "queen": "QUEEN",
    "joker": "JOKER",
    "sung-jinwoo": "Sung Jinwoo",
    "cha-hae-in": "Cha Hae-In",
    "kafka-hibino": "Kafka Hibino",
    "kikoru-shinomiya": "Kikoru Shinomiya",
    "shalltear-bloodfallen": "Shalltear Bloodfallen",
    "ais-wallenstein": "Ais Wallenstein",
    "terrible-tornado": "Terrible Tornado",
    "prince-of-persia": "Prince of Persia",
    "robin-hood": "Robin Hood",
    "utopia": "Utopia",
    "highborn-gwyneth": "Gwyneth - Winged Vanquisher",
}


def http_json(url, headers=None, timeout=15, retries=2):
    hdrs = {"User-Agent": USER_AGENT}
    if headers:
        hdrs.update(headers)
    for attempt in range(retries + 1):
        try:
            req = urllib.request.Request(url, headers=hdrs)
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return json.loads(r.read().decode("utf-8"))
        except Exception:
            if attempt >= retries:
                raise
            time.sleep(0.5 * (attempt + 1))


def clean_wikitext(text):
    if not text:
        return ""
    # Remove HTML comments
    text = re.sub(r"<!--.*?-->", "", text, flags=re.S)
    # Remove file/image links
    text = re.sub(r"\[\[(?:File|Image):[^\]]+\]\]", "", text, flags=re.I)
    # Replace [[Target|Label]] -> Label and [[Target]] -> Target
    text = re.sub(r"\[\[[^|\]]+\|([^\]]+)\]\]", r"\1", text)
    text = re.sub(r"\[\[([^\]]+)\]\]", r"\1", text)
    # Replace simple templates like {{Color|...|text}} or {{Icon|...}}
    text = re.sub(r"\{\{[^|{}]+\|[^|{}]+\|([^{}]+)\}\}", r"\1", text)
    text = re.sub(r"\{\{[^{}]*\}\}", "", text)
    # Remove bold/italic wiki quotes and HTML tags
    text = text.replace("'''", "").replace("''", "")
    text = re.sub(r"<br\s*/?>", "\n", text, flags=re.I)
    text = re.sub(r"<[^>]+>", "", text)
    # Normalize whitespace
    lines = [re.sub(r"[ \t]+", " ", ln).strip() for ln in text.splitlines()]
    return "\n".join(ln for ln in lines if ln)


def fetch_wikitext(page_title):
    q = urllib.parse.urlencode({
        "action": "parse",
        "page": page_title,
        "prop": "wikitext",
        "redirects": "1",
        "format": "json",
    })
    d = http_json(f"{FANDOM_API}?{q}")
    if "error" in d:
        return None, None
    p = d.get("parse") or {}
    wt = (p.get("wikitext") or {}).get("*", "")
    return p.get("title") or page_title, wt


def search_fandom_titles(query, limit=8):
    q = urllib.parse.urlencode({
        "action": "query",
        "list": "search",
        "srsearch": query,
        "srlimit": str(limit),
        "format": "json",
    })
    d = http_json(f"{FANDOM_API}?{q}")
    return [x["title"] for x in (d.get("query") or {}).get("search", [])]


def is_valid_hero_wikitext(wt, is_awakened):
    if not wt or len(wt) < 400:
        return False
    if not re.search(r"^==\s*'{0,3}Skills'{0,3}\s*==\s*$", wt, re.M | re.I):
        return False
    # If we need the Awakened hero, verify the page mentions Awakened or SP Skill
    if is_awakened:
        low = wt.lower()
        if "awakened" not in low and "sp skill" not in low and "awakened_" not in low and "rarity = awakened" not in low and "== realm ==" not in low:
            return False
    return True


def resolve_hero_page(hero):
    slug = hero["slug"]
    raw_name = hero["name"]
    is_awakened = bool(hero.get("is_awakened"))
    # Strip parenthetical like "(Highborn)" or "(Awakened)"
    base_name = re.sub(r"\s*\([^)]*\)", "", raw_name).strip()

    candidates = []
    if slug in PAGE_TITLE_OVERRIDES:
        candidates.append(PAGE_TITLE_OVERRIDES[slug])

    if is_awakened:
        # Awakened pages on Fandom typically use "Name - Subtitle" (e.g., "Shemira - The Soulreaver", "Hybris - Mirror of Kings")
        # or "Awakened Name"
        search_queries = [f"{base_name} Awakened", f"{base_name} -"]
        seen = set(candidates)
        for sq in search_queries:
            try:
                for title in search_fandom_titles(sq, limit=8):
                    tl = title.lower()
                    if base_name.lower() in tl and title not in seen:
                        # Prefer titles with " - " (Awakened subtitle convention) or "awakened"
                        if " - " in title or "awakened" in tl:
                            candidates.append(title)
                            seen.add(title)
            except Exception:
                pass
        if base_name not in seen:
            candidates.append(base_name)
    else:
        candidates.append(base_name)
        try:
            for title in search_fandom_titles(base_name, limit=5):
                if title not in candidates and base_name.lower() in title.lower():
                    # Skip Awakened subtitle pages when looking for non-awakened hero
                    if " - " not in title:
                        candidates.append(title)
        except Exception:
            pass

    for title in candidates:
        try:
            resolved_title, wt = fetch_wikitext(title)
            if wt and is_valid_hero_wikitext(wt, is_awakened):
                return resolved_title, wt
        except Exception:
            continue

    # Fallback: if awakened check was too strict (some new awakened heroes like Hybris have no base form)
    if is_awakened:
        for title in candidates:
            try:
                resolved_title, wt = fetch_wikitext(title)
                if wt and ("== Skills ==" in wt or "==Skills==" in wt):
                    return resolved_title, wt
            except Exception:
                continue

    return None, None


def split_sections(wt):
    """Split wikitext into top-level == Section == blocks."""
    sections = {}
    matches = list(re.finditer(r"^==\s*([^=]+?)\s*==\s*(?:<!--.*?-->\s*)*$", wt, re.M))
    for i, m in enumerate(matches):
        name = m.group(1).replace("'''", "").replace("''", "").replace("\xa0", " ").strip().lower()
        start = m.end()
        end = matches[i + 1].start() if i + 1 < len(matches) else len(wt)
        sections[name] = wt[start:end].strip()
    return sections


def parse_skills_table(section_wt):
    if not section_wt:
        return []
    skills = []
    # Split on wikitable row separators "|-"
    rows = re.split(r"^\|\-.*$", section_wt, flags=re.M)
    for row in rows:
        if "scope=\"col\"" in row:
            continue
        # Extract skill name from !'''Name''' / !Name or |'''Name'''
        m_name = re.search(r"!\s*(?:'''|\*\*|)?([^|\n!]+?)(?:'''|\*\*|)?\s*$", row, re.M)
        if not m_name:
            m_name = re.search(r"^\|\s*'''([^|\n]+?)'''\s*$", row, re.M)
        if not m_name:
            continue
        sname = clean_wikitext(m_name.group(1))
        if not sname or sname.lower() in ("name", "icon", "description", "unlock level (hero)"):
            continue
        # Extract description (everything after the icon cell or longest cell)
        cells = re.split(r"^\|(?!\})", row, flags=re.M)
        cleaned_cells = [clean_wikitext(c) for c in cells if c.strip()]
        desc_parts = [c for c in cleaned_cells if len(c) > 25 and c != sname]
        desc = "\n".join(desc_parts)
        if desc:
            skills.append({"name": sname, "description": desc})
    return skills


def parse_hero_wikitext(wt):
    secs = split_sections(wt)
    skills = parse_skills_table(secs.get("skills", ""))
    sp_text = ""
    for k, v in secs.items():
        if "sp" in k.split() or "awakened" in k or k == "realm":
            sp_text = clean_wikitext(v)
            break
    # Also check if SP skill is inside == Skills ==
    if not sp_text:
        for sk in skills:
            if "sp" in sk["name"].lower() or "awakened" in sk["name"].lower():
                sp_text = f"{sk['name']}: {sk['description']}"
                break

    si_text = clean_wikitext(secs.get("signature item", "") or secs.get("signature items", ""))
    furn_text = clean_wikitext(secs.get("furniture set bonuses", "") or secs.get("furniture", ""))
    eng_text = clean_wikitext(secs.get("engraving abilities", "") or secs.get("eternal engravings", ""))

    # Extract hero infobox role/type
    role_m = re.search(r"\|\s*role\s*=\s*([^\n|]+)", wt, re.I)
    wiki_role = clean_wikitext(role_m.group(1)) if role_m else ""

    return {
        "wiki_role": wiki_role,
        "skills": skills,
        "signature_item": si_text,
        "furniture": furn_text,
        "engraving": eng_text,
        "sp_skill": sp_text,
    }


def clean_html_text(fragment):
    if not fragment:
        return ""
    s = re.sub(r"<script.*?</script>|<style.*?</style>", " ", fragment, flags=re.S | re.I)
    s = re.sub(r"<br\s*/?>|</(?:p|div|li|tr|h\d)>", "\n", s, flags=re.I)
    s = re.sub(r"<[^>]+>", " ", s)
    s = html_lib.unescape(s)
    lines = [re.sub(r"[ \t]+", " ", ln).strip() for ln in s.splitlines()]
    # Join inline percentage/number fragments cleanly
    return "\n".join(ln for ln in lines if ln)


def fetch_from_afk_global(hero):
    """Fallback fetcher for newly released heroes not yet on Fandom, using afk.global."""
    slug = hero["slug"]
    base_name = re.sub(r"\s*\([^)]*\)", "", hero["name"]).strip().lower()
    base_slug = re.sub(r"[^a-z0-9]+", "-", base_name).strip("-")
    candidates = []
    for s in (slug, re.sub(r"^(?:awakened|highborn)-", "", slug), base_slug):
        if s and s not in candidates:
            candidates.append(s)

    page_html = None
    page_url = None
    for cand in candidates:
        u = f"{AFK_GLOBAL_BASE}/{cand}"
        try:
            req = urllib.request.Request(u, headers={"User-Agent": "Mozilla/5.0"})
            with urllib.request.urlopen(req, timeout=15) as r:
                page_html = r.read().decode("utf-8", errors="replace")
                page_url = u
                break
        except Exception:
            continue
    if not page_html or 'id="skills"' not in page_html:
        return None, None, None

    def slice_between(start_id, end_ids):
        m0 = re.search(rf'id="{re.escape(start_id)}"', page_html)
        if not m0:
            return ""
        start = m0.start()
        end = len(page_html)
        for eid in end_ids:
            m1 = re.search(rf'id="{re.escape(eid)}"', page_html[start + 10 :])
            if m1:
                end = min(end, start + 10 + m1.start())
        return page_html[start:end]

    skills_chunk = slice_between("skills", ["signature", "furniture", "engraving", "lore"])
    # Split individual skill blocks (id="skill-400", id="skill-1", ...)
    skill_starts = list(re.finditer(r'id="(skill-\d+)"', skills_chunk))
    skills = []
    sp_skill = ""
    for i, m in enumerate(skill_starts):
        sid = m.group(1)
        seg = skills_chunk[m.start() : (skill_starts[i + 1].start() if i + 1 < len(skill_starts) else len(skills_chunk))]
        txt = clean_html_text(seg)
        lines = txt.splitlines()
        sname = lines[0] if lines else sid
        desc = "\n".join(lines[1:]).strip() if len(lines) > 1 else txt
        if sid == "skill-400":
            sp_skill = f"{sname}: {desc}"
        skills.append({"name": sname, "description": desc})

    si_text = clean_html_text(slice_between("signature", ["furniture", "engraving", "lore"]))
    furn_text = clean_html_text(slice_between("furniture", ["engraving", "lore"]))
    eng_text = clean_html_text(slice_between("engraving", ["lore"]))

    parsed = {
        "wiki_role": "",
        "skills": skills,
        "signature_item": si_text,
        "furniture": furn_text,
        "engraving": eng_text,
        "sp_skill": sp_skill,
    }
    return f"{hero['name']} (afk.global)", parsed, page_url


def load_supabase_heroes(meta_only=False):
    supa_url = os.environ.get("SUPABASE_URL", "https://leqttkaxdsjyjsmeiqaw.supabase.co")
    key = os.environ["SUPABASE_SERVICE_ROLE_KEY"]
    hdrs = {"apikey": key, "Authorization": f"Bearer {key}"}
    heroes = http_json(f"{supa_url}/rest/v1/heroes?select=id,slug,name,faction,class,rarity,is_awakened&order=id.asc&limit=500", headers=hdrs)
    # Filter to Ascended/Awakened/Highborn/Dimensional (skip fodder rare/common heroes)
    heroes = [h for h in heroes if (h.get("rarity") or "").lower() not in ("common", "rare")]
    if meta_only:
        # Only heroes appearing in at least 1 formation
        used = set()
        offset = 0
        while True:
            batch = http_json(f"{supa_url}/rest/v1/formation_heroes?select=hero_id&limit=1000&offset={offset}", headers=hdrs)
            if not batch:
                break
            used.update(r["hero_id"] for r in batch)
            offset += len(batch)
            if len(batch) < 1000:
                break
        heroes = [h for h in heroes if h["id"] in used]
    return heroes


def init_db(db_path):
    Path(db_path).parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(db_path)
    conn.execute("""
        CREATE TABLE IF NOT EXISTS hero_skills (
            hero_id INTEGER PRIMARY KEY,
            slug TEXT NOT NULL,
            name TEXT NOT NULL,
            faction TEXT,
            hero_class TEXT,
            is_awakened INTEGER NOT NULL,
            wiki_title TEXT,
            wiki_role TEXT,
            skills_json TEXT,
            signature_item TEXT,
            furniture TEXT,
            engraving TEXT,
            sp_skill TEXT,
            raw_wikitext TEXT,
            fetched_at TEXT DEFAULT CURRENT_TIMESTAMP
        )
    """)
    conn.commit()
    return conn


def upload_rows_to_supabase(rows):
    """Upsert parsed hero skill rows into public.hero_skills via Supabase REST."""
    if not rows:
        return 0
    supa_url = os.environ.get("SUPABASE_URL", "https://leqttkaxdsjyjsmeiqaw.supabase.co")
    key = os.environ["SUPABASE_SERVICE_ROLE_KEY"]
    headers = {
        "apikey": key,
        "Authorization": f"Bearer {key}",
        "Content-Type": "application/json",
        "Prefer": "resolution=merge-duplicates,return=minimal",
    }
    uploaded = 0
    for i in range(0, len(rows), 40):
        chunk = rows[i : i + 40]
        data = json.dumps(chunk, ensure_ascii=False).encode("utf-8")
        req = urllib.request.Request(
            f"{supa_url}/rest/v1/hero_skills?on_conflict=hero_id",
            data=data,
            headers=headers,
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=30) as r:
            r.read()
        uploaded += len(chunk)
    return uploaded


def load_existing_supabase_skill_ids():
    supa_url = os.environ.get("SUPABASE_URL", "https://leqttkaxdsjyjsmeiqaw.supabase.co")
    key = os.environ["SUPABASE_SERVICE_ROLE_KEY"]
    hdrs = {"apikey": key, "Authorization": f"Bearer {key}"}
    rows = http_json(f"{supa_url}/rest/v1/hero_skills?select=hero_id&limit=1000", headers=hdrs)
    return {r["hero_id"] for r in rows}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--db", default="", help="Optional local SQLite DB path (for caching/offline inspection)")
    ap.add_argument("--upload-supabase", action="store_true", help="Upsert fetched skills into Supabase public.hero_skills")
    ap.add_argument("--only-missing", action="store_true", help="Skip heroes already present in Supabase public.hero_skills")
    ap.add_argument("--from-sqlite", default="", help="Upload existing rows from a local SQLite DB directly to Supabase without re-fetching")
    ap.add_argument("--meta-only", action="store_true", help="Only fetch heroes used in formations")
    ap.add_argument("--limit", type=int, default=0, help="Limit number of heroes (for testing)")
    ap.add_argument("--workers", type=int, default=6, help="Concurrent MediaWiki requests")
    args = ap.parse_args()

    if args.from_sqlite:
        conn = sqlite3.connect(args.from_sqlite)
        db_rows = conn.execute(
            "SELECT hero_id, wiki_title, wiki_role, skills_json, signature_item, furniture, engraving, sp_skill FROM hero_skills"
        ).fetchall()
        conn.close()
        payload = [
            {
                "hero_id": r[0],
                "wiki_title": r[1],
                "wiki_role": r[2] or None,
                "skills": json.loads(r[3] or "[]"),
                "signature_item": r[4] or None,
                "furniture": r[5] or None,
                "engraving": r[6] or None,
                "sp_skill": r[7] or None,
                "source_url": f"https://afk-arena.fandom.com/wiki/{urllib.parse.quote((r[1] or '').replace(' ', '_'))}",
            }
            for r in db_rows
        ]
        n = upload_rows_to_supabase(payload)
        print(f"Uploaded {n} hero skill rows from {args.from_sqlite} into Supabase public.hero_skills.")
        return

    heroes = load_supabase_heroes(meta_only=args.meta_only)
    if args.only_missing:
        existing = load_existing_supabase_skill_ids()
        heroes = [h for h in heroes if h["id"] not in existing]
    if args.limit > 0:
        heroes = heroes[: args.limit]
    if not heroes:
        print("All Ascended-tier heroes already have rows in public.hero_skills!")
        return
    print(f"Fetching Fandom skill pages for {len(heroes)} heroes (workers={args.workers})...", flush=True)

    conn = init_db(args.db) if args.db else None
    ok, missing = 0, []
    supa_payload = []

    def worker(h):
        title, wt = resolve_hero_page(h)
        if wt:
            parsed = parse_hero_wikitext(wt)
            src_url = f"https://afk-arena.fandom.com/wiki/{urllib.parse.quote(title.replace(' ', '_'))}"
            return h, title, parsed, wt, src_url
        g_title, g_parsed, g_url = fetch_from_afk_global(h)
        if g_parsed:
            return h, g_title, g_parsed, "", g_url
        return h, None, None, None, None

    t0 = time.time()
    with concurrent.futures.ThreadPoolExecutor(max_workers=args.workers) as ex:
        for h, title, parsed, wt, src_url in ex.map(worker, heroes):
            if parsed:
                if conn is not None:
                    conn.execute(
                        """
                        INSERT OR REPLACE INTO hero_skills
                        (hero_id, slug, name, faction, hero_class, is_awakened, wiki_title, wiki_role,
                         skills_json, signature_item, furniture, engraving, sp_skill, raw_wikitext)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            h["id"],
                            h["slug"],
                            h["name"],
                            h.get("faction"),
                            h.get("class"),
                            1 if h.get("is_awakened") else 0,
                            title,
                            parsed["wiki_role"],
                            json.dumps(parsed["skills"], ensure_ascii=False),
                            parsed["signature_item"],
                            parsed["furniture"],
                            parsed["engraving"],
                            parsed["sp_skill"],
                            wt,
                        ),
                    )
                supa_payload.append({
                    "hero_id": h["id"],
                    "wiki_title": title,
                    "wiki_role": parsed["wiki_role"] or None,
                    "skills": parsed["skills"],
                    "signature_item": parsed["signature_item"] or None,
                    "furniture": parsed["furniture"] or None,
                    "engraving": parsed["engraving"] or None,
                    "sp_skill": parsed["sp_skill"] or None,
                    "source_url": src_url,
                })
                ok += 1
            else:
                missing.append((h["id"], h["name"], h["slug"], h.get("is_awakened")))
    if conn is not None:
        conn.commit()
        conn.close()
    if args.upload_supabase and supa_payload:
        uploaded = upload_rows_to_supabase(supa_payload)
        print(f"Uploaded {uploaded} rows to Supabase public.hero_skills.")
    dt = time.time() - t0
    print(f"Done in {dt:.1f}s! Fetched {ok}/{len(heroes)} heroes.")
    if missing:
        print(f"Missing ({len(missing)}):")
        for m in missing:
            print(" ", m)


if __name__ == "__main__":
    main()
