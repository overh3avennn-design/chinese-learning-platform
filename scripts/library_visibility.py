"""Visibility of static library routes during generation and Pages export."""
from html import escape
import re
from urllib.parse import urljoin, urlsplit


def is_hidden(markup):
    return 'name="robots" content="noindex"' in markup


def redirect(target):
    return f"""<!doctype html>
<html lang="ru">
<head>
  <meta charset="utf-8">
  <meta name="robots" content="noindex">
  <meta http-equiv="refresh" content="0; url={escape(target)}">
  <title>Переход к разделу библиотеки</title>
</head>
<body><a href="{escape(target)}">Перейти к разделу библиотеки</a></body>
</html>
"""


def filter_overviews(dest):
    """Filter hand-authored navigation in the exported copy, keeping its source for republication."""
    library = dest / "library"
    hidden = {path.relative_to(dest).as_posix() for path in library.rglob("*.html")
              if is_hidden(path.read_text(encoding="utf-8"))}
    for group in ("practice", "additional"):
        index = library / group / "index.html"
        if all(path == index or path.relative_to(dest).as_posix() in hidden
               for path in index.parent.glob("*.html")):
            index.write_text(redirect("../index.html"), encoding="utf-8")
            hidden.add(index.relative_to(dest).as_posix())

    for name in ("index.html", "library/index.html", "library/culture/index.html"):
        path = dest / name
        original = path.read_text(encoding="utf-8")

        def link(match):
            target = urljoin(name, urlsplit(match[1]).path)
            if target not in hidden:
                return match[0]
            return match[2] if name == "library/culture/index.html" else ""

        text = re.sub(r'<a [^>]*href="([^"]+)"[^>]*>(.*?)</a>', link, original, flags=re.S)
        if text == original:
            continue
        if name == "library/index.html":
            def renumber(block):
                numbers = iter(range(1, 100))
                return re.sub(r'(<span class="(?:row|tile)__num">)\d+(</span>)',
                              lambda m: f"{m[1]}{next(numbers):02d}{m[2]}", block[0])

            text = re.sub(r'<div class="(?:panel__side lib-feature__rows|hairline-grid lib-tiles)">.*?</div>',
                          renumber, text, flags=re.S)
            if not re.search(r'class="levels__row"', text):
                text = re.sub(r'<section class="section lib-levels".*?</section>', "", text, flags=re.S)
        if name == "index.html" and 'class="hm-level"' not in text:
            text = re.sub(r'<div class="hm-levels">.*?</div>\s*</div>', "", text, flags=re.S)
            text = re.sub(r'<nav class="hm-chips phone-only"[^>]*>\s*</nav>', "", text)
        path.write_text(text, encoding="utf-8")
