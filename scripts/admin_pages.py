"""Export only tracked runtime assets to an empty Pages artifact directory."""
import argparse
from xml.etree import ElementTree as ET
import json
from pathlib import Path
import re
import shutil
import subprocess

from library_visibility import filter_overviews, is_hidden

ROOT = Path(__file__).resolve().parents[1]
ROOT_FILES = {"index.html","favicon.ico","favicon-192.png","favicon-32.png","apple-touch-icon.png","content.json"}
RUNTIME = {
    "components": {".js",".css"}, "js": {".js"}, "css": {".css"}, "images": {".svg",".png",".jpg",".webp"},
    "flashcards": {".html",".js"}, "dictionary": {".html"}, "assistant": {".html"}, "support": {".html"},
    "library": {".html"}, "data": {".json",".csv"}
}


def library_sitemap(dest):
    root = ET.Element("urlset", xmlns="http://www.sitemaps.org/schemas/sitemap/0.9")
    base = "https://overh3avennn-design.github.io/chinese-learning-platform/"
    for path in sorted((dest / "library").rglob("*.html")):
        text = path.read_text(encoding="utf-8")
        if 'http-equiv="refresh"' in text or is_hidden(text) or '<p class="lead">Скоро</p>' in text:
            continue
        ET.SubElement(ET.SubElement(root, "url"), "loc").text = base + path.relative_to(dest).as_posix()
    ET.indent(root)
    ET.ElementTree(root).write(dest / "sitemap.xml", encoding="utf-8", xml_declaration=True)


def export(dest, sha, include_admin=False):
    if not re.fullmatch(r"[a-f0-9]{40}",sha):
        raise ValueError("Недопустимый SHA")
    dest.mkdir(parents=True, exist_ok=True)
    if any(dest.iterdir()):
        raise ValueError("Каталог артефакта должен быть пустым")
    files = subprocess.check_output(["git","ls-files","-z"],cwd=ROOT).decode().split("\0")
    for name in filter(None,files):
        rel = Path(name)
        allowed = name in ROOT_FILES or rel.suffix in RUNTIME.get(rel.parts[0],set())
        if rel.parts[0] == "library" and rel.suffix in {".jpg",".png"}:
            allowed = name == "library/textbooks/colors.png"
        if include_admin and rel.parts[0] == "admin":
            allowed = rel.suffix in {".js",".css",".html"}
        if not allowed:
            continue
        src = ROOT / rel
        if src.resolve() != src or not src.is_file():
            raise ValueError("Недопустимый путь артефакта")
        target = dest / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        if name == "content.json":
            layout = json.loads(src.read_text(encoding="utf-8"))
            layout.pop("practice", None)
            target.write_text(json.dumps(layout, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        else:
            shutil.copyfile(src,target)
    filter_overviews(dest)
    library_sitemap(dest)
    (dest/"release.json").write_text(json.dumps({"sha":sha})+"\n")
    (dest/".nojekyll").touch()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("destination",type=Path)
    parser.add_argument("sha")
    parser.add_argument("--include-admin",action="store_true")
    args = parser.parse_args()
    export(args.destination,args.sha,args.include_admin)
