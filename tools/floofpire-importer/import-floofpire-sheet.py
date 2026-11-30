#!/usr/bin/env python3
"""
Floofpire (Cursed Friends / Nightmare Friends) Google Sheet Importer.

Fetches the public `Comps All` tab from Cursed Friends (CR) or Nightmare Friends (NC),
matches the individual 63x63 hero and pet portrait cells against the app's canonical
hero/pet catalog (Supabase + AFK Mine CDN + extra templates), and outputs structured
round comps + ready-to-review lineup formations.

Usage:
  python3 tools/floofpire-importer/import-floofpire-sheet.py --mode cr
  python3 tools/floofpire-importer/import-floofpire-sheet.py --mode nc
  python3 tools/floofpire-importer/import-floofpire-sheet.py --all --out tools/floofpire-importer/output.json
"""

from __future__ import annotations

import argparse
import concurrent.futures
import csv
import hashlib
import io
import json
import re
import sys
import urllib.request
from html.parser import HTMLParser
from pathlib import Path
from typing import Any

import cv2
import numpy as np

REPO_ROOT = Path(__file__).resolve().parents[2]
CACHE_ROOT = Path.home() / ".cache" / "afk-icon-detector-benchmark" / "identity-assets"
PORTRAIT_CACHE = Path.home() / ".cache" / "afk-icon-detector-benchmark" / "floofpire-portraits"
CDN_BASE = "https://raw.githubusercontent.com/afk-mine/cdn/main"

DEFAULT_SHEETS = {
    "cr": {
        "name": "Cursed Friends Comps",
        "mode_slug": "cursed-realm",
        "sheet_id": "1MsZfowlt7qnKnrKLBGGTTdP81VveDFBf70NOyvu1Sac",
        "comps_gid": "755930262",
        "history_gid": "1088435960",
    },
    "nc": {
        "name": "Nightmare Friends Comps",
        "mode_slug": "nightmare-corridor",
        "sheet_id": "1kvSZsdfT9N9woOgFYxh7VDyfe3WNPm4dLPHHS_NOnFg",
        "comps_gid": "1017989486",
        "history_gid": "106749750",
    },
}

USER_AGENT = "Mozilla/5.0 (compatible; afk-arena-teams-importer/1.0)"


# ---------------------------------------------------------------------------
# HTML / CSV sheet fetching & parsing
# ---------------------------------------------------------------------------

class SheetTableParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.rows: list[list[dict[str, Any]]] = []
        self._cur_row: list[dict[str, Any]] | None = None
        self._cur_cell: dict[str, Any] | None = None
        self._in_td = False

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        attr_map = dict(attrs)
        if tag == "tr":
            self._cur_row = []
        elif tag == "td" and self._cur_row is not None:
            self._in_td = True
            self._cur_cell = {
                "text": [],
                "imgs": [],
                "colspan": int(attr_map.get("colspan") or 1),
            }
        elif tag == "img" and self._in_td and self._cur_cell is not None:
            src = attr_map.get("src") or ""
            if src:
                self._cur_cell["imgs"].append(src)

    def handle_endtag(self, tag: str) -> None:
        if tag == "td" and self._in_td and self._cur_row is not None and self._cur_cell is not None:
            self._in_td = False
            self._cur_row.append({
                "text": " ".join("".join(self._cur_cell["text"]).split()),
                "imgs": self._cur_cell["imgs"],
                "colspan": self._cur_cell["colspan"],
            })
            self._cur_cell = None
        elif tag == "tr" and self._cur_row is not None:
            if any(c["text"] or c["imgs"] for c in self._cur_row):
                self.rows.append(self._cur_row)
            self._cur_row = None

    def handle_data(self, data: str) -> None:
        if self._in_td and self._cur_cell is not None:
            self._cur_cell["text"].append(data)


def fetch_bytes(url: str, timeout: int = 20) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read()


def fetch_sheet_html_rows(sheet_id: str, gid: str) -> list[list[dict[str, Any]]]:
    url = f"https://docs.google.com/spreadsheets/d/{sheet_id}/htmlview/sheet?headers=true&gid={gid}"
    html = fetch_bytes(url).decode("utf-8", errors="ignore")
    parser = SheetTableParser()
    parser.feed(html)
    return parser.rows


def fetch_sheet_csv_rows(sheet_id: str, gid: str) -> list[list[str]]:
    url = f"https://docs.google.com/spreadsheets/d/{sheet_id}/export?format=csv&gid={gid}"
    text = fetch_bytes(url).decode("utf-8", errors="ignore")
    return list(csv.reader(io.StringIO(text)))


def parse_damage_value(text: str) -> int | None:
    """Parse damage strings like '52.3B', '890M' into integer damage."""
    m = re.match(r"^\s*([\d,.]+)\s*([BMK]?)\s*$", text, re.IGNORECASE)
    if not m:
        return None
    val = float(m.group(1).replace(",", ""))
    unit = m.group(2).upper()
    mult = {"B": 1_000_000_000, "M": 1_000_000, "K": 1_000, "": 1}[unit]
    return int(round(val * mult))


def parse_time_seconds(text: str) -> float | None:
    """Parse NC kill time like '13.42' into float seconds."""
    m = re.match(r"^\s*(\d+(?:\.\d+)?)\s*$", text)
    if not m:
        return None
    return float(m.group(1))


def parse_count_int(text: str) -> int | None:
    m = re.match(r"^\s*([\d,]+)\s*$", text)
    if not m:
        return None
    return int(m.group(1).replace(",", ""))


def extract_csv_counts(csv_rows: list[list[str]], mode: str) -> dict[tuple[int, str, str], int]:
    """
    Build a lookup (round, metric1, metric2) -> usage_count from the CSV export,
    since Google Sheets htmlview hides the Count column in Comps All.
    """
    counts: dict[tuple[int, str, str], int] = {}
    for row in csv_rows:
        # Strip empty cells (NC has an empty Boss portrait column between Round and Fastest Time)
        cells = [c.strip() for c in row if c.strip()]
        for i in range(len(cells) - 3):
            r_txt, m1, m2, cnt_txt = cells[i], cells[i + 1], cells[i + 2], cells[i + 3]
            if not re.match(r"^[1-6]$", r_txt):
                continue
            if mode == "cr":
                if not re.match(r"^\d+(\.\d+)?[BMK]$", m1, re.I):
                    continue
                if not re.match(r"^\d+(\.\d+)?[BMK]$", m2, re.I):
                    continue
            else:
                if not re.match(r"^\d+\.\d+$", m1):
                    continue
                if not re.match(r"^\d+\.\d+$", m2):
                    continue
            cnt = parse_count_int(cnt_txt)
            if cnt is not None:
                counts[(int(r_txt), m1, m2)] = cnt
                break
    return counts


def parse_comps_all(sheet_id: str, gid: str, mode: str) -> dict[str, Any]:
    html_rows = fetch_sheet_html_rows(sheet_id, gid)
    csv_rows = fetch_sheet_csv_rows(sheet_id, gid)
    csv_counts = extract_csv_counts(csv_rows, mode)

    latest_update = None
    boss_name = None
    weekly_buff = None

    for row in html_rows[:8]:
        texts = [c["text"] for c in row if c["text"]]
        for t in texts:
            if t.startswith("Latest Update:"):
                latest_update = t.replace("Latest Update:", "").strip()
            elif t.startswith("Boss:"):
                boss_name = t.replace("Boss:", "").strip()
            elif re.match(r"^R[1-6]$", t):
                weekly_buff = t

    # Find header row ("Round")
    header_idx = None
    for idx, row in enumerate(html_rows[:12]):
        if any(c["text"] == "Round" for c in row):
            header_idx = idx
            break
    if header_idx is None:
        raise ValueError(f"Could not locate header row in {mode} Comps All sheet")

    entries: list[dict[str, Any]] = []
    for row in html_rows[header_idx + 1 :]:
        if not row:
            continue
        r_txt = row[0]["text"]
        if not re.match(r"^[1-6]$", r_txt):
            continue
        round_num = int(r_txt)

        if mode == "cr":
            if len(row) < 8:
                continue
            m1_txt = row[1]["text"]
            m2_txt = row[2]["text"]
            hero_cells = row[3:8]
            pet_cells = [c for c in row[8:] if c["imgs"]]
            boss_img = None
        else:
            if len(row) < 9:
                continue
            boss_img = row[1]["imgs"][0] if row[1]["imgs"] else None
            m1_txt = row[2]["text"]
            m2_txt = row[3]["text"]
            hero_cells = row[4:9]
            pet_cells = [c for c in row[9:] if c["imgs"]]

        hero_urls = [c["imgs"][0] if c["imgs"] else None for c in hero_cells]
        if sum(1 for u in hero_urls if u) < 3:
            continue
        pet_urls = [c["imgs"][0] for c in pet_cells[:4]]
        usage_count = csv_counts.get((round_num, m1_txt, m2_txt))

        entry: dict[str, Any] = {
            "round": round_num,
            "usage_count": usage_count,
            "hero_urls": hero_urls,
            "pet_urls": pet_urls,
        }
        if mode == "cr":
            entry["highest_damage_text"] = m1_txt
            entry["highest_damage"] = parse_damage_value(m1_txt)
            entry["avg_damage_text"] = m2_txt
            entry["avg_damage"] = parse_damage_value(m2_txt)
        else:
            entry["boss_img_url"] = boss_img
            entry["fastest_time_text"] = m1_txt
            entry["fastest_time"] = parse_time_seconds(m1_txt)
            entry["avg_time_text"] = m2_txt
            entry["avg_time"] = parse_time_seconds(m2_txt)

        entries.append(entry)

    return {
        "mode": mode,
        "sheet_id": sheet_id,
        "gid": gid,
        "latest_update": latest_update,
        "boss_name": boss_name,
        "weekly_buff": weekly_buff,
        "entries": entries,
    }


# ---------------------------------------------------------------------------
# Catalog loading (Supabase REST API with local fallback)
# ---------------------------------------------------------------------------

def load_supabase_config() -> tuple[str, str] | None:
    env_path = REPO_ROOT / "src" / "environments" / "environment.ts"
    if not env_path.exists():
        return None
    text = env_path.read_text(encoding="utf-8")
    url_m = re.search(r"supabaseUrl:\s*'([^']+)'", text)
    key_m = re.search(r"supabaseKey:\s*'([^']+)'", text)
    if url_m and key_m:
        return url_m.group(1), key_m.group(1)
    return None


def load_catalog_from_supabase() -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    cfg = load_supabase_config()
    if not cfg:
        raise RuntimeError("No Supabase config found in src/environments/environment.ts")
    base_url, api_key = cfg
    headers = {"apikey": api_key, "Authorization": f"Bearer {api_key}", "User-Agent": USER_AGENT}

    def fetch_table(path: str) -> list[dict[str, Any]]:
        req = urllib.request.Request(f"{base_url}/rest/v1/{path}", headers=headers)
        with urllib.request.urlopen(req, timeout=15) as resp:
            return json.loads(resp.read().decode("utf-8"))

    heroes = fetch_table("heroes?select=id,slug,name,is_awakened&order=id.asc&limit=1000")
    pets = fetch_table("pets?select=id,slug,name&order=id.asc&limit=200")
    return heroes, pets


# ---------------------------------------------------------------------------
# Portrait downloading & fast template matching
# ---------------------------------------------------------------------------

def download_cached_image(url: str, cache_dir: Path) -> tuple[str, np.ndarray | None]:
    cache_dir.mkdir(parents=True, exist_ok=True)
    key = hashlib.sha256(url.encode("utf-8")).hexdigest()[:24]
    path = cache_dir / f"{key}.img"
    if path.exists():
        data = path.read_bytes()
    else:
        try:
            data = fetch_bytes(url, timeout=15)
            path.write_bytes(data)
        except Exception:
            return key, None
    arr = np.frombuffer(data, np.uint8)
    img = cv2.imdecode(arr, cv2.IMREAD_UNCHANGED)
    if img is None:
        return key, None
    img_hash = hashlib.sha256(data).hexdigest()[:16]
    return img_hash, img


def to_bgr_64(img: np.ndarray, crop_margin: float = 0.0) -> np.ndarray:
    """Convert BGR or BGRA image to 64x64 BGR float32 (compositing alpha on neutral gray if needed)."""
    if img.ndim == 2:
        bgr = cv2.cvtColor(img, cv2.COLOR_GRAY2BGR)
    elif img.shape[2] == 4:
        alpha = img[:, :, 3:4].astype(np.float32) / 255.0
        bgr = (img[:, :, :3].astype(np.float32) * alpha + 128.0 * (1.0 - alpha)).astype(np.uint8)
    else:
        bgr = img[:, :, :3]

    h, w = bgr.shape[:2]
    if crop_margin > 0:
        mx = int(round(w * crop_margin))
        my = int(round(h * crop_margin))
        if w - 2 * mx >= 16 and h - 2 * my >= 16:
            bgr = bgr[my : h - my, mx : w - mx]

    return cv2.resize(bgr, (64, 64), interpolation=cv2.INTER_AREA).astype(np.float32)


def get_alpha_mask_64(img: np.ndarray, crop_margin: float = 0.0) -> np.ndarray:
    h, w = img.shape[:2]
    if img.ndim == 3 and img.shape[2] == 4:
        mask = (img[:, :, 3] > 128).astype(np.float32)
    else:
        mask = np.ones((h, w), dtype=np.float32)
    if crop_margin > 0:
        mx = int(round(w * crop_margin))
        my = int(round(h * crop_margin))
        if w - 2 * mx >= 16 and h - 2 * my >= 16:
            mask = mask[my : h - my, mx : w - mx]
    m64 = cv2.resize(mask, (64, 64), interpolation=cv2.INTER_NEAREST)
    # Broadcast to 3 channels
    return np.repeat(m64[:, :, None], 3, axis=2)


class PortraitMatcher:
    def __init__(self, heroes: list[dict[str, Any]], pets: list[dict[str, Any]]) -> None:
        self.heroes = heroes
        self.pets = pets
        self.hero_templates: list[dict[str, Any]] = []
        self.pet_templates: list[dict[str, Any]] = []
        self._load_templates()

    def _load_cdn_icon(self, subdir: str, rel_path: str) -> np.ndarray | None:
        url = f"{CDN_BASE}/{rel_path}"
        cache_dir = CACHE_ROOT / subdir
        cache_dir.mkdir(parents=True, exist_ok=True)
        # Reuse match-lineup-identities.py cache naming if present, else hash
        fname = rel_path.replace("/", "_")
        local_path = cache_dir / fname
        if not local_path.exists():
            # Also check match-lineup-identities.py's sha1-based cache filename
            sha1_name = hashlib.sha1(url.encode("utf-8")).hexdigest() + Path(rel_path).suffix
            alt_path = cache_dir / sha1_name
            if alt_path.exists():
                local_path = alt_path
            else:
                try:
                    data = fetch_bytes(url, timeout=15)
                    local_path.write_bytes(data)
                except Exception:
                    return None
        arr = np.frombuffer(local_path.read_bytes(), np.uint8)
        return cv2.imdecode(arr, cv2.IMREAD_UNCHANGED)

    def _load_templates(self) -> None:
        # 1. Hero templates: base unit_icon_by_id + framed_unit_icon + extra templates
        def fetch_hero(h: dict[str, Any]) -> list[dict[str, Any]]:
            out = []
            # Base icon (unframed) — primary match for Floofpire's 63x63x3 hero portraits
            base_im = self._load_cdn_icon("hero_base_icon", f"unit_icon_by_id/{h['id']}.webp")
            if base_im is not None:
                out.append({
                    "entry": h,
                    "source": "base",
                    "vec": to_bgr_64(base_im, crop_margin=0.08),
                    "mask": get_alpha_mask_64(base_im, crop_margin=0.08),
                })
            # Framed icon (center-cropped to exclude frame)
            framed_im = self._load_cdn_icon("hero_framed_icon", f"framed_unit_icon/{h['id']}_a1.webp")
            if framed_im is not None:
                out.append({
                    "entry": h,
                    "source": "framed",
                    "vec": to_bgr_64(framed_im, crop_margin=0.14),
                    "mask": get_alpha_mask_64(framed_im, crop_margin=0.14),
                })
            return out

        with concurrent.futures.ThreadPoolExecutor(max_workers=12) as ex:
            for items in ex.map(fetch_hero, self.heroes):
                self.hero_templates.extend(items)

        # Extra hero templates if present
        hero_by_id = {h["id"]: h for h in self.heroes}
        extra_dir = REPO_ROOT / "tools" / "image-recognition" / "hero-extra-templates"
        if extra_dir.exists():
            for p in extra_dir.glob("*"):
                m = re.match(r"^(\d+)_", p.name)
                if not m:
                    continue
                hid = int(m.group(1))
                if hid not in hero_by_id:
                    continue
                im = cv2.imread(str(p), cv2.IMREAD_UNCHANGED)
                if im is not None:
                    self.hero_templates.append({
                        "entry": hero_by_id[hid],
                        "source": "extra",
                        "vec": to_bgr_64(im, crop_margin=0.08),
                        "mask": get_alpha_mask_64(im, crop_margin=0.08),
                    })

        # 2. Pet templates: keep raw BGR images for shift/scale-invariant normalized cross-correlation
        def fetch_pet(p_entry: dict[str, Any]) -> list[dict[str, Any]]:
            out = []
            for subdir, rel in [
                ("pet_framed_icon", f"framed_unit_icon/{p_entry['id']}.webp"),
                ("pet_base_icon", f"unit_icon_by_id/{p_entry['id']}.webp"),
            ]:
                im = self._load_cdn_icon(subdir, rel)
                if im is not None:
                    out.append({
                        "entry": p_entry,
                        "source": subdir,
                        "bgr": to_bgr_64(im, crop_margin=0.0).astype(np.uint8),
                    })
            return out

        with concurrent.futures.ThreadPoolExecutor(max_workers=12) as ex:
            for items in ex.map(fetch_pet, self.pets):
                self.pet_templates.extend(items)

        pet_by_id = {p["id"]: p for p in self.pets}
        chibi_dir = REPO_ROOT / "tools" / "image-recognition" / "pet-chibi-templates"
        if chibi_dir.exists():
            for p in chibi_dir.glob("*"):
                m = re.match(r"^(\d+)_", p.name)
                if not m:
                    continue
                pid = int(m.group(1))
                if pid not in pet_by_id:
                    continue
                im = cv2.imread(str(p), cv2.IMREAD_UNCHANGED)
                if im is not None:
                    self.pet_templates.append({
                        "entry": pet_by_id[pid],
                        "source": "chibi",
                        "bgr": to_bgr_64(im, crop_margin=0.0).astype(np.uint8),
                    })

        # Pre-stack hero tensors for fast vectorized matching
        self._hero_vecs = np.stack([t["vec"] for t in self.hero_templates], axis=0)
        self._hero_masks = np.stack([t["mask"] for t in self.hero_templates], axis=0)

    def _match(
        self,
        img: np.ndarray,
        templates: list[dict[str, Any]],
        vecs: np.ndarray,
        masks: np.ndarray,
        margins: tuple[float, ...],
        mask_sp_corner: bool = False,
    ) -> dict[str, Any]:
        best_by_id: dict[int, tuple[float, dict[str, Any], str]] = {}
        for margin in margins:
            q_vec = to_bgr_64(img, crop_margin=margin)[None, :, :, :]
            q_mask = get_alpha_mask_64(img, crop_margin=margin)[None, :, :, :]
            if mask_sp_corner:
                # Mask out top-left SP badge region so SP heroes match cleanly
                q_mask[:, :24, :38, :] = 0.0
            eff_mask = masks * q_mask
            denom = np.maximum(eff_mask.sum(axis=(1, 2, 3)), 1.0)
            diff2 = ((vecs - q_vec) ** 2) * eff_mask
            mses = diff2.sum(axis=(1, 2, 3)) / denom
            for idx, mse in enumerate(mses):
                t = templates[idx]
                eid = t["entry"]["id"]
                mse_f = float(mse)
                prev = best_by_id.get(eid)
                if prev is None or mse_f < prev[0]:
                    best_by_id[eid] = (mse_f, t["entry"], t["source"])

        ranked = sorted(best_by_id.values(), key=lambda x: x[0])
        top1_mse, top1_entry, top1_src = ranked[0]
        top2_mse, top2_entry, _ = ranked[1]
        margin_ratio = (top2_mse - top1_mse) / max(top1_mse, 1.0)
        def fmt_name(entry: dict[str, Any]) -> str:
            dn = entry["name"]
            if entry.get("is_awakened") and "(Awakened)" not in dn:
                dn = f"{dn} (Awakened)"
            return dn
        display_name = fmt_name(top1_entry)
        return {
            "id": top1_entry["id"],
            "slug": top1_entry["slug"],
            "name": display_name,
            "is_awakened": bool(top1_entry.get("is_awakened")),
            "mse": round(top1_mse, 1),
            "second_best": top2_entry["slug"],
            "second_mse": round(top2_mse, 1),
            "top3": [fmt_name(e) for _, e, _ in ranked[:3]],
            "margin_ratio": round(margin_ratio, 2),
            "source": top1_src,
            "low_confidence": top1_mse > 2200.0 or (top1_mse > 900.0 and margin_ratio < 0.25),
        }

    def match_hero(self, img: np.ndarray) -> dict[str, Any]:
        # First match unmasked; if MSE is elevated (e.g. SP badge overlay), re-match masking top-left SP corner
        res = self._match(img, self.hero_templates, self._hero_vecs, self._hero_masks, (0.04, 0.08, 0.14))
        has_sp = False
        if res["is_awakened"] and res["mse"] > 1400.0:
            masked = self._match(
                img,
                self.hero_templates,
                self._hero_vecs,
                self._hero_masks,
                (0.04, 0.08, 0.14),
                mask_sp_corner=True,
            )
            if masked["id"] == res["id"] and masked["mse"] < res["mse"] * 0.55:
                has_sp = True
                res = masked
        res["has_sp_badge"] = has_sp
        return res

    def match_pet(self, img: np.ndarray) -> dict[str, Any]:
        # Strip Floofpire's purple border (16% margin) and match with shift/scale-invariant TM_CCOEFF_NORMED
        inner = to_bgr_64(img, crop_margin=0.16).astype(np.uint8)
        best_by_id: dict[int, tuple[float, dict[str, Any], str]] = {}
        for scale_sz in (44, 50, 56):
            q = cv2.resize(inner, (scale_sz, scale_sz), interpolation=cv2.INTER_AREA)
            for t in self.pet_templates:
                res = cv2.matchTemplate(t["bgr"], q, cv2.TM_CCOEFF_NORMED)
                score = float(res.max())
                eid = t["entry"]["id"]
                prev = best_by_id.get(eid)
                if prev is None or score > prev[0]:
                    best_by_id[eid] = (score, t["entry"], t["source"])

        ranked = sorted(best_by_id.values(), key=lambda x: x[0], reverse=True)
        top1_score, top1_entry, top1_src = ranked[0]
        top2_score, top2_entry, _ = ranked[1]
        margin = top1_score - top2_score
        # Convert correlation (1.0=exact) to pseudo-MSE for consistent schema
        pseudo_mse = round(max(0.0, (1.0 - top1_score) * 5000.0), 1)
        return {
            "id": top1_entry["id"],
            "slug": top1_entry["slug"],
            "name": top1_entry["name"],
            "mse": pseudo_mse,
            "ncc_score": round(top1_score, 3),
            "second_best": top2_entry["slug"],
            "second_mse": round(max(0.0, (1.0 - top2_score) * 5000.0), 1),
            "margin_ratio": round(margin, 3),
            "source": top1_src,
            "low_confidence": top1_score < 0.65 or margin < 0.08,
        }


# ---------------------------------------------------------------------------
# End-to-end import runner
# ---------------------------------------------------------------------------

def import_sheet(mode: str, sheet_id: str, gid: str, matcher: PortraitMatcher) -> dict[str, Any]:
    parsed = parse_comps_all(sheet_id, gid, mode)
    entries = parsed["entries"]

    # Collect all unique portrait URLs
    hero_urls = sorted({u for e in entries for u in e["hero_urls"] if u})
    pet_urls = sorted({u for e in entries for u in e["pet_urls"] if u})

    print(
        f"[{mode.upper()}] Parsed {len(entries)} round comps "
        f"({len(hero_urls)} unique hero cells, {len(pet_urls)} unique pet cells)...",
        file=sys.stderr,
    )

    # Download unique portraits concurrently
    url_to_img: dict[str, tuple[str, np.ndarray | None]] = {}
    all_urls = list(set(hero_urls + pet_urls))
    with concurrent.futures.ThreadPoolExecutor(max_workers=12) as ex:
        for u, res in zip(all_urls, ex.map(lambda url: download_cached_image(url, PORTRAIT_CACHE), all_urls)):
            url_to_img[u] = res

    # Deduplicate matching by image content hash
    hero_hash_cache: dict[str, dict[str, Any]] = {}
    pet_hash_cache: dict[str, dict[str, Any]] = {}
    hero_url_match: dict[str, dict[str, Any]] = {}
    pet_url_match: dict[str, dict[str, Any]] = {}

    for u in hero_urls:
        hsh, im = url_to_img[u]
        if im is None:
            hero_url_match[u] = {"slug": None, "error": "download_failed", "low_confidence": True}
            continue
        if hsh not in hero_hash_cache:
            hero_hash_cache[hsh] = matcher.match_hero(im)
        hero_url_match[u] = hero_hash_cache[hsh]

    for u in pet_urls:
        hsh, im = url_to_img[u]
        if im is None:
            pet_url_match[u] = {"slug": None, "error": "download_failed", "low_confidence": True}
            continue
        if hsh not in pet_hash_cache:
            pet_hash_cache[hsh] = matcher.match_pet(im)
        pet_url_match[u] = pet_hash_cache[hsh]

    # Assemble structured comps
    by_round: dict[int, list[dict[str, Any]]] = {r: [] for r in range(1, 7)}
    low_conf_heroes: list[dict[str, Any]] = []
    low_conf_pets: list[dict[str, Any]] = []

    for e in entries:
        heroes_matched = []
        for slot_i, u in enumerate(e["hero_urls"], start=1):
            if u is None:
                heroes_matched.append(None)
                continue
            m = hero_url_match[u]
            heroes_matched.append(m)
            if m.get("low_confidence"):
                low_conf_heroes.append({"round": e["round"], "slot": slot_i, "url": u, **m})

        pets_matched = []
        for u in e["pet_urls"]:
            m = pet_url_match[u]
            pets_matched.append(m)
            if m.get("low_confidence"):
                low_conf_pets.append({"round": e["round"], "url": u, **m})

        sp_hero = next((m["slug"] for m in heroes_matched if m and m.get("has_sp_badge")), None)
        sp_hero_name = next((m["name"] for m in heroes_matched if m and m.get("has_sp_badge")), None)
        comp = {
            "round": e["round"],
            "usage_count": e["usage_count"],
            "sp_hero": sp_hero,
            "sp_hero_name": sp_hero_name,
            "hero_urls": e["hero_urls"],
            "pet_urls": e["pet_urls"],
            "heroes": [
                {
                    "id": m["id"],
                    "slug": m["slug"],
                    "name": m["name"],
                    "mse": m["mse"],
                    "top3": m.get("top3", []),
                    "has_sp_badge": bool(m.get("has_sp_badge")),
                    "low_confidence": m["low_confidence"],
                }
                if m and m.get("slug")
                else None
                for m in heroes_matched
            ],
            "pets": [
                {
                    "id": m["id"],
                    "slug": m["slug"],
                    "name": m["name"],
                    "mse": m["mse"],
                    "ncc_score": m.get("ncc_score"),
                    "low_confidence": m["low_confidence"],
                }
                for m in pets_matched
                if m.get("slug")
            ],
        }
        if mode == "cr":
            comp["highest_damage"] = e["highest_damage"]
            comp["highest_damage_text"] = e["highest_damage_text"]
            comp["avg_damage"] = e["avg_damage"]
            comp["avg_damage_text"] = e["avg_damage_text"]
        else:
            comp["fastest_time"] = e["fastest_time"]
            comp["fastest_time_text"] = e["fastest_time_text"]
            comp["avg_time"] = e["avg_time"]
            comp["avg_time_text"] = e["avg_time_text"]

        by_round[e["round"]].append(comp)

    return {
        "source": DEFAULT_SHEETS[mode]["name"],
        "mode_slug": DEFAULT_SHEETS[mode]["mode_slug"],
        "sheet_id": sheet_id,
        "gid": gid,
        "latest_update": parsed["latest_update"],
        "boss_name": parsed["boss_name"],
        "weekly_buff": parsed["weekly_buff"],
        "stats": {
            "total_round_comps": len(entries),
            "unique_hero_images": len(hero_hash_cache),
            "unique_pet_images": len(pet_hash_cache),
            "low_confidence_hero_slots": len(low_conf_heroes),
            "low_confidence_pet_slots": len(low_conf_pets),
        },
        "low_confidence_heroes": low_conf_heroes,
        "low_confidence_pets": low_conf_pets,
        "rounds": {str(r): comps for r, comps in by_round.items()},
    }


def print_summary(result: dict[str, Any]) -> None:
    mode = result["mode_slug"]
    title = result["boss_name"] or f"Buff {result['weekly_buff']}"
    print(f"\n================ {result['source']} ({mode} | {title} | {result['latest_update']}) ================")
    st = result["stats"]
    print(
        f"Comps: {st['total_round_comps']} | Unique hero imgs: {st['unique_hero_images']} | "
        f"Unique pet imgs: {st['unique_pet_images']} | "
        f"Low-conf heroes: {st['low_confidence_hero_slots']} | Low-conf pets: {st['low_confidence_pet_slots']}"
    )
    for r in range(1, 7):
        comps = result["rounds"][str(r)]
        print(f"\n  Round {r} ({len(comps)} comps):")
        for idx, c in enumerate(comps[:3], start=1):
            heroes_str = ", ".join(
                (
                    f"{h['name']}"
                    + (" [SP]" if h.get("has_sp_badge") else "")
                    + ("?" if h["low_confidence"] else "")
                )
                if h
                else "—"
                for h in c["heroes"]
            )
            pets_str = "/".join(
                f"{p['name']}" + ("?" if p["low_confidence"] else "")
                for p in c["pets"][:2]
            )
            cnt = f"n={c['usage_count']}" if c["usage_count"] is not None else "n=?"
            if mode == "cursed-realm":
                metric = f"max={c['highest_damage_text']} avg={c['avg_damage_text']}"
            else:
                metric = f"best={c['fastest_time_text']}s avg={c['avg_time_text']}s"
            print(f"    #{idx} [{cnt} | {metric}] {heroes_str}  | Pet: {pets_str}")


def _render_comp_strip(hero_urls: list[str | None], pet_urls: list[str], out_path: Path) -> None:
    """Stitch the 5 hero portraits + pet portrait(s) from Floofpire into a clean review crop."""
    tile_sz = 96
    gap = 6
    pet_gap = 18
    pad = 10

    def load_rgb(url: str | None) -> np.ndarray:
        if not url:
            return np.full((tile_sz, tile_sz, 3), 26, dtype=np.uint8)
        key = hashlib.sha256(url.encode("utf-8")).hexdigest()[:24]
        p = PORTRAIT_CACHE / f"{key}.img"
        im = cv2.imread(str(p), cv2.IMREAD_UNCHANGED) if p.exists() else None
        if im is None:
            return np.full((tile_sz, tile_sz, 3), 26, dtype=np.uint8)
        if im.ndim == 2:
            im = cv2.cvtColor(im, cv2.COLOR_GRAY2BGR)
        elif im.shape[2] == 4:
            a = im[:, :, 3:4].astype(np.float32) / 255.0
            im = (im[:, :, :3].astype(np.float32) * a + 24.0 * (1.0 - a)).astype(np.uint8)
        return cv2.resize(im, (tile_sz, tile_sz), interpolation=cv2.INTER_AREA)

    n_heroes = 5
    n_pets = max(1, min(len(pet_urls), 4))
    width = pad * 2 + n_heroes * tile_sz + (n_heroes - 1) * gap + pet_gap + n_pets * tile_sz + (n_pets - 1) * gap
    height = pad * 2 + tile_sz
    canvas = np.full((height, width, 3), 18, dtype=np.uint8)

    x = pad
    for u in hero_urls[:5]:
        canvas[pad : pad + tile_sz, x : x + tile_sz] = load_rgb(u)
        x += tile_sz + gap

    # Vertical divider before pets
    div_x = x - gap + pet_gap // 2
    canvas[pad + 6 : pad + tile_sz - 6, div_x : div_x + 2] = (75, 85, 105)
    x = x - gap + pet_gap

    for u in pet_urls[:4]:
        canvas[pad : pad + tile_sz, x : x + tile_sz] = load_rgb(u)
        x += tile_sz + gap

    out_path.parent.mkdir(parents=True, exist_ok=True)
    cv2.imwrite(str(out_path), canvas, [int(cv2.IMWRITE_JPEG_QUALITY), 92])


def build_review_bundle(results: list[dict[str, Any]], review_dir: Path) -> int:
    """Write tools/lineup-review/data.json and crops/ for interactive review."""
    crops_dir = review_dir / "crops"
    crops_dir.mkdir(parents=True, exist_ok=True)
    cards: list[dict[str, Any]] = []

    for res in results:
        mode_slug = res["mode_slug"]
        short_mode = "cr" if mode_slug == "cursed-realm" else "nc"
        target = res["boss_name"] or f"Soulchain Knight (Buff {res['weekly_buff']})"
        sheet_url = f"https://docs.google.com/spreadsheets/d/{res['sheet_id']}/edit#gid={res['gid']}"
        date_str = (res["latest_update"] or "").split(" ")[0]

        for r in range(1, 7):
            comps = res["rounds"][str(r)]
            for rank_idx, comp in enumerate(comps, start=1):
                cid = f"floof_{short_mode}_r{r}_{rank_idx}"
                crop_rel = f"crops/{cid}.jpg"
                _render_comp_strip(comp["hero_urls"], comp["pet_urls"], review_dir / crop_rel)

                sus_heroes = [h["name"] for h in comp["heroes"] if h and h.get("low_confidence")]
                pets = comp["pets"]
                top_pet = pets[0] if pets else None
                if top_pet and top_pet.get("low_confidence"):
                    sus_heroes.append(f"Pet:{top_pet['name']}")

                if mode_slug == "cursed-realm":
                    metric_str = f"max {comp['highest_damage_text']} · avg {comp['avg_damage_text']} · n={comp['usage_count']}"
                else:
                    metric_str = f"best {comp['fastest_time_text']}s · avg {comp['avg_time_text']}s · n={comp['usage_count']}"

                card = {
                    "id": cid,
                    "crop": crop_rel,
                    "author": "Floofpire",
                    "date": date_str,
                    "title": f"{res['source']} — {target} (Round {r} #{rank_idx})",
                    "post_url": sheet_url,
                    "mode": mode_slug,
                    "target": target,
                    "set_label": f"Round {r} #{rank_idx}" + (" (Top)" if rank_idx == 1 else " (Alt)"),
                    "team_num": r,
                    "sus_heroes": sus_heroes,
                    "reprocessed": True,
                    "sp_hero": comp.get("sp_hero_name"),
                    "damage": metric_str,
                    "heroes": [
                        {
                            "slot": idx + 1,
                            "name": h["name"],
                            "sp": bool(h.get("has_sp_badge")),
                            "sus": bool(h.get("low_confidence")),
                            "mse": h["mse"],
                            "top3": h.get("top3", []),
                        }
                        for idx, h in enumerate(comp["heroes"])
                        if h
                    ],
                    "pet": {
                        "name": top_pet["name"] + (" (check)" if top_pet.get("low_confidence") else ""),
                        "confidence": top_pet.get("ncc_score", 0),
                        "options": [p["name"] for p in pets],
                    }
                    if top_pet
                    else None,
                }
                cards.append(card)

    (review_dir / "data.json").write_text(json.dumps(cards, indent=2), encoding="utf-8")
    return len(cards)


def main() -> None:
    ap = argparse.ArgumentParser(description="Import Floofpire Cursed Friends / Nightmare Friends Google Sheets")
    ap.add_argument("--mode", choices=["cr", "nc"], help="Which sheet to import")
    ap.add_argument("--all", action="store_true", help="Import both CR and NC live sheets")
    ap.add_argument("--sheet-id", help="Override Google Sheet ID")
    ap.add_argument("--gid", help="Override Comps All tab GID")
    ap.add_argument("--out", help="Optional JSON output path")
    ap.add_argument("--build-review", action="store_true", help="Generate tools/lineup-review/data.json and crops/")
    args = ap.parse_args()

    if not args.all and not args.mode:
        ap.error("Specify --mode cr|nc or --all")

    print("Loading hero & pet catalog from Supabase...", file=sys.stderr)
    heroes, pets = load_catalog_from_supabase()
    print(f"Loaded {len(heroes)} heroes and {len(pets)} pets. Building portrait matcher...", file=sys.stderr)
    matcher = PortraitMatcher(heroes, pets)
    print(
        f"Loaded {len(matcher.hero_templates)} hero templates and {len(matcher.pet_templates)} pet templates.",
        file=sys.stderr,
    )

    modes = ["cr", "nc"] if args.all else [args.mode]
    results = []
    for m in modes:
        sid = args.sheet_id or DEFAULT_SHEETS[m]["sheet_id"]
        gid = args.gid or DEFAULT_SHEETS[m]["comps_gid"]
        res = import_sheet(m, sid, gid, matcher)
        results.append(res)
        print_summary(res)

    if args.out:
        out_path = Path(args.out)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        payload = results if len(results) > 1 else results[0]
        out_path.write_text(json.dumps(payload, indent=2), encoding="utf-8")
        print(f"\nWrote JSON output to {out_path}", file=sys.stderr)

    if args.build_review:
        review_dir = REPO_ROOT / "tools" / "lineup-review"
        count = build_review_bundle(results, review_dir)
        print(f"Built review bundle with {count} cards in {review_dir}", file=sys.stderr)


if __name__ == "__main__":
    main()
