#!/usr/bin/env python3
"""Build library HTML and compatibility indexes from _catalog/materials.json.
Run with --check to compare every generated output without writing files.
content.json defines site navigation and level/section layout.
"""
import library_catalog as catalog
from library_search import search_index
from library_visibility import is_hidden, redirect
import csv
import difflib
import functools
import glob
import html
import json
import os
import re
import sys
from urllib.parse import quote, unquote, urlencode, urlsplit

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CONTENT = os.path.join(BASE, "content.json")
RESOURCES = os.path.join(BASE, "data", "resources.json")

# Списки слов собирает scripts/fetch_data.py, PDF — scripts/make_vocab_pdf.py.
VOCAB_NOTE = ("Перевод на русский в списках слов подготовлен автоматически и может содержать "
              "неточности. Иероглифы и пиньинь — из официальных списков HSK.")

# Публичные ссылки и список материалов, у которых нет публичного адреса.
LINKS = os.path.join(BASE, "data", "links.json")
PRIVATE_MATERIALS = os.path.join(BASE, "data", "private-materials.json")
OBJECT_STORAGE_HOST = "storage.yandexcloud.net"
PRIVATE_LINK = ' role="link" aria-disabled="true"'
# Плашка про VPN на страницах, где есть файлы с Диска, — встаёт под первым
# экраном (метка HERO_END). Её же ставит в ручные страницы
# scripts/apply_disk_links.py; сама разметка — DISK_NOTE ниже, рядом с note().
DISK_NOTE_TEXT = ("<b>Если файл не открывается — выключите VPN.</b> Материалы хранятся "
                  "на Яндекс Диске, а Яндекс часто не пускает подключения через VPN.")
STORAGE_NOTE_TEXT = ("<b>Если файл не открывается — выключите VPN.</b> Материалы хранятся "
                     "в Yandex Object Storage. После отключения VPN откройте материал повторно.")
MIXED_NOTE_TEXT = ("<b>Если файл не открывается — выключите VPN.</b> В этой подборке одни файлы открываются "
                   "на Яндекс Диске, а другие — в Yandex Object Storage.")
PRIVATE_NOTE_TEXT = ("<b>Доступ к учебникам и закрытым материалам ограничен.</b> Чтобы открыть или скачать файл, "
                     "нужны права на чтение в приватном хранилище.")
HERO_END = "<!-- /hero -->"

# Иероглифы и пиньинь названий — справа от заголовка страницы и в списках.
LEVEL_ZH = {
    "hsk-1": ("一级", "yī jí"), "hsk-2": ("二级", "èr jí"), "hsk-3": ("三级", "sān jí"),
    "hsk-4": ("四级", "sì jí"), "hsk-5": ("五级", "wǔ jí"), "hsk-6": ("六级", "liù jí"),
    "hsk-7-9": ("七至九级", "qī zhì jiǔ jí"),
}
SECTION_ZH = {
    "phonetics": ("语音", "yǔyīn"), "grammar": ("语法", "yǔfǎ"), "characters": ("汉字", "hànzì"),
    "vocabulary": ("词汇", "cíhuì"), "speaking": ("口语", "kǒuyǔ"), "culture": ("文化", "wénhuà"),
    "materials": ("教材", "jiàocái"),
}
# Первые слова заголовков, которые не пишутся со строчной (lower_first).
KEEP_CAPS = {"Хань"}

# Страницы, собранные вручную. Генератор никогда в них не пишет.
MANUAL_PAGES = [
    "index.html",
    "library/index.html",
    "library/roadmap.html",
    "library/search.html",
    "library/textbooks/index.html",
    "library/textbooks/practical-course.html",
    "library/textbooks/hanyu-jiaocheng.html",
    "library/textbooks/koshkin-elementary-grammar.html",
    "library/textbooks/time-to-learn-chinese.html",
    "library/textbooks/spoken-chinese.html",
    "library/textbooks/materials.html",
    "library/textbooks/exam-tickets.html",
    "library/textbooks/presentations.html",
    "library/materials/index.html",
    "library/journals/index.html",
    "library/grammar/index.html",
    "library/culture/index.html",
    "library/culture/films.html",
    "library/additional/index.html",
    "library/practice/index.html",
    "support/contacts.html",
    "support/privacy.html",
    "support/consent.html",
    "support/cookies.html",
    "support/terms.html",
    "flashcards/index.html",
    "assistant/index.html",
    "dictionary/index.html",
]

HOME_PAGE = "index.html"
# Общая шапка сайта: стили — в <head>, скрипт — первой строкой <body>.
HEADER_CSS = "components/site-header/header.css"
HEADER_JS = "components/site-header/header.js"
# Весь скрипт сайта — один файл js/main.js, одинаковый на всех страницах.
PAGE_SCRIPTS = ["js/main.js"]
# Шрифты темы: Onest — интерфейс, Noto Sans SC — иероглифы.
FONTS_URL = ("https://fonts.googleapis.com/css2?family=Onest:wght@400;500;600;700"
             "&family=Noto+Sans+SC:wght@300;400&display=swap")
# Подвал: страница «Контакты» и Telegram.
CONTACTS_PAGE = "support/contacts.html"
TELEGRAM_URL = "https://t.me/chineasy_12"
TELEGRAM_NAME = "@chineasy_12"
# Боковые поля страниц библиотеки (видны на широком окне): слева столбик
# бледных иероглифов раздела и подпись, справа — вторая подпись.
RAIL = {
    "hanzi": "材料库",
    "left": "все материалы — по уровням и разделам",
    "right": "учебники · материалы · культура",
}

# Оформление страниц additional/ и practice/: крошка, кнопка «назад»,
# подзаголовок.
COLLECTIONS = {
    "additional": {
        "crumb": "Дополнительные",
        "back": "Дополнительные материалы",
        "subtitle": "Дополнительные материалы · Все уровни",
    },
    "practice": {
        "crumb": "Практика",
        "back": "Практика и контекст",
        "subtitle": "Практика и контекст",
    },
}

ITEM_KEYS = {"label", "file", "url", "type", "link_text", "desc", "preview", "book", "anchor", "hskKey", "tracks"}
SECTION_KEYS = {"items", "data", "pdf"}
STANDARD_KEYS = {"id", "dir", "title", "label", "desc"}
LEVEL_STANDARD_KEYS = {"subtitle", "next", "sections"}


def depth_prefix(rel_depth):
    return "../" * rel_depth


@functools.lru_cache(maxsize=1)
def records():
    return catalog.load()


@functools.lru_cache(maxsize=1)
def disk_links():
    return catalog.projections(records())["data/links.json"]


@functools.lru_cache(maxsize=1)
def private_materials():
    return {f["path"]: r["id"] + "/" + f["id"] for r in catalog.published(records())
            if r["access"] == "private" for f in r["files"]}


def is_object_storage(url):
    return urlsplit(url).hostname == OBJECT_STORAGE_HOST


def remote_download_href(url):
    """Для PDF запросить заголовок attachment у Object Storage."""
    if is_object_storage(url) and urlsplit(url).path.endswith((".pdf", ".mp3", ".m4a", ".wav", ".ogg", ".aac", ".flac")):
        filename = os.path.basename(urlsplit(url).path)
        return url + "?" + urlencode({"response-content-disposition": f"attachment; filename={filename}"})
    return url


def file_href(path, depth):
    """Публичный адрес файла или относительный путь на сайте."""
    return disk_links().get(path) or depth_prefix(depth) + quote(path)


def on_disk(path):
    return path in disk_links() or path in private_materials()


def level_standards(content, level):
    """[(стандарт, его блок уровня)] в порядке, заданном content["standards"].

    У уровней 1–6 стандарта два, у ступени 7–9 — только HSK 3.0, поэтому
    перебирать нужно то, что у уровня действительно есть.
    """
    return [(std, level["standards"][std["id"]])
            for std in content["standards"] if std["id"] in level["standards"]]


def esc(text):
    return html.escape(text, quote=False)


def attr(value):
    return html.escape(value, quote=True)


# ---------------------------------------------------------------- шаблоны

def head(title, depth):
    p = depth_prefix(depth)
    return f'''<!DOCTYPE html>
<html lang="ru">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">
  <title>{esc(title)} — chineasy</title>
  <meta name="theme-color" content="#D6DBE6">
  <link rel="icon" href="{p}favicon.ico" sizes="48x48">
  <link rel="icon" type="image/png" sizes="32x32" href="{p}favicon-32.png">
  <link rel="icon" type="image/png" sizes="192x192" href="{p}favicon-192.png">
  <link rel="apple-touch-icon" href="{p}apple-touch-icon.png">
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="{FONTS_URL}" rel="stylesheet" media="print" onload="this.media='all'">
  <link rel="stylesheet" href="{p}css/theme.css">
  <link rel="stylesheet" href="{p}css/style.css">
  <link rel="stylesheet" href="{p}{HEADER_CSS}">
</head>
<body>
  <script src="{p}{HEADER_JS}"></script>
'''


def shell(main):
    """Каркас страницы: боковые поля (видны на широком окне) и контент между ними.

    main — содержимое страницы без тега <main>; здесь оно получает отступ и
    встаёт в <main class="page"><div class="container">.
    """
    hanzi = "".join(f"<span>{ch}</span>" for ch in RAIL["hanzi"])
    size = " rail__hanzi--3" if len(RAIL["hanzi"]) > 2 else ""
    body = "\n".join("    " + line if line.strip() else line
                     for line in main.strip("\n").split("\n"))
    return f'''  <div class="layout">
    <aside class="rail rail--left" aria-hidden="true">
      <div class="rail__hanzi{size}" lang="zh-CN">{hanzi}</div>
      <div class="rail__text">{RAIL["left"]}</div>
    </aside>
    <main class="page">
      <div class="container">
{body}
      </div>
    </main>
    <aside class="rail rail--right" aria-hidden="true">
      <div class="rail__text">{RAIL["right"]}</div>
      <span class="rail__dot"></span>
    </aside>
  </div>
'''


def footer(content, depth):
    p = depth_prefix(depth)
    script_tags = "".join(f'''
  <script src="{p}{src}"></script>''' for src in PAGE_SCRIPTS)
    return f'''
  <footer class="site-footer">
    <div class="site-footer__brand">
      <a class="site-footer__logo" href="{p}index.html"><span class="seal seal--sm" lang="zh-CN" aria-hidden="true">中</span>chineasy.</a>
      <small>образовательная платформа · V2</small>
    </div>
    <div>
      <small><a href="{p}{CONTACTS_PAGE}">контакты</a></small>
      <span>Telegram: <a href="{TELEGRAM_URL}" target="_blank" rel="noopener">{TELEGRAM_NAME}</a></span>
    </div>
    <div>
      <small>платформа</small>
      <span>Есть пожелания к платформе — пишите в Telegram.</span>
    </div>
  </footer>{script_tags}
</body>
</html>
'''


def page(content, rel_path, title, main):
    depth = rel_path.count("/")
    return head(title, depth) + shell(with_disk_note(main)) + footer(content, depth)


def with_disk_note(main):
    """Плашка о доступе к материалам после первого экрана."""
    access_note = material_access_note(main)
    return main.replace(HERO_END, HERO_END + access_note, 1) if access_note else main


def material_access_note(text):
    sources = {is_object_storage(url) for url in disk_links().values() if url in text}
    if sources == {True, False}:
        return MIXED_NOTE
    if True in sources:
        return STORAGE_NOTE
    if False in sources:
        return DISK_NOTE
    return PRIVATE_NOTE if "data-library-file=" in text else ""


def has_link(item):
    """Пункт можно открыть или скачать: за ним стоит файл или внешняя ссылка.

    Пункт без "url" и "file" — заготовка на будущее: подпись с меткой типа
    («Таблица слогов пиньинь · PDF»), за которой ничего нет. На страницу
    такие пункты не выводятся, иначе раздел выглядит наполненным, а по
    строчкам нечего нажать.
    """
    return bool(item.get("url") or item.get("file"))


# ------------------------------------------------- значки и мелкие части

def icon(body, size=18, cls=""):
    """Контурный значок темы: stroke 1.6, без заливки."""
    cls_attr = f' class="{cls}"' if cls else ""
    return (f'<svg{cls_attr} width="{size}" height="{size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" '
            f'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">{body}</svg>')


ARROW = icon('<path d="M5 12h14"/><path d="m13 6 6 6-6 6"/>', cls="row__arrow")
ARROW_DOWN = icon('<path d="M12 5v14"/><path d="m6 13 6 6 6-6"/>', cls="row__arrow")
ARROW_OUT = icon('<path d="M7 17 17 7"/><path d="M8 7h9v9"/>', cls="row__arrow")
ICON_WARN = icon('<path d="M12 4 2.5 20h19z"/><path d="M12 10v4.5"/><path d="M12 17.4v.1"/>', size=20, cls="note__icon")


def lower_first(text):
    """Заголовок со строчной буквы — по правилу темы.

    Имена собственные и аббревиатуры остаются как есть: слово из KEEP_CAPS,
    слово целиком из заглавных (HSK) или с цифрой.
    """
    first = text.split(" ", 1)[0]
    if first in KEEP_CAPS or first.isupper() or any(ch.isdigit() for ch in first):
        return text
    return text[:1].lower() + text[1:]


def zh_pinyin(pair):
    """«语法 · yǔfǎ» — иероглифы и пиньинь через точку."""
    return f'<span lang="zh-CN">{pair[0]}</span> · <span lang="zh-Latn">{pair[1]}</span>'


def crumbs(trail):
    """Хлебные крошки: [(подпись, ссылка или None)], последний пункт — текущая страница."""
    parts = []
    for i, (label, href) in enumerate(trail):
        if i == len(trail) - 1:
            parts.append(f'<span aria-current="page">{label}</span>')
        elif href:
            parts.append(f'<a href="{href}">{label}</a>')
        else:
            parts.append(f"<span>{label}</span>")
    sep = '<span aria-hidden="true">/</span>'
    return f'''
    <nav class="crumbs" aria-label="Навигация">
      {sep.join(parts)}
    </nav>'''


def hero(title, lead, zh=None, meta="", side="", long=False):
    """Первый экран страницы: панель с заголовком слева и списком справа.

    zh — (иероглифы, пиньинь) названия страницы, meta — строка над абзацем,
    side — готовая разметка правой ячейки. После панели стоит метка
    <!-- /hero -->: под неё встаёт плашка про VPN (with_disk_note и
    scripts/apply_disk_links.py).
    """
    long_title = " page-title--long" if long or len(title) > 16 else ""
    pinyin = f'''
          <p class="title-pinyin"><b lang="zh-Latn">{zh[1]}</b><span lang="zh-CN">{zh[0]}</span></p>''' if zh else ""
    meta_line = f'''
        <p class="hero-meta">{meta}</p>''' if meta else ""
    solo = "" if side else " panel--solo"
    return f'''

    <section class="panel panel--hero{solo}">
      <div class="panel__main">
        <div class="title-row">
          <h1 class="page-title{long_title}">{title}</h1>{pinyin}
        </div>{meta_line}
        <p class="lead">{lead}</p>
        <span class="sun" aria-hidden="true"></span>
      </div>{side}
    </section>
    {HERO_END}'''


def side_list(title, rows):
    """Правая ячейка панели: заголовок и строки [(подпись, справа, ссылка, текущая)]."""
    out = ""
    for i, (label, right, href, current) in enumerate(rows, 1):
        inner = (f'<span class="side-row__num">{i:02d}</span>'
                 f'<span class="side-row__title">{label}</span>'
                 f'<span class="side-row__note">{right}</span>')
        if current:
            out += f'''
        <div class="side-row" aria-current="page">{inner}</div>'''
        elif href:
            out += f'''
        <a class="side-row" href="{href}">{inner}</a>'''
        else:
            out += f'''
        <div class="side-row">{inner}</div>'''
    return f'''
      <div class="panel__side">
        <h2 class="panel__head">{title}</h2>{out}
      </div>'''


def note(text, cls=""):
    """Плашка-примечание: значок и текст (HTML)."""
    extra = f" {cls}" if cls else ""
    return f'''
    <p class="note{extra}" role="note">
      {ICON_WARN}
      <span>{text}</span>
    </p>'''


DISK_NOTE = note(DISK_NOTE_TEXT)
STORAGE_NOTE = note(STORAGE_NOTE_TEXT)
MIXED_NOTE = note(MIXED_NOTE_TEXT)
PRIVATE_NOTE = note(PRIVATE_NOTE_TEXT)


# ------------------------------------------------- строки материалов

def render_item(item, depth, num):
    """Внешняя ссылка или файл без карточки — строка, нажимается целиком."""
    item_type = item.get("type")
    if "url" in item:
        item_type = item_type or "Внешняя ссылка"
        href, target, arrow = attr(item["url"]), ' target="_blank" rel="noopener"', ARROW_OUT
    else:
        href = attr(file_href(item["file"], depth))
        target = ' target="_blank" rel="noopener"' if on_disk(item["file"]) else ""
        arrow = ARROW
    # Без метки строка короче на колонку: номер | текст | стрелка.
    tag = f'''
            <span class="row__tags"><span class="tag">{esc(lower_first(item_type))}</span></span>''' if item_type else ""
    plain = "" if item_type else " row--plain"
    return f'''
          <li><a class="row{plain}" href="{href}"{target}>
            <span class="row__num">{num:02d}</span>
            <span class="row__body"><span class="row__title">{esc(item["label"])}</span></span>{tag}
            {arrow}
          </a></li>'''


def render_items(items, depth, start=1):
    return "".join(render_item(item, depth, start + i) for i, item in enumerate(items))


def render_material(item, depth, num):
    """Строка файла: номер, название и описание, метка, «открыть» и «скачать»."""
    if item.get("tracks"):
        tracks = render_materials(item["tracks"], depth)
        desc = esc(item.get("desc", ""))
        return (f'<li class="row mat" id="{attr(item["anchor"])}"><span class="row__num">{num:02d}</span>'
                f'<details class="row__body" data-playlist><summary>{esc(item["label"])} · {len(item["tracks"])} MP3</summary>'
                f'<span class="row__text">{desc}</span><ul class="rows">{tracks}</ul></details></li>')
    path = item["file"]
    label = esc(item["label"])
    new_tab = ' target="_blank" rel="noopener"'
    if path in private_materials():
        title = f'<span class="row__title">{label}</span>'
        ref = attr(private_materials()[path])
        opening = f' role="button" tabindex="0" data-library-file="{ref}"'
        download = opening + ' data-download=""'
    else:
        url = file_href(path, depth)
        href = attr(url)
        opening = f' href="{href}"{new_tab}'
        title = f'<a class="row__title"{opening}>{label}</a>'
        save = new_tab if on_disk(path) else " download"
        download = f' href="{attr(remote_download_href(url))}"{save}'
    desc = (f'<span class="row__text">{esc(item["desc"])}</span>'
            if item.get("desc") else "")
    ext = os.path.splitext(item["file"])[1].lstrip(".").upper()
    anchor = f' id="{attr(item["anchor"])}"' if item.get("anchor") else ""
    action = "открыть"
    if ext == "MP3" and path not in private_materials():
        opening += " data-play-track"
        action = "слушать"
    badge = item.get("type") or ext
    tag = f'<span class="tag">{esc(badge)}</span>' if badge else ""
    cover = ""
    if item.get("preview"):
        preview = item["preview"]
        src = preview if preview.startswith("https://storage.yandexcloud.net/chineasy-public/catalog/") else depth_prefix(depth) + preview
        if item.get("book"):
            cover = (f'\n            <a class="mat__cover"{opening} aria-label="Открыть {attr(item["label"])}">'
                     f'<img src="{attr(src)}" alt="" width="88" height="124" '
                     'loading="lazy" decoding="async"></a>')
        else:
            title = f'<img src="{attr(src)}" alt="" width="48" loading="lazy"> ' + title
    return f'''
          <li class="row mat{' mat--book' if cover else ''}"{anchor}>
            <span class="row__num">{num:02d}</span>{cover}
            <span class="row__body">{title}{desc}</span>
            <span class="row__tags">{tag}</span>
            <span class="mat__actions">
              <a class="btn btn--sm"{opening}>{action}</a>
              <a class="btn btn--sm btn--outline"{download}>скачать</a>
            </span>
          </li>'''


def render_materials(items, depth, start=1):
    return "".join(render_material(item, depth, start + i) for i, item in enumerate(items))


def split_items(items):
    """(файлы, внешние ссылки): файлы идут строками с кнопками, ссылки — отдельным списком."""
    files = [item for item in items if "file" in item]
    links = [item for item in items if "file" not in item and "url" in item]
    return files, links


def content_blocks(items, depth, note_html=""):
    """Разметка «содержание раздела»: строки файлов и, отдельно, ссылки.

    Свои файлы идут первыми — с кнопками «открыть» и «скачать». Внешние
    ссылки живут отдельным списком ниже, чтобы чужие сайты не мешались
    среди своих материалов.
    """
    files, links = split_items(items)
    if files and links and "hskKey" in items[0] and files + links != items:
        rows = hsk_rows(items, depth)
        return (f'<section class="section"><h2 class="section-label">содержание раздела</h2>'
                f'<ul class="list rows">{rows}</ul>{note_html}</section>')
    blocks = []
    if files:
        blocks.append(f'''

    <section class="section">
      <h2 class="section-label">содержание раздела</h2>
      <ul class="list rows">{render_materials(files, depth)}
      </ul>{note_html}
    </section>''')
    if links:
        blocks.append(f'''

    <section class="section">
      <h2 class="section-label">полезные ссылки по теме</h2>
      <ul class="list rows">{render_items(links, depth)}
      </ul>
    </section>''')
    return "".join(blocks)


# ------------------------------------------------- каталог внешних ресурсов

def load_resources():
    return catalog.resources(records())


def resource_item(res):
    """Запись каталога в виде пункта списка — такого же, как в content.json."""
    label = res["title"]
    if res.get("note"):
        label += f'. {res["note"]}'
    item_type = "Внешняя ссылка"
    if res.get("lang") and res["lang"] != "ru":
        item_type += " · на английском"
    return {"label": label, "url": res["url"], "type": item_type}


def resources_for(resources, level_slug, section_id, standard):
    """Ссылки каталога для раздела: по уровню, разделу и стандарту.

    Запись без "standards" относится к обоим стандартам — так большинству
    ссылок в data/resources.json ничего указывать не нужно, а поле стоит
    только у тех, что привязаны к одному экзамену (например официальные
    списки слов HSK 2.0).
    """
    return [resource_item(res) for res in resources
            if level_slug in res.get("levels", [])
            and section_id in res.get("sections", [])
            and standard in res.get("standards", [standard])]


# ------------------------------------------------- таблица слов уровня

def vocab_items(data, level_name):
    """Ссылки на словарь уровня: PDF для чтения и печати, CSV для Anki.

    В CSV лежат новые слова этого уровня, а не весь словарь до него. Поэтому
    число здесь меньше накопительной цифры из подзаголовка: «300 слов» у
    HSK 2 по стандарту 2.0 — это 150 слов первого уровня плюс 151 новое.

    PDF собирает scripts/make_vocab_pdf.py из того же CSV. Пока его нет,
    ссылки на него тоже нет: лучше один пункт, чем битая кнопка «Скачать».
    Про отсутствующий PDF предупреждает missing_files().
    """
    with open(os.path.join(BASE, data["data"]), encoding="utf-8", newline="") as f:
        rows = list(csv.DictReader(f))
    items = []
    pdf = data.get("pdf")
    if pdf and (os.path.isfile(os.path.join(BASE, pdf)) or on_disk(pdf)):
        items.append({"label": f"Список новых слов уровня {level_name} ({len(rows)})",
                      "file": pdf, "type": "Для печати"})
    items.append({"label": f"Список слов таблицей — для Anki и Excel ({len(rows)})",
                  "file": data["data"], "type": "CSV"})
    return items


def section_entries(content, level_slug, level, std, section, resources=()):
    """Что открывается в разделе стандарта: (пункты, примечание к словарю).

    Считается одинаково для страницы раздела и для обзора уровня, где те же
    материалы выводятся под заголовком раздела, — иначе две страницы легко
    разъезжаются. Словарь стандарта идёт первым: это готовые файлы, а не
    планы на будущее. Пункты-заготовки (см. has_link) отсеиваются.
    """
    data = level["standards"][std["id"]]["sections"].get(section["id"], {})
    items = []
    note = ""
    if data.get("data"):
        items += vocab_items(data, level["title"])
        note = VOCAB_NOTE
    items += list(data.get("items", []))
    items += resources_for(resources, level_slug, section["id"], std["id"])
    visible = []
    for item in items:
        if has_link(item):
            key = item.get("hskKey") or catalog.hsk_key(item["label"], section["id"])
            visible.append(dict(item, hskKey=key))
    return sorted(visible, key=lambda item: item["hskKey"]), note


def hsk_rows(items, depth):
    return "".join((render_material if "file" in item else render_item)(item, depth, i)
                   for i, item in enumerate(items, 1))


def level_section_block(section, href, items, note_text, depth):
    """Раздел на странице уровня: заголовок, описание, файлы и ссылки.

    Заголовок ведёт на отдельную страницу раздела, но ходить туда незачем:
    всё, что там есть, лежит тут же под заголовком.
    """
    rows = hsk_rows(items, depth)
    extra = f'''
        <p class="lib-group__note">{note_text}</p>''' if note_text else ""
    return f'''
      <div class="list lib-group">
        <div class="lib-group__head">
          <h3 class="lib-group__title"><a href="{href}">{esc(lower_first(section["title"]))}</a></h3>
          <span class="lib-group__zh">{zh_pinyin(SECTION_ZH[section["id"]])}</span>
          <p class="lib-group__text">{esc(section["desc"])}</p>
        </div>
        <ul class="rows">{rows}
        </ul>{extra}
      </div>'''


def hsk_section_page(content, level_slug, level, std, index, sections):
    block = level["standards"][std["id"]]
    section, items, vocab_note = sections[index]
    rel_path = f'library/{level_slug}/{std["dir"]}/{section["file"]}'
    depth = rel_path.count("/")
    p = depth_prefix(depth)
    level_name = level["title"]
    section_title = section["title"]

    note_html = note(vocab_note, "note--plain") if vocab_note else ""

    body = content_blocks(items, depth, note_html)
    next_link = ""
    if index + 1 < len(sections):
        nxt = sections[index + 1][0]
        next_link = f'''
      <a href="{attr(nxt["file"])}" class="btn btn--outline">дальше → {esc(lower_first(nxt["title"]))}</a>'''
    nav_next = f'''

    <nav class="nav-next">
      <a href="../index.html" class="btn btn--outline">← все разделы уровня</a>{next_link}
    </nav>'''

    # Справа — все разделы уровня в этом стандарте, текущий отмечен.
    side = side_list("разделы уровня", [
        (esc(lower_first(s["title"])), zh_pinyin(SECTION_ZH[s["id"]]), attr(s["file"]), i == index)
        for i, (s, _, _) in enumerate(sections)])

    main = crumbs([
        ("главная", f"{p}index.html"),
        ("библиотека", "../../index.html"),
        (esc(level_name), "../index.html"),
        (esc(std["title"]), None),
        (esc(lower_first(section_title)), None),
    ]) + hero(
        esc(lower_first(section_title)), esc(section["desc"]), zh=SECTION_ZH[section["id"]],
        meta=f'{esc(level_name)} · {esc(std["title"])} · {esc(block["subtitle"])}', side=side,
    ) + body + nav_next + "\n"
    title = f'{section_title} ({level_name}, {std["title"]})'
    return rel_path, page(content, rel_path, title, main)


def hsk_index(content, level_slug, level, available):
    """Обзор уровня и страницы разделов используют одни и те же строки."""
    rel_path = f"library/{level_slug}/index.html"
    depth = rel_path.count("/")
    p = depth_prefix(depth)
    level_name = level["title"]
    pairs = [(std, block) for std, block in level_standards(content, level)
             if available[level_slug, std["id"]]]
    if not pairs:
        return rel_path, redirect("../index.html")

    groups = ""
    for std, block in pairs:
        blocks = ""
        ordered = []
        for section, items, vocab_note in available[level_slug, std["id"]]:
            href = f'{attr(std["dir"])}/{attr(section["file"])}'
            ordered.extend((item, section, href, vocab_note) for item in items)
        clusters = []
        for item, section, href, note_text in sorted(ordered, key=lambda row: row[0]["hskKey"]):
            if not clusters or clusters[-1][1] != href:
                clusters.append((section, href, [], note_text))
            clusters[-1][2].append(item)
        for section, href, entries, note_text in clusters:
            blocks += level_section_block(section, href, entries, note_text, depth)
        groups += f'''

    <section class="section" id="{std_anchor(std)}">
      <h2 class="section-label">{esc(std["title"])} · {esc(std["label"])} стандарт</h2>
      <p class="section-intro">{esc(block["subtitle"])}. {esc(std["desc"])}</p>{blocks}
    </section>'''

    # Следующий уровень. У 1–5 он один и тот же в обоих стандартах — тогда
    # ссылка одна. Стандарт называем только там, где пути расходятся: после
    # HSK 6 старый экзамен заканчивается, а новый идёт на ступень 7–9.
    nexts = [(std, block["next"]) for std, block in pairs
             if block["next"] and available[block["next"], std["id"]]]
    same = len({slug for _, slug in nexts}) == 1 and len(nexts) == len(pairs)
    links = ""
    side_next = ""
    for number, (std, next_slug) in enumerate(nexts, len(pairs) + 1):
        next_title = content["levels"][next_slug]["title"]
        via = "" if same else f' по {esc(std["title"])}'
        links += f'''
      <a href="../{attr(next_slug)}/index.html" class="btn btn--outline">следующий уровень{via} → {esc(next_title)}</a>'''
        side_next += f'''
        <a class="row row--plain" href="../{attr(next_slug)}/index.html">
          <span class="row__num">{number:02d}</span>
          <span class="row__body"><span class="row__title">{esc(next_title)}</span><span class="row__text">следующий уровень{via}</span></span>
          {ARROW}
        </a>'''
        if same:
            break
    nav_next = f'''

    <nav class="nav-next">
      <a href="../index.html" class="btn btn--outline">← все уровни</a>{links}
    </nav>'''

    if len(pairs) > 1:
        intro = (f'Все материалы уровня {esc(level_name)} собраны на этой странице: сначала по '
                 f'стандарту {esc(pairs[0][0]["title"])}, ниже — по {esc(pairs[1][0]["title"])}. '
                 f'Наборы слов и требования у стандартов разные, структура разделов одинаковая.')
    elif len(level["standards"]) > 1:
        intro = f'На этой странице собраны материалы уровня {esc(level_name)} по стандарту {esc(pairs[0][0]["title"])}.'
    else:
        only = pairs[0][0]
        intro = (f'{esc(level_name)} существует только в стандарте {esc(only["title"])}: в старом '
                 f'экзамене такой ступени не было. Все материалы ступени — на этой странице.')

    # Справа — стандарты уровня (ссылки к их блокам ниже) и следующий уровень.
    side_rows = ""
    for i, (std, block) in enumerate(pairs, 1):
        side_rows += f'''
        <a class="row row--plain" href="#{std_anchor(std)}">
          <span class="row__num">{i:02d}</span>
          <span class="row__body"><span class="row__title">{esc(std["title"])} · {esc(std["label"])} стандарт</span><span class="row__text">{esc(block["subtitle"])}</span></span>
          {ARROW_DOWN}
        </a>'''
    side = f'''
      <div class="panel__side">
        <h2 class="panel__head">на этой странице</h2>{side_rows}{side_next}
      </div>'''

    main = crumbs([
        ("главная", f"{p}index.html"),
        ("библиотека", "../index.html"),
        (esc(level_name), None),
    ]) + hero(esc(level_name), intro, zh=LEVEL_ZH.get(level_slug), side=side) + groups + nav_next + "\n"
    return rel_path, page(content, rel_path, level_name, main)


def std_anchor(std):
    """Якорь блока стандарта на странице уровня: «2.0» → «std-2-0»."""
    return "std-" + re.sub(r"[^0-9a-z]+", "-", std["dir"].lower())


def has_content(entry):
    return any(map(has_link, entry["items"])) or any(entry.get("figures", []))


def visible_entries(content, group):
    return [entry for entry in content[group] if has_content(entry)]


def additional_tiles(content):
    arrow = icon('<path d="M5 12h14"/><path d="m13 6 6 6-6 6"/>', size=16)
    tiles = []
    for i, entry in enumerate(visible_entries(content, "additional"), 1):
        zh = f'<span lang="zh-CN">{esc(entry["zh"])}</span>' if entry.get("zh") else ""
        tiles.append(f'''<a class="tile" href="{attr(entry["slug"])}.html">
            <span class="tile__num">{i:02d}</span>
            <span class="tile__hanzi" lang="zh-CN" aria-hidden="true">{esc(entry.get("hanzi", "典"))}</span>
            <span class="tile__body">
              <span class="tile__title">{esc(lower_first(entry["title"]))}</span>{zh}
              <span class="tile__text">{esc(entry["desc"])}</span>
              <span class="tile__more">открыть {arrow}</span>
            </span>
          </a>''')
    return "<!-- additional -->" + "\n          ".join(tiles) + "<!-- /additional -->"


def collection_side(content, group, current):
    style = COLLECTIONS[group]
    rows = [(esc(lower_first(e["title"])), "", f'{attr(e["slug"])}.html', e["slug"] == current)
            for e in visible_entries(content, group)]
    return side_list(lower_first(style["back"]), rows)


def speaking_blocks(entry, depth):
    headings = [
        ('тренировка тонов (<span lang="zh-CN">四声</span>)',
         'Читайте слоги по столбцам слева-направо, чётко проговаривая каждый тон.'),
        ('диалог для начинающих',
         'Подставьте своё имя, возраст и увлечения вместо «……» и произнесите фразы вслух.'),
    ]
    blocks = []
    for (title, intro), items in zip(headings, entry["figures"]):
        if not items:
            continue
        images = "".join(f'<img class="lib-figure" src="{attr(file_href(item["file"], depth))}" '
                         f'alt="{attr(item["label"])}" loading="lazy">' for item in items)
        blocks.append(f'<section class="section"><h2 class="section-label">{title}</h2>'
                      f'<p class="section-intro">{intro}</p>{images}</section>')
    return "\n\n" + "\n\n".join(blocks)


def practice_rows(content):
    rows = []
    for number, entry in enumerate(visible_entries(content, "practice"), 1):
        rows.append(f'''<a class="row row--plain" href="{attr(entry["slug"])}.html">
              <span class="row__num">{number:02d}</span>
              <span class="row__body"><span class="row__title">{esc(lower_first(entry["title"]))}</span><span class="row__text">{esc(entry["desc"].rstrip("."))}</span></span>
              {ARROW}
            </a>''')
    return "<!-- practice -->" + "\n            ".join(rows) + "<!-- /practice -->"


def collection_page(content, group, entry):
    style = COLLECTIONS[group]
    rel_path = f'library/{group}/{entry["slug"]}.html'
    depth = rel_path.count("/")
    p = depth_prefix(depth)
    title = esc(lower_first(entry["title"]))
    items = [item for item in entry["items"] if has_link(item)]
    if not has_content(entry):
        return rel_path, redirect("index.html")
    body = content_blocks(items, depth)
    if group == "practice" and entry["slug"] == "speaking":
        body = speaking_blocks(entry, depth) + body

    side = collection_side(content, group, entry["slug"])

    main = crumbs([
        ("главная", f"{p}index.html"),
        ("библиотека", "../index.html"),
        (lower_first(style["crumb"]), "index.html"),
        (title, None),
    ]) + hero(title, esc(" ".join(filter(None, (entry["desc"], entry.get("note"))))),
              zh=(esc(entry["zh"]), esc(entry["pinyin"])) if entry.get("zh") else None,
              meta=lower_first(style["subtitle"]).replace("Все уровни", "все уровни"),
              side=side) + body + f'''

    <nav class="nav-next">
      <a href="index.html" class="btn btn--outline">← {lower_first(style["back"])}</a>
    </nav>
'''
    return rel_path, page(content, rel_path, entry["title"], main)


# ---------------------------------------------------------------- данные

def load_content():
    with open(CONTENT, encoding="utf-8") as f:
        content = json.load(f)
    sections = catalog.placements(records())
    catalog.fill_layout(content, sections)
    for entry in content["additional"]:
        if entry.get("resources"):
            entry["items"].extend(resource_item(res) for res in load_resources())
    speaking = next(e for e in content["practice"] if e["slug"] == "speaking")
    speaking["figures"] = []
    for n in (1, 2):
        figures = []
        for placement, material in sections.get(f"library/practice/speaking.html#{n}", []):
            items = catalog.items([(placement, material)])
            if placement.get("style") == "figure" and material["access"] == "public":
                figures.extend(items)
            else:
                speaking["items"].extend(items)
        speaking["figures"].append(figures)
    errors = validate(content)
    if errors:
        sys.exit("content.json: ошибки\n  " + "\n  ".join(errors))
    return content


def check_vocab(spot, rel_path):
    """Файл со словарём на месте и в нужном формате."""
    path = os.path.join(BASE, rel_path)
    if not os.path.isfile(path):
        return [f'{spot}.data: нет файла {rel_path} (соберите его: python3 scripts/fetch_data.py)']
    with open(path, encoding="utf-8", newline="") as f:
        header = next(csv.reader(f), [])
    missing = {"hanzi", "pinyin", "translation_ru", "standard"} - set(header)
    if missing:
        return [f'{spot}.data: в {rel_path} нет колонок {sorted(missing)}']
    return []


def validate(content):
    errors = []
    nav_ids = {item["id"] for item in content["nav"]}
    for nav_id in content["footer_links"]:
        if nav_id not in nav_ids:
            errors.append(f'footer_links: нет пункта меню "{nav_id}"')
    section_ids = [s["id"] for s in content["hsk_sections"]]

    def check_items(where, items):
        for i, item in enumerate(items):
            spot = f"{where}.items[{i}]"
            unknown = set(item) - ITEM_KEYS
            if unknown:
                errors.append(f"{spot}: неизвестные поля {sorted(unknown)} (допустимы {sorted(ITEM_KEYS)})")
            if not item.get("label"):
                errors.append(f'{spot}: нет "label"')
            if "file" in item and "url" in item:
                errors.append(f'{spot}: укажите что-то одно — "file" или "url"')
            if "file" in item and re.match(r"^(https?:|/|\.\./)", item["file"]):
                errors.append(f'{spot}: "file" — путь от корня сайта, например library/hsk-1/x.pdf; '
                              f'для внешних ссылок используйте "url"')

    standard_ids = []
    for i, std in enumerate(content["standards"]):
        spot = f"standards[{i}]"
        unknown = set(std) - STANDARD_KEYS
        if unknown:
            errors.append(f"{spot}: неизвестные поля {sorted(unknown)} (допустимы {sorted(STANDARD_KEYS)})")
        missing = STANDARD_KEYS - set(std)
        if missing:
            errors.append(f"{spot}: нет полей {sorted(missing)}")
        standard_ids.append(std.get("id"))
    for dup in {s for s in standard_ids if standard_ids.count(s) > 1}:
        errors.append(f'standards: id "{dup}" повторяется')
    dirs = [std.get("dir") for std in content["standards"]]
    for dup in {d for d in dirs if dirs.count(d) > 1}:
        errors.append(f'standards: dir "{dup}" повторяется — папки разделов перезапишут друг друга')

    for slug, level in content["levels"].items():
        if not level.get("standards"):
            errors.append(f"levels.{slug}: нет ни одного стандарта")
            continue
        for std_id, block in level["standards"].items():
            spot = f"levels.{slug}.standards.{std_id}"
            if std_id not in standard_ids:
                errors.append(f'{spot}: нет такого стандарта в standards')
            unknown = set(block) - LEVEL_STANDARD_KEYS
            if unknown:
                errors.append(f"{spot}: неизвестные поля {sorted(unknown)} "
                              f"(допустимы {sorted(LEVEL_STANDARD_KEYS)})")
            nxt = block.get("next")
            if nxt is not None:
                if nxt not in content["levels"]:
                    errors.append(f'{spot}.next: нет уровня "{nxt}"')
                elif std_id not in content["levels"][nxt].get("standards", {}):
                    errors.append(f'{spot}.next: у уровня "{nxt}" нет стандарта {std_id}')
            for sid, data in block.get("sections", {}).items():
                where = f"{spot}.sections.{sid}"
                if sid not in section_ids:
                    errors.append(f'{where}: нет такого раздела в hsk_sections')
                unknown = set(data) - SECTION_KEYS
                if unknown:
                    errors.append(f"{where}: неизвестные поля {sorted(unknown)} (допустимы {sorted(SECTION_KEYS)})")
                if data.get("data"):
                    errors += check_vocab(where, data["data"])
                check_items(where, data.get("items", []))
    for group in COLLECTIONS:
        slugs = [entry["slug"] for entry in content[group]]
        for dup in {s for s in slugs if slugs.count(s) > 1}:
            errors.append(f'{group}: slug "{dup}" повторяется')
        for entry in content[group]:
            check_items(f'{group}.{entry["slug"]}', entry["items"])
    return errors


def textbook_pages():
    with open(catalog.CATALOG, encoding="utf-8") as stream:
        return json.load(stream).get("textbookPages", {})


def textbook_path(slug):
    catalog.require(catalog.ID.fullmatch(slug), "Недопустимый адрес страницы пособия")
    return f"library/textbooks/{slug}.html"


def textbook_detail(content, path, spec, sections):
    title = esc(spec["title"])
    trail = [("главная", "../../index.html"), ("библиотека", "../index.html"),
             ("учебники", "index.html"), (esc(spec.get("crumb", spec["title"])), None)]
    rows = []
    for row in spec.get("sidebar", []):
        text = esc(row["note"])
        if row.get("zh"):
            text = f'<span lang="zh-CN">{text}</span>'
        rows.append((esc(row["title"]), text, attr(row.get("href", "")), "href" not in row))
    side = side_list("учебники", rows) if rows else ""
    main = crumbs(trail) + hero(title, esc(spec["lead"]), list(map(esc, spec.get("zh", []))),
                               esc(spec["author"]), side, long=True)
    for index, group in enumerate(spec["groups"], 1):
        anchor = f' id="{attr(group["anchor"])}"' if group.get("anchor") else ""
        intro = f'<p>{esc(group["intro"])}</p>' if group.get("intro") else ""
        entries = catalog.items(sections.get(f"{path}#{index}", []))
        files, links = split_items(entries)
        body = render_materials(files, 2) + render_items(links, 2, len(files) + 1)
        main += f'''
    <section class="section"{anchor}>
      <h2 class="section-label">{esc(group["title"])}</h2>{intro}
      <ul class="list rows">{body}
      </ul>
    </section>'''
    main += '\n    <nav class="nav-next"><a href="index.html" class="btn btn--outline">← учебники</a></nav>'
    return page(content, path, spec["title"], main)


def textbook_card(slug, spec, library):
    card = spec["card"]
    number = f'{card["number"]:02d}'
    title, author, meta = map(esc, (card["title"], spec["author"], card["meta"]))
    if library:
        arrow = icon('<path d="M5 12h14"/><path d="m13 6 6 6-6 6"/>', size=16).replace('stroke-width="1.6"', 'stroke-width="1.8"')
        return f'''<a class="book" href="textbooks/{slug}.html?from=library">
              <span class="book__top"><span class="book__num">{number}</span><span class="tag">{esc(card["tag"])}</span></span>
              <span class="book__body"><span class="book__title">{title}</span>
                <span class="book__text">{esc(card.get("description", spec["author"]))}</span>
                <span class="book__meta"><span>{meta}</span>{arrow}</span>
              </span>
            </a>'''
    return f'''<a class="row row--plain" href="{slug}.html">
              <span class="row__num">{number}</span>
              <span class="row__body"><span class="row__title">{title}</span><span class="row__text">{author} · {meta}</span></span>
              {ARROW}
            </a>'''


def csca_groups(subject, sections):
    for key, label in catalog.CSCA["groups"].items():
        entries = catalog.items(sections.get(f"csca/{subject}#{key}", []))
        if entries:
            yield key, label, entries


def csca_credit(sections, subject=None):
    prefix = f"csca/{subject}#" if subject else "csca/"
    authors = sorted({record["author"] for section, entries in sections.items()
                      if section.startswith(prefix) for _, record in entries if record.get("author")})
    if not authors:
        return ""
    return f'<p class="section-intro">Учебные материалы предоставлены: {esc(", ".join(authors))}</p>'


def csca_page(content, path, subject, sections):
    name, zh, pinyin = catalog.CSCA["subjects"][subject]
    title = "CSCA " + name
    groups = list(csca_groups(subject, sections))
    main = crumbs([("главная", "../../index.html"), ("библиотека", "../index.html#csca"), (title, None)])
    main += hero(title, "Подготовка к CSCA" if groups else "Скоро", (zh, pinyin))
    for key, label, entries in groups:
        files, links = split_items(entries)
        body = render_materials(files, 2) + render_items(links, 2, len(files) + 1)
        main += f'''
    <section class="section" id="{key}">
      <h2 class="section-label">{label}</h2>
      <ul class="list rows">{body}
      </ul>
    </section>'''
    main += csca_credit(sections, subject)
    main += '<nav class="nav-next"><a class="btn btn--outline" href="../index.html#csca">← CSCA</a></nav>'
    return page(content, path, title, main)


def csca_panel(prefix, sections):
    rows = []
    for i, (slug, (name, zh, pinyin)) in enumerate(catalog.CSCA["subjects"].items(), 1):
        active = any(csca_groups(slug, sections))
        tag = "a" if active else "div"
        link = f' href="{prefix}csca/{slug}.html"' if active else ' aria-disabled="true"'
        status = '' if active else ' · Скоро'
        rows.append(f'''
              <{tag} class="row row--plain hm-row"{link}>
                <span class="row__num">{i:02}</span>
                <span class="row__body"><span class="row__title">CSCA {name}</span><span class="row__text"><span lang="zh-CN">{zh}</span> · <span lang="zh-Latn">{pinyin}</span>{status}</span></span>
                {ARROW}
              </{tag}>''')
    return f'''<!-- csca -->
        <section class="section" id="csca" aria-labelledby="csca-title">
          <p class="section-label">CSCA</p>
          <div class="panel csca-panel">
            <div class="hm-feature">
              <h2 class="section-title" id="csca-title">Подготовка к CSCA</h2>
              <p class="hm-feature__text">Материалы для подготовки к вступительному экзамену в китайские университеты. Программы экзамена, учебные пособия, терминология и пробные варианты.</p>
              <span class="big-hanzi" aria-hidden="true">CSCA</span>
            </div>
            <div class="panel__side">{"".join(rows)}
            </div>
          </div>{csca_credit(sections)}
        </section>
        <!-- /csca -->'''


def build_all(content):
    """Все генерируемые страницы: {путь от корня: html}."""
    resources = load_resources()
    pages = {}
    available = {}
    for slug, level in content["levels"].items():
        for std, _ in level_standards(content, level):
            visible = available[slug, std["id"]] = []
            for section in content["hsk_sections"]:
                items, note_text = section_entries(content, slug, level, std, section, resources)
                if items:
                    visible.append((section, items, note_text))
                else:
                    pages[f'library/{slug}/{std["dir"]}/{section["file"]}'] = redirect("../index.html")
    for slug, level in content["levels"].items():
        path, text = hsk_index(content, slug, level, available)
        pages[path] = text
        for std, _ in level_standards(content, level):
            sections = available[slug, std["id"]]
            for index in range(len(sections)):
                path, text = hsk_section_page(content, slug, level, std, index, sections)
                pages[path] = text
    for group in COLLECTIONS:
        for entry in content[group]:
            path, text = collection_page(content, group, entry)
            pages[path] = text

    sections = catalog.placements(records())
    for subject in catalog.CSCA["subjects"]:
        path = f"library/csca/{subject}.html"
        pages[path] = csca_page(content, path, subject, sections)
    for slug, spec in textbook_pages().items():
        path = textbook_path(slug)
        pages[path] = textbook_detail(content, path, spec, sections)

    clash = sorted(set(pages) & set(MANUAL_PAGES))
    if clash:
        sys.exit("content.json описывает ручные страницы, генератор их не перезапишет:\n  "
                 + "\n  ".join(clash))
    return pages


def missing_files(content):
    found = []
    items = []
    for slug, level in content["levels"].items():
        for std_id, block in level["standards"].items():
            for sid, data in block["sections"].items():
                items.append((f"library/{slug}/{std_id}/{sid}", data.get("items", [])))
    items += [(f'library/{group}/{e["slug"]}', e["items"]) for group in COLLECTIONS for e in content[group]]
    for where, entries in items:
        for item in entries:
            if ("file" in item and not os.path.isfile(os.path.join(BASE, item["file"]))
                    and not on_disk(item["file"])):
                found.append(f'{where}: нет файла {item["file"]}')

    # PDF словарей собирает отдельный скрипт; без него страница словаря
    # отдаёт только CSV (см. vocab_items), а не битую ссылку.
    for slug, level in content["levels"].items():
        for std_id, block in level["standards"].items():
            pdf = block["sections"].get("vocabulary", {}).get("pdf")
            if pdf and not os.path.isfile(os.path.join(BASE, pdf)) and not on_disk(pdf):
                found.append(f'library/{slug}/{std_id}: нет PDF {pdf} '
                             f'(соберите: python3 scripts/make_vocab_pdf.py)')
    return found


def read(rel_path):
    with open(os.path.join(BASE, rel_path), encoding="utf-8") as f:
        return f.read()


def write_if_changed(rel_path, text):
    path = os.path.join(BASE, rel_path)
    if os.path.exists(path) and read(rel_path) == text:
        return False
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write(text)
    return True


# ---------------------------------------------------------------- --check

def canonical(block, rel_path):
    """Строки блока без отступов, ссылки приведены к пути от корня сайта.

    "contacts.html" на support/contacts.html и "../support/contacts.html" на
    library/index.html ведут в одно место и считаются одинаковыми.
    """
    base_dir = os.path.dirname(rel_path)

    def resolve(match):
        name, url = match.group(1), match.group(2)
        if re.match(r"^([a-z]+:|//|#)", url):
            return match.group(0)
        return f'{name}="/{os.path.normpath(os.path.join(base_dir, url))}"'

    block = re.sub(r"<title>.*?</title>", "<title>…</title>", block)
    block = re.sub(r'\b(href|src)="([^"]*)"', resolve, block)
    return [line.strip() for line in block.splitlines() if line.strip()]


def header_includes(text):
    """Строки, которыми страница подключает общую шапку."""
    css = re.search(r'<link rel="stylesheet" href="[^"]*%s">' % re.escape(HEADER_CSS), text)
    js = re.search(r'<body[^>]*>\s*(<script src="[^"]*%s"></script>)' % re.escape(HEADER_JS), text)
    return "\n".join([css.group(0) if css else f"(нет стилей шапки {HEADER_CSS} в <head>)",
                      js.group(1) if js else f"(нет скрипта шапки {HEADER_JS} первой строкой <body>)"])


def chrome_blocks(text, is_home):
    """Общие для всех страниц куски: <head> с началом <body>, шапка, футер со скриптами."""
    if is_home:  # у главной свой <head> (шрифты, прелоадер) и свой подвал, общая только шапка
        return {"подключение шапки": header_includes(text)}
    blocks = {}
    m = re.search(r'<!DOCTYPE html>.*?<body[^>]*>', text, re.S)
    blocks["<head> и начало <body>"] = m.group(0) if m else ""
    blocks["подключение шапки"] = header_includes(text)
    m = re.search(r'<footer class="site-footer">.*</html>', text, re.S)
    blocks["футер и скрипты"] = m.group(0) if m else ""
    return blocks


def expected_chrome(content, rel_path):
    depth = rel_path.count("/")
    text = head("…", depth) + footer(content, depth)
    return chrome_blocks(text, rel_path == HOME_PAGE)


def html_pages():
    """Страницы сайта. data/ и scripts/ — служебные папки, design/ — макеты темы."""
    found = []
    for path in glob.glob(os.path.join(BASE, "**", "*.html"), recursive=True):
        rel_path = os.path.relpath(path, BASE).replace(os.sep, "/")
        parts = rel_path.split("/")
        if parts[0] in ("data", "scripts", "design", "backend", "_catalog", "admin") or any(p.startswith((".", "__")) for p in parts):
            continue
        found.append(rel_path)
    return sorted(found)


def parent_page(content, rel_path):
    """Страница, с которой должна вести ссылка на rel_path.

    У страницы раздела внутри стандарта (library/hsk-1/2.0/phonetics.html)
    своего index.html в папке нет — её родитель это обзор уровня.
    """
    if rel_path.startswith("library/csca/"):
        return "library/index.html"
    parts = rel_path.split("/")
    std_dirs = {std["dir"] for std in content["standards"]}
    if len(parts) == 4 and parts[2] in std_dirs:
        return f"{parts[0]}/{parts[1]}/index.html"
    parent_dir = os.path.dirname(rel_path)
    if rel_path.endswith("/index.html"):
        parent_dir = os.path.dirname(parent_dir)
    return f"{parent_dir}/index.html"


def links_to(rel_path, target):
    """Есть ли на странице rel_path ссылка на target."""
    base_dir = os.path.dirname(rel_path)
    for url in re.findall(r'href="([^"#?]+)', read(rel_path)):
        if os.path.normpath(os.path.join(base_dir, url)) == target:
            return True
    return False


def stale_local_links(rel_path):
    """Файлы, на которые страница ссылается на сайте, хотя они уже на Диске."""
    base_dir = os.path.dirname(rel_path)
    found = []
    for url in re.findall(r'href="([^"#?]+)', read(rel_path)):
        if re.match(r"^[a-z]+:", url):
            continue
        target = os.path.normpath(os.path.join(base_dir, unquote(url)))
        if on_disk(target) and target not in found:
            found.append(target)
    return found


def placeholder_items(content):
    """Пункты-заготовки: на сайт они не идут (см. has_link), но лежат в content.json.

    Показываем их списком, чтобы было видно, где материал обещан, но не
    приложен, и чтобы такой пункт не исчез из вида совсем.
    """
    found = []
    for slug, level in content["levels"].items():
        for std_id, block in level["standards"].items():
            for sid, data in block["sections"].items():
                for item in data.get("items", []):
                    if not has_link(item):
                        found.append(f'levels.{slug}.{std_id}.{sid}: {item["label"]}')
    for group in COLLECTIONS:
        for entry in content[group]:
            for item in entry["items"]:
                if not has_link(item):
                    found.append(f'{group}.{entry["slug"]}: {item["label"]}')
    return found


def shared_chrome(block, path):
    """Compare shared markup while retaining each hand-written page's own additions."""
    if path in ("flashcards/index.html", "library/index.html"):
        block = re.sub(r"<style>.*?</style>", "", block, flags=re.S)
    if path == "library/search.html":
        block = block.replace('<link rel="stylesheet" href="../css/library-search.css">', "")
        block = block.replace('<script src="../js/library-search.js"></script>', "")
    if path.startswith("support/"):
        block = re.sub(r'<meta name="description" content="[^"]*">', "", block)
    if path in ("assistant/index.html", "flashcards/index.html"):
        block = re.sub(r'<link rel="stylesheet" href="[^"]*/(?:assistant|home-screen)\.css">', "", block)
    if path.startswith("support/") and path != CONTACTS_PAGE:
        # Legal pages link to contacts without duplicating personal handles.
        block = re.sub(r'<span>Telegram: <a [^>]+>[^<]+</a></span>', "", block)
    if path in ("assistant/index.html", "dictionary/index.html", "support/terms.html", "support/privacy.html", "support/cookies.html", "support/consent.html"):
        # The last column credits sources or links to legal documents on these pages.
        block = re.sub(r'<div(?: class="site-footer__source")?>\s*<small>(?:источник ответов|источники|документы|платформа)</small>'
                       r'\s*<span>.*?</span>\s*</div>(?=\s*</footer>)', "", block, flags=re.S)
        block = re.sub(r'<script src="[^"]*/(?:ai|assistant|hanzi-window|dict-extra|own-decks|dict-card-dialog|dictionary|handwriting)\.js"></script>', "", block)
    return canonical(block, path)


def check(content, pages):
    problems = 0

    print("Ручные страницы: <head>, подключение шапки и футер против шаблона")
    for rel_path in [p for p in html_pages() if p not in pages]:
        is_home = rel_path == HOME_PAGE
        text = read(rel_path)
        redirects = {
            "library/textbooks/exam-tickets.html": "materials.html#exam-tickets",
            "library/textbooks/time-to-learn-chinese.html": "rukodelnikova.html#time-to-learn-chinese",
        }
        if rel_path in redirects:
            target = redirects[rel_path]
            page, anchor = target.split("#", 1)
            if (f'content="0; url={target}"' not in text or f'href="{target}"' not in text or
                    f'id="{anchor}"' not in read("library/textbooks/" + page)):
                print(f"  ✗ {rel_path}: нарушено перенаправление")
                problems += 1
            continue
        if rel_path == "library/roadmap.html":
            standalone = ('id="roadmap"', 'class="fit"', 'href="index.html"', 'https://www.chinesetest.cn/syllabus')
            if not all(token in text for token in standalone) or any(
                    token in text for token in ("site-header", "site-footer", "site-tabbar", "<script")):
                print(f"  ✗ {rel_path}: нарушена самостоятельная разметка карты")
                problems += 1
            continue
        actual = chrome_blocks(text, is_home)
        diffs = []
        for name, block in expected_chrome(content, rel_path).items():
            want, got = shared_chrome(block, rel_path), shared_chrome(actual[name], rel_path)
            if want != got:
                diff = difflib.unified_diff(want, got, "шаблон", rel_path, n=0, lineterm="")
                diffs.append((name, [line for line in diff if not line.startswith("@@")]))
        if diffs:
            problems += 1
            print(f"  ✗ {rel_path}")
            for name, lines in diffs:
                print(f"      {name}:")
                for line in lines:
                    print(f"        {line}")
        else:
            print(f"  ✓ {rel_path}")

    print("\nРучные страницы: адреса перенесённых и закрытых файлов")
    stale_links = [f"{rel_path} → {target}" for rel_path in MANUAL_PAGES
                   if os.path.exists(os.path.join(BASE, rel_path))
                   for target in stale_local_links(rel_path)]
    for line in stale_links:
        print(f"  ✗ {line} (запустите scripts/apply_disk_links.py)")
    if not stale_links:
        print("  ✓ устаревших локальных ссылок нет")
    problems += len(stale_links)

    print("\nСгенерированные страницы: есть ли ссылка с родительской страницы")
    orphans = []
    for rel_path in pages:
        if rel_path.startswith("library/csca/") and not any(csca_groups(
                os.path.basename(rel_path)[:-5], catalog.placements(records()))):
            continue
        parent = parent_page(content, rel_path)
        if not os.path.exists(os.path.join(BASE, parent)):
            continue
        if is_hidden(pages[rel_path]):
            if not rel_path.endswith("/index.html") and links_to(parent, rel_path):
                orphans.append(f"{parent} ссылается на скрытый раздел {rel_path}")
            continue
        if not links_to(parent, rel_path):
            orphans.append(f"{parent} не ссылается на {rel_path}")
    for line in orphans:
        print(f"  ✗ {line}")
    if not orphans:
        print("  ✓ все на месте")
    problems += len(orphans)

    print("\nСгенерированные страницы: совпадают ли с content.json")
    stale = [p for p in pages if not os.path.exists(os.path.join(BASE, p)) or read(p) != pages[p]]
    for rel_path in stale:
        print(f"  ✗ {rel_path} — устарела или правилась вручную (запустите генератор)")
    if not stale:
        print(f"  ✓ все {len(pages)} актуальны")
    problems += len(stale)

    print("\nЛишние страницы: не описаны ни в content.json, ни в MANUAL_PAGES")
    extra = [p for p in html_pages() if p not in pages and p not in MANUAL_PAGES]
    for rel_path in extra:
        print(f"  ✗ {rel_path} — осталась от прежней структуры, удалите файл")
    if not extra:
        print("  ✓ таких нет")
    problems += len(extra)

    for line in missing_files(content):
        print(f"\n  ✗ {line}")
        problems += 1

    # Не расхождение, а список дел: пункты без файла и ссылки на сайт не идут.
    waiting = placeholder_items(content)
    if waiting:
        print(f"\nПункты без файла и ссылки — на сайт не выводятся ({len(waiting)}):")
        for line in waiting:
            print(f"  · {line}")

    print(f"\nИтого расхождений: {problems}")
    return problems


def manual_blocks(content):
    sections = catalog.placements(records())
    books = textbook_pages()
    seen = {f"{textbook_path(slug)}#{i}" for slug, spec in books.items()
            for i in range(1, len(spec["groups"]) + 1)}
    seen.update(f"library/practice/speaking.html#{n}" for n in (1, 2))
    pages = {}
    for path in MANUAL_PAGES:
        if path != "index.html" and not path.startswith("library/"):
            continue
        def block(match):
            section = path + "#" + match[1]
            seen.add(section)
            rows = sections.get(section, [])
            if rows and rows[0][0].get("style") == "figure":
                markup = "".join(f'<img class="lib-figure" src="{attr(file_href(f["path"], path.count("/")))}" '
                                 f'alt="{attr(r["title"])}" loading="lazy">' for p,r in rows
                                 if r["access"] == "public" for f in r["files"])
            else:
                files, links = split_items(catalog.items(rows))
                markup = render_materials(files, path.count("/")) + render_items(links, path.count("/"), len(files) + 1)
            return f"<!-- catalog:{match[1]} -->{markup}\n<!-- /catalog -->"
        actual = read(path)
        updated = re.sub(r"<!-- catalog:(\d+) -->.*?<!-- /catalog -->", block, actual, flags=re.S)
        if path in ("index.html", "library/index.html"):
            prefix = "library/" if path == "index.html" else ""
            updated, count = re.subn(r"<!-- csca -->.*?<!-- /csca -->", csca_panel(prefix, sections), updated, flags=re.S)
            catalog.require(count == 1, f"{path}: отсутствует блок CSCA")
        if path in ("library/index.html", "library/textbooks/index.html"):
            def book_cards(match):
                slot = match[1]
                cards = [textbook_card(slug, spec, path == "library/index.html")
                         for slug, spec in sorted(books.items(), key=lambda entry: entry[1]["card"]["number"])
                         if spec["card"]["slot"] == slot and any(
                             sections.get(f"{textbook_path(slug)}#{i}") for i in range(1, len(spec["groups"]) + 1))]
                return f"<!-- textbook-cards:{slot} -->" + "\n            ".join(cards) + "<!-- /textbook-cards -->"
            updated = re.sub(r"<!-- textbook-cards:(\w+) -->.*?<!-- /textbook-cards -->", book_cards, updated, flags=re.S)
        for group in COLLECTIONS:
            if path != f"library/{group}/index.html":
                continue
            if group == "additional":
                updated, count = re.subn(r"<!-- additional -->.*?<!-- /additional -->",
                                         lambda _: additional_tiles(content), updated, flags=re.S)
                catalog.require(count == 1, f"{path}: отсутствует сетка разделов")
                continue
            updated, count = re.subn(r"<!-- practice -->.*?<!-- /practice -->",
                                     lambda _: practice_rows(content), updated, flags=re.S)
            catalog.require(count == 1, f"{path}: отсутствует список практики")
        if actual != updated:
            pages[path] = updated
    unknown = {k for k in sections if k.startswith("library/")} - seen
    catalog.require(not unknown, f"Не найдены блоки HTML: {unknown}")
    return pages


def admin_sections(content):
    """Все места размещения, включая разделы без записей в каталоге."""
    options = {}
    for section in content["hsk_sections"]:
        key = section["id"]
        options["hsk/" + key] = [f"{slug}/{std}/{key}" for slug, level in content["levels"].items()
                                 for std in level["standards"]]
    for group in COLLECTIONS:
        for entry in content[group]:
            if not entry.get("resources"):
                key = group + "/" + entry["slug"]
                options[key] = [key]
    return options


def public_search(content, pages):
    rows = search_index(records())

    def add(path, entry, category, levels, standards):
        if is_hidden(pages["library/" + path]):
            return
        rows.append(dict(title=entry["title"], description=entry["desc"], author=None,
                         category=category, levels=levels, standards=standards,
                         terms=" ".join(standards), targets=[dict(format="section", url=path)]))

    for slug, level in content["levels"].items():
        for std, _ in level_standards(content, level):
            for entry in content["hsk_sections"]:
                add(f'{slug}/{std["dir"]}/{entry["file"]}', entry, "hsk", [slug], [std["id"]])
    for group in COLLECTIONS:
        for entry in content[group]:
            if not entry.get("searchTerms"):  # Тематические разделы уже добавлены в search_index.
                add(f'{group}/{entry["slug"]}.html', entry, group, [], [])
    return rows


def main(argv):
    records.cache_clear()
    disk_links.cache_clear()
    private_materials.cache_clear()
    content = load_content()
    pages = build_all(content)
    outputs = manual_blocks(content)
    for path, data in catalog.projections(records()).items():
        outputs[path] = json.dumps(data, ensure_ascii=False, indent=2) + "\n"
    outputs["backend/src/library-sections.json"] = json.dumps(admin_sections(content), ensure_ascii=False, indent=2) + "\n"
    outputs["data/library-search.json"] = json.dumps(public_search(content, pages), ensure_ascii=False, indent=2) + "\n"
    if "--check-catalog" in argv:
        outputs.update(pages)
        stale = [p for p, text in outputs.items() if not os.path.isfile(os.path.join(BASE, p)) or read(p) != text]
        print("Устарели: " + ", ".join(stale) if stale else "Страницы и индексы каталога актуальны.")
        return int(bool(stale))
    if "--check" in argv:
        stale = [p for p,t in outputs.items() if not os.path.isfile(os.path.join(BASE,p)) or read(p) != t]
        if stale:
            print("Устарели: " + ", ".join(stale))
        return int(bool(check(content, pages) or stale))

    pages.update(outputs)
    changed = [p for p, text in pages.items() if write_if_changed(p, text)]
    for rel_path in changed:
        print(f"  обновлено: {rel_path}")
    for line in missing_files(content):
        print(f"  внимание: {line}", file=sys.stderr)
    print(f"Готово: {len(pages)} страниц, изменено {len(changed)}.")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
