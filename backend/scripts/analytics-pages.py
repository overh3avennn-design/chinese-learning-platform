"""Extract paths and display names from the public site that is being built."""
import html
import json
from pathlib import Path
import re
import sys

root = Path(__file__).resolve().parents[2]
files = [root / "index.html"]
for directory in ("library", "assistant", "dictionary", "flashcards", "support"):
    files.extend(f for f in (root / directory).rglob("*.html") if not f.is_symlink()
                 and not any(part.startswith(".") for part in f.relative_to(root).parts))

pages = {}
for path in sorted(files):
    name = "/" + path.relative_to(root).as_posix().removesuffix("index.html")
    match = re.search(r"<title>\s*([^<]+)</title>", path.read_text(encoding="utf-8"), re.I)
    if match:
        title = html.unescape(match[1].strip())
        pages[name] = re.sub(r"\s*[—·|]\s*chineasy\.?$", "", title, flags=re.I)
json.dump(pages, sys.stdout, ensure_ascii=False)
