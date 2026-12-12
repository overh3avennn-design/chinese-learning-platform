"""Export only tracked runtime assets to an empty Pages artifact directory."""
import argparse
import json
from pathlib import Path
import re
import shutil
import subprocess

ROOT = Path(__file__).resolve().parents[1]
ROOT_FILES = {"index.html","favicon.ico","favicon-192.png","favicon-32.png","apple-touch-icon.png","content.json"}
RUNTIME = {
    "components": {".js",".css"}, "js": {".js"}, "css": {".css"}, "images": {".svg",".png",".jpg",".webp"},
    "flashcards": {".html",".js"}, "dictionary": {".html"}, "assistant": {".html"}, "support": {".html"},
    "library": {".html"}, "data": {".json",".csv"}
}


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
            allowed = name.startswith("library/practice/speaking-") or name == "library/textbooks/colors.png"
        if include_admin and rel.parts[0] == "admin":
            allowed = rel.suffix in {".js",".css",".html"}
        if not allowed:
            continue
        src = ROOT / rel
        if src.resolve() != src or not src.is_file():
            raise ValueError("Недопустимый путь артефакта")
        target = dest / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(src,target)
    (dest/"release.json").write_text(json.dumps({"sha":sha})+"\n")
    (dest/".nojekyll").touch()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("destination",type=Path)
    parser.add_argument("sha")
    parser.add_argument("--include-admin",action="store_true")
    args = parser.parse_args()
    export(args.destination,args.sha,args.include_admin)
