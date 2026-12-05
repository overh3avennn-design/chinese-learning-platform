#!/usr/bin/env python3
"""Обновление адресов файлов в ручных страницах библиотеки.

Текущие адреса берутся из data/links.json. При переносе можно передать
--migration-report с прежними адресами из журнала Object Storage.
"""

import argparse
import html
import json
import os
import re
import sys
from urllib.parse import unquote

from generate_pages import (BASE, DISK_NOTE, HERO_END, MANUAL_PAGES, MIXED_NOTE, PRIVATE_LINK, PRIVATE_NOTE,
                            STORAGE_NOTE, attr, disk_links, material_access_note, private_materials,
                            read, remote_download_href, write_if_changed)


def rewrite(rel_path, text, previous):
    """Обновить ссылки, сохранив разметку строк и порядок кнопок."""
    base_dir = os.path.dirname(rel_path)
    links = disk_links()
    replaced = 0

    def fix(match):
        nonlocal replaced
        tag, body = match.groups()
        href = re.search(r'\shref="([^"]*)"', tag)
        if not href:
            return match[0]
        address = html.unescape(href[1])
        target = previous.get(address)
        if not target and not re.match(r"^[a-z]+:", address):
            target = os.path.normpath(os.path.join(base_dir, unquote(re.split(r"[?#]", address)[0])))
        if target in private_materials():
            replaced += 1
            tag = re.sub(r'\s(?:href|target|rel)="[^"]*"|\sdownload(?=[\s>])', "", tag)
            if 'class="row__title"' in tag:
                return f'<span class="row__title">{body}</span>'
            return f"{tag[:-1]}{PRIVATE_LINK}>{body}</a>"
        url = links.get(target)
        if not url:
            return match[0]
        if body.strip() == "скачать" or re.search(r"\sdownload(?=[\s>])", tag):
            url = remote_download_href(url)
        original_tag = tag
        tag = tag.replace(href[0], f' href="{attr(url)}"', 1)
        tag = re.sub(r"\sdownload(?=[\s>])", "", tag)
        if "target=" not in tag:
            tag = tag[:-1] + ' target="_blank" rel="noopener">'
        replaced += tag != original_tag
        return f"{tag}{body}</a>"

    text = re.sub(r"(<a\b[^>]*>)(.*?)</a>", fix, text, flags=re.DOTALL)
    note = material_access_note(text)
    if note and HERO_END in text:
        def indented(markup):
            return markup.replace("\n", "\n    ")

        for old in (DISK_NOTE, STORAGE_NOTE, MIXED_NOTE, PRIVATE_NOTE):
            if indented(old) in text:
                text = text.replace(indented(old), indented(note), 1)
                break
        else:
            text = text.replace(HERO_END, HERO_END + indented(note), 1)
    return text, replaced


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--migration-report", type=argparse.FileType("r", encoding="utf-8"))
    args = parser.parse_args()
    previous = {}
    if args.migration_report:
        report = json.load(args.migration_report)
        previous = {entry["old_url"]: entry["local"] for entry in report["results"]
                    if entry.get("old_url") and not entry.get("title")
                    and entry["status"] in ("uploaded", "metadata_updated", "already_verified")}
    total = 0
    for rel_path in MANUAL_PAGES:
        if not os.path.exists(os.path.join(BASE, rel_path)):
            continue
        text, replaced = rewrite(rel_path, read(rel_path), previous)
        if write_if_changed(rel_path, text):
            print(f"  обновлено: {rel_path} · изменено адресов: {replaced}")
        total += replaced
    print(f"Готово: изменено адресов {total}.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
