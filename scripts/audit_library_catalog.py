"""Reconcile the initial migration with a Git revision, without network or writes."""
import argparse
from collections import Counter
import json
from html.parser import HTMLParser
from pathlib import Path
import subprocess
from urllib.parse import unquote, urlsplit

import library_catalog as catalog


class References(HTMLParser):
    def __init__(self):
        super().__init__()
        self.links = set()
        self.anchors = set()

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        link = attrs.get("href") if tag == "a" else attrs.get("src") if tag == "img" else None
        if link:
            self.links.add(link)
        if attrs.get("id"):
            self.anchors.add(attrs["id"])


def references(page, text):
    parser = References()
    parser.feed(text)
    urls = set()
    for href in parser.links:
        url = urlsplit(href)
        if url.scheme or url.netloc:
            urls.add(href)
        else:
            urls.add(((page.parent / unquote(url.path)).resolve(), url.query, url.fragment))
    return urls, parser.anchors


def audit(revision):
    def git(*args):
        return subprocess.check_output(["git", *args], cwd=catalog.ROOT).decode()

    def previous(path):
        return json.loads(git("show", revision + ":" + path))

    records = catalog.load()
    projections = catalog.projections(records)
    for path in ("data/links.json", "data/films.json", "data/private-materials.json"):
        catalog.require(projections[path] == previous(path), "Расхождение " + path)
    for resource in previous("data/resources.json"):
        catalog.require(any(r["id"] == resource["id"] and r.get("url") == resource["url"] for r in records),
                        "Потерян ресурс " + resource["id"])
    paths = git("ls-tree", "-r", "--name-only", revision, "library").splitlines()
    pages = [p for p in paths if p.endswith(".html")]
    for rel in pages:
        page = catalog.ROOT / rel
        links, ids = references(page, git("show", revision + ":" + rel))
        actual, anchors = references(page, page.read_text())
        catalog.require(links <= actual and ids <= anchors, "Потеряны ссылки или якоря " + rel)
    files = [f for r in records for f in r["files"]]
    bundled = {p for p in paths if not p.endswith(".html")}
    legacy = set(previous("data/links.json")) | set(previous("data/private-materials.json")) | bundled
    catalog.require(legacy == {f["path"] for f in files if not f["path"].startswith("films/")},
                    "Расхождение списка файлов")
    print(f"Страниц {len(pages)}, файлов {len(files)}, записей {len(records)}")
    print(dict(Counter(r["status"] for r in records)))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--revision", default="62fadb8ddb4c0fa3ce0b7127360d6541ca70d298")
    audit(parser.parse_args().revision)
