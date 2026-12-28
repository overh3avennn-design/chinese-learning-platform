"""Model and build projections for the Chineasy library (Python standard library)."""
import argparse
import contextlib
import fcntl
import json
import re
from collections import defaultdict
from datetime import date
from pathlib import Path, PurePosixPath
from urllib.parse import parse_qsl, quote, urlsplit

ROOT = Path(__file__).resolve().parents[1]
CSCA = json.loads((ROOT / "backend/src/csca.json").read_text(encoding="utf-8"))
CSCA_SECTIONS = {f"csca/{subject}#{group}" for subject in CSCA["subjects"] for group in CSCA["groups"]}
CATALOG = ROOT / "_catalog/materials.json"
PRIVATE_BINDINGS = ROOT / "library/.object-storage-migration/private-bindings.json"
ID = re.compile(r"[a-z0-9][a-z0-9-]{0,99}\Z")


def require(ok, message):
    if not ok:
        raise ValueError(message)


def public_url(file):
    storage = file.get("storage")
    if storage:
        return "https://storage.yandexcloud.net/" + storage["bucket"] + "/" + quote(storage["key"], safe="/")
    return None


def load():
    document = json.loads(CATALOG.read_text(encoding="utf-8"))
    validate(document)
    return document["materials"]


def validate(document):
    require(document["version"] == 1, "Неизвестная версия каталога")
    ids, paths, urls, digests = set(), set(), set(), set()
    for r in document["materials"]:
        mid = r["id"]
        require(ID.fullmatch(mid) and mid not in ids, f"Некорректный или повторный ID {mid}")
        ids.add(mid)
        require(r.get("audience", "individual") in ("individual","registered") and
                ("audience" not in r or r["access"] == "private"), f"{mid}: политика читателей")
        require(r["access"] in ("private", "public") and r["status"] in
                ("draft", "published", "archived"), f"{mid}: доступ или статус")
        require(isinstance(r["tags"], list) and all(isinstance(t, str) for t in r["tags"]), f"{mid}: теги")
        require(r["title"].strip() and r["category"] and r["subcategory"], f"{mid}: описание материала")
        require(set(r["standards"]) <= {"2.0", "3.0"}, f"{mid}: версия HSK")
        require(date.fromisoformat(r["added"]) <= date.fromisoformat(r["updated"]), f"{mid}: даты")
        for field in ("description", "author", "source", "cover", "tags", "levels", "placements"):
            require(field in r, f"{mid}: отсутствует {field}")
        if "language" in r:
            require(r["language"] is None or isinstance(r["language"], str) and len(r["language"]) <= 80 and
                    "<" not in r["language"] and ">" not in r["language"], f"{mid}: язык")
        require(r.get("bookType", "") in ("", "textbook", "workbook", "other"), f"{mid}: тип книги")
        if r.get("cover"):
            cover = PurePosixPath(r["cover"])
            require(not cover.is_absolute() and ".." not in cover.parts and cover.parts and cover.parts[0] == "images", f"{mid}: обложка")
        image = r.get("coverAsset")
        if image is not None:
            require(not r.get("cover") and set(image) == {"format","size","sha256"} and image["format"] in ("png","jpg","jpeg") and
                    type(image["size"]) is int and 0 < image["size"] <= 2*1024*1024 and re.fullmatch(r"[a-f0-9]{64}", image["sha256"]),
                    f"{mid}: непроверенная обложка")
        href = r.get("url")
        if href:
            require(r["access"] == "public" and urlsplit(href).scheme in ("http", "https")
                    and urlsplit(href).hostname and href not in urls and not r["files"], f"{mid}: адрес ресурса")
            url = urlsplit(href)
            require(url.username is None and url.password is None and
                    url.hostname != "storage.yandexcloud.net" and not url.hostname.endswith(".storage.yandexcloud.net")
                    and not any(k.lower().startswith("x-amz-") for k, _ in parse_qsl(url.query)),
                    f"{mid}: адрес объекта или подписанная ссылка в поле внешнего ресурса")
            urls.add(href)
        require(r["status"] != "published" or href or r["files"], f"{mid}: отсутствует содержимое")
        file_ids = set()
        for f in r["files"]:
            fid, path = f["id"], PurePosixPath(f["path"])
            require(ID.fullmatch(fid) and fid not in file_ids, f"{mid}: ID файла")
            file_ids.add(fid)
            require(path.parts and path.parts[0] in ("library", "films", "data") and
                    ".." not in path.parts and str(path) == f["path"] and str(path) not in paths, f"{mid}: путь файла")
            paths.add(str(path))
            require(f["format"] == path.suffix[1:].lower() and f["format"], f"{mid}: формат")
            if r["status"] == "published":
                digest = f["checksum"]
                length = {"md5": 32, "sha256": 64}.get(digest["algorithm"])
                require(length and re.fullmatch(f"[a-f0-9]{{{length}}}", digest["value"])
                        and type(f["size"]) is int and f["size"] >= 0, f"{mid}: размер или сумма")
                identity = (f["size"], digest["algorithm"], digest["value"])
                require(identity not in digests, f"{mid}: повторное содержимое файла")
                digests.add(identity)
            if f.get("storage"):
                s = f["storage"]
                require(r["access"] == "public" and s["bucket"] == "chineasy-public"
                        and re.fullmatch(r"[a-zA-Z0-9_./-]+", s["key"])
                        and ".." not in s["key"].split("/") and not s["key"].startswith("/"), f"{mid}: адрес объекта")
                url = public_url(f)
                require(url not in urls, f"{mid}: повторный объект")
                urls.add(url)
            elif r["access"] == "public" and r["status"] == "published":
                require((ROOT / path).is_file() and path.suffix.lower() in (".jpg", ".png", ".csv"),
                        f"{mid}: публичный файл без проверенного объекта")
        if r["category"] == "csca" or any(p["section"].startswith("csca/") for p in r["placements"]):
            require(r["category"] == "csca" and r["placements"] and all(
                p["section"] in CSCA_SECTIONS and p["section"].split("#")[0] == "csca/" + r["subcategory"]
                for p in r["placements"]), f"{mid}: неверный предмет или категория CSCA")
        require(len({p["section"] for p in r["placements"]}) == len(r["placements"]), f"{mid}: повторное размещение")


def published(records):
    return [r for r in records if r["status"] == "published" and r.get("category") != "practice"]


def material_cover(record, prefix=""):
    asset = record.get("coverAsset")
    if asset:
        return "https://storage.yandexcloud.net/chineasy-public/catalog/" + asset["sha256"] + "." + asset["format"]
    return prefix + record["cover"] if record.get("cover") else None


# Admin intake assigns 999999 until an editor changes the placement order.
HSK_KINDS = ("textbook", "workbook", "answers", "words", "recognition", "grammar",
             "exercises", "tests", "other", "requirements", "teacher")
HSK_RULES = [
    ("teacher", r"преподавател|для учител|teacher|教师|老师用书"),
    ("requirements", r"требован|формат экзамена|программа экзамена|syllabus|考试大纲"),
    ("other", r"аудио|audio|录音(?!文本及答案)"),
    ("tests", r"пробн|вариант экзамена|mock|模拟|мини-тест"),
    ("other", r"课本答案|ответы к учебнику|textbook answers"),
    ("answers", r"ответ|答案|answer key|solutions"),
    ("workbook", r"рабоч\w* тетрад|workbook|练习册|学练手册"),
    ("textbook", r"учебник|textbook|课本|教程"),
    ("recognition", r"узнаван|иероглифы для чтения|认读"),
    ("words", r"список (?:новых )?слов|таблица слов|накопительный словарь|word list|词汇"),
    ("exercises", r"упражнен|задани|прописи|для письма|写字|exercises"),
    ("grammar", r"грамматик|грамматическ|grammar|语法"),
]


def hsk_kind(title, section):
    for kind, pattern in HSK_RULES:
        if re.search(pattern, title, re.I):
            return kind
    return {"grammar": "grammar", "vocabulary": "words",
            "characters": "recognition"}.get(section, "other")


def hsk_key(title, section, order=999999, kind=None):
    kind = kind or hsk_kind(title, section)
    natural = tuple(int(t) if i % 2 else t for i, t in
                    enumerate(re.split(r"(\d+)", title.casefold())))
    return HSK_KINDS.index(kind), order, natural


def placement_key(pair):
    p, r = pair
    if not p["section"].startswith("hsk-"):
        return (p["order"],)
    return hsk_key(p.get("title", r["title"]), p["section"].split("/")[-1],
                   p["order"], p.get("kind"))


def placements(records):
    sections = defaultdict(list)
    for r in published(records):
        for p in r["placements"]:
            sections[p["section"]].append((p, r))
    for group in sections.values():
        group.sort(key=placement_key)
    return sections


def audio_set(record):
    return len(record["files"]) > 1 and all(f["format"] == "mp3" for f in record["files"])


def book_row(record, placement):
    """Course books, workbooks and journal issues share the same cover layout."""
    cover = material_cover(record)
    if not cover or cover.startswith("images/icons/") or record.get("category") == "grammar" or placement["section"].startswith("library/grammar/"):
        return False
    if placement["section"].startswith("library/journals/index.html#"):
        return True
    kind = record.get("bookType") or placement.get("kind")
    if not kind:
        title = placement.get("title", record["title"])
        if re.search(r"упражнен|прописи|тест|задани|тексты аудирования|练习题|写字", title, re.I):
            return False
        kind = hsk_kind(title, placement["section"].split("/")[-1])
    return kind in ("textbook", "workbook")


def items(entries):
    rows = []
    for p, r in entries:
        base = dict(label=p.get("title", r["title"]), desc=p.get("description", r["description"]),
                    type=p.get("badge", r.get("badge", "")))
        if p["section"].startswith("hsk-"):
            base["hskKey"] = placement_key((p, r))
        if material_cover(r):
            base["preview"] = material_cover(r)
        if r.get("url"):
            rows.append(dict(base, url=r["url"]))
        if "hskKey" in base and audio_set(r):
            rows.append(dict(base, file=r["files"][0]["path"], tracks=[
                dict(file=f["path"], label=f.get("label") or f"Трек {i}", type="MP3")
                for i, f in enumerate(r["files"], 1)], anchor="material-" + r["id"]))
            continue
        for f in r["files"]:
            row = dict(base, file=f["path"])
            if f is r["files"][0] and f["format"] == "pdf" and book_row(r, p):
                row["book"] = True
            if f.get("managed") and f == r["files"][0]:
                row["anchor"] = "material-" + r["id"]
            if len(r["files"]) > 1 and (f != r["files"][0] or not row["type"]):
                row["type"] = f["format"].upper()
            rows.append(row)
    return rows


def fill_layout(content, sections):
    targets = {"films", "resources"} | CSCA_SECTIONS
    for level, l in content["levels"].items():
        for std, block in l["standards"].items():
            for section in content["hsk_sections"]:
                sub = section["id"]
                key = f"{level}/{std}/{sub}"
                targets.add(key)
                if key in sections:
                    block["sections"].setdefault(sub, {})["items"] = items(sections[key])
    for entry in content["additional"]:
        key = "additional/" + entry["slug"]
        targets.add(key)
        entry["items"] = items(sections.get(key, []))
    invalid = [key for key in sections if key not in targets and not key.startswith("library/")]
    require(not invalid, f"Неизвестные разделы: {invalid}")
    return content


def resource_entry(r):
    return dict(r["resource"], id=r["id"], title=r["title"], note=r["description"],
                 author=r["author"], url=r["url"], levels=r["levels"], standards=r["standards"])


def resources(records):
    return [resource_entry(r) for p, r in placements(records).get("resources", []) if r["access"] == "public"
            and r["resource"]["status"] == "ok"]


def projections(records):
    links, private, server = {}, [], {}
    for r in published(records):
        for f in r["files"]:
            if r["access"] == "private":
                private.append(f["path"])
                server[r["id"] + "/" + f["id"]] = dict(size=f["size"], checksum=f["checksum"], format=f["format"])
                if f.get("managed"):
                    server[r["id"] + "/" + f["id"]]["managed"] = True
                if r.get("audience") == "registered":
                    server[r["id"] + "/" + f["id"]]["audience"] = "registered"
            elif public_url(f) and not f["path"].startswith("films/"):
                links[f["path"]] = public_url(f)
    films = []
    for _, material in placements(records).get("films", []):
        for file in material["files"]:
            require(file["format"] == "mp4", "Для плеера требуется MP4")
            film = dict(title=material["title"], size=file["size"])
            if file.get("managed") and file == material["files"][0]:
                film["anchor"] = "material-" + material["id"]
            if material["access"] == "private":
                film["privateFile"] = material["id"] + "/" + file["id"]
            else:
                film["url"] = public_url(file)
            if material_cover(material):
                film["preview"] = material_cover(material, "../../")
            films.append(film)
    return {"data/links.json": links, "data/private-materials.json": sorted(private),
            "data/films.json": films, "data/resources.json": resources(records),
            "backend/src/library-files.json": server}


@contextlib.contextmanager
def write_lock():
    work = PRIVATE_BINDINGS.parent
    work.mkdir(parents=True, exist_ok=True)
    with (work / "migration.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield


def verify_existing(rows, results):
    """Match previously published batches to the catalog without moving objects."""
    files = {f["storage"]["key"]: f for r in published(load()) for f in r["files"] if f.get("storage")}
    for key, size, md5 in rows:
        result = results[key]
        file = files[key]
        digest = file["checksum"]
        require(result["remote_size"] == size == file["size"] and result["remote_md5"] == md5
                and result[digest["algorithm"]] == digest["value"]
                and result["open"] == public_url(file), f"Не совпадает запись каталога для {key}")

def main():
    parser = argparse.ArgumentParser(description="Поиск материалов по метаданным каталога")
    parser.add_argument("--query", default="")
    for field in ("category", "subcategory", "status", "access", "level", "standard", "tag"):
        parser.add_argument("--" + field)
    args = parser.parse_args()
    for material in load():
        if any(value and material[field] != value for field, value in vars(args).items()
               if field in ("category", "subcategory", "status", "access")):
            continue
        if any(value and value not in material[field] for field, value in
               (("levels", args.level), ("standards", args.standard), ("tags", args.tag))):
            continue
        text = " ".join([material["id"], material["title"], material["description"], material["author"] or "", *material["tags"]])
        if args.query.casefold() in text.casefold():
            print(material["id"], material["status"], material["title"], sep="\t")


if __name__ == "__main__":
    main()
