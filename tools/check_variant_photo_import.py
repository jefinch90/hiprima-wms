#!/usr/bin/env python3
"""Read-only quality gate for staged Shopee variant image imports."""
import argparse
import collections
import hashlib
import json
import pathlib
import re
import sys
import uuid

URL = re.compile(r"https://cf\.shopee\.co\.id/file/[a-zA-Z0-9_-]+(?:\.(?:jpg|jpeg|png|webp))?")
HEX = re.compile(r"[0-9a-f]{64}")

def norm(value):
    if not isinstance(value, str) or not re.fullmatch(r"[a-zA-Z0-9 _-]+", value.strip()):
        return ""
    return re.sub(r"[ _-]", "", value.strip().lower())

def review(rows, image_dir):
    if not isinstance(rows, list) or not all(isinstance(x, dict) for x in rows):
        raise ValueError("staged manifest harus array objek")
    issues = [set() for _ in rows]
    selected = collections.defaultdict(list)
    same_file = collections.defaultdict(list)
    code_to_products = collections.defaultdict(set)
    for i, row in enumerate(rows):
        why = issues[i]
        key = row.get("key")
        code = str(row.get("product_code") or row.get("code") or "").strip().upper()
        source_key = norm(row.get("source_color"))
        target_colors = row.get("colors")
        if (not code or not isinstance(key, str) or not source_key or key != source_key
                or not isinstance(target_colors, list) or not target_colors
                or any(norm(x) != source_key for x in target_colors)):
            why.add("WARNA_PERLU_REVIEW")
        url, digest, filename = (row.get(x) for x in ("url", "sha256", "file"))
        if not isinstance(url, str) or not URL.fullmatch(url):
            why.add("SUMBER_TIDAK_VALID")
        if row.get("active") is not True or row.get("existing") is not False:
            why.add("NONAKTIF_ATAU_SUDAH_PUNYA_FOTO")
        try:
            product = str(uuid.UUID(row.get("product_id", "")))
        except (ValueError, AttributeError, TypeError):
            product = ""
            why.add("PRODUK_PERLU_REVIEW")
        if code and product:
            code_to_products[code].add(product)
        if product and isinstance(key, str) and key:
            selected[(product, key)].append(i)
        if code and source_key and isinstance(url, str) and URL.fullmatch(url):
            same_file[(code, "url", url)].append((i, source_key))
        valid = False
        if (isinstance(filename, str) and re.fullmatch(r"[0-9a-f]{32}\.jpg", filename)
                and filename == str(row.get("id"))+".jpg"
                and isinstance(digest, str) and HEX.fullmatch(digest)):
            try:
                p = image_dir / filename
                if not p.is_symlink() and p.is_file() and 100 <= p.stat().st_size <= 4*1024*1024:
                    data = p.read_bytes()
                    valid = (data[:2] == b"\xff\xd8" and data[-2:] == b"\xff\xd9"
                             and len(data) == row.get("size") and hashlib.sha256(data).hexdigest() == digest)
            except OSError:
                pass
        if not valid:
            why.add("FILE_TIDAK_TERVERIFIKASI")
        elif code and source_key:
            same_file[(code, "sha256", digest)].append((i, source_key))
    for hits in selected.values():
        if len(hits) > 1:
            for i in hits:
                issues[i].add("TARGET_GANDA")
    for hits in same_file.values():
        if len({key for _, key in hits}) > 1:
            for i, _ in hits:
                issues[i].add("FOTO_IDENTIK_ANTARWARNA")
    for i, row in enumerate(rows):
        code = str(row.get("product_code") or row.get("code") or "").strip().upper()
        if len(code_to_products[code]) > 1:
            issues[i].add("PRODUK_PERLU_REVIEW")
    return ([row for row, why in zip(rows, issues) if not why],
            [{"product": row.get("product_code") or row.get("code"), "source_color": row.get("source_color"),
              "target_key": row.get("key"), "reasons": sorted(why)}
             for row, why in zip(rows, issues) if why])

def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("manifest", type=pathlib.Path)
    p.add_argument("images", type=pathlib.Path)
    p.add_argument("report", type=pathlib.Path, help="New JSON report; never overwritten")
    args = p.parse_args()
    ok, held = review(json.loads(args.manifest.read_bytes()), args.images)
    with args.report.open("x", encoding="utf8") as f:
        json.dump({"approved": ok, "review": held}, f, ensure_ascii=False, indent=2)
        f.write("\n")
    print(f"{'HOLD' if held else 'PASS'} | lolos={len(ok)} | review={len(held)} | tanpa upload")
    return 2 if held else 0

if __name__ == "__main__":
    sys.exit(main())
