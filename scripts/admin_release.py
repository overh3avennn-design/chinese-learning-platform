"""Apply a confirmed manifest in the isolated Actions checkout."""
import argparse
import hashlib
import json
import os
import subprocess
from pathlib import Path
from urllib import request

import library_catalog as catalog

FIELDS = {"bookType", "title", "description", "author", "category", "subcategory", "url", "cover", "status", "placements", "audience", "files","access","levels","standards","tags","source","badge","language","coverAsset"}


def edit_page(page, before, after):
    for location, value in after.items():
        parts = location.split(".")
        if parts[-1] not in {"title", "description", "author", "lead", "intro", "crumb", "tag", "meta", "note"}:
            raise ValueError("Поле страницы закрыто для редактирования")
        parent = page
        for part in parts[:-1]:
            parent = parent[int(part)] if isinstance(parent, list) else parent[part]
        if parent[parts[-1]] != before[location] or not isinstance(value, str) or len(value) > 4000:
            raise ValueError("Конфликт версии страницы")
        parent[parts[-1]] = value


def edit_deck(root, change):
    from re import fullmatch, search
    deck_id = change["id"].removeprefix("deck:")
    if not fullmatch(r"[a-zA-Z0-9_-]+", deck_id):
        raise ValueError("Недопустимый ID колоды")
    folder = root / "flashcards/decks"
    index = folder / "index.js"
    index_text = index.read_text()
    match = search(r"window\.DECK_FILES\s*=\s*(\[[^\]]*\])", index_text)
    names = json.loads(match[1])
    path = folder / (deck_id + ".js")
    if change.get("create"):
        if path.exists() or path.name in names:
            raise ValueError("Файл колоды уже существует")
        value = change["after"].copy()
        value["id"] = deck_id
    else:
        for name in names:
            if not fullmatch(r"[a-zA-Z0-9_-]+(?:\.js)?", name):
                raise ValueError("Недопустимое имя файла")
            path = folder / (name if name.endswith(".js") else name + ".js")
            text = path.read_text().strip()
            data = search(r"(?:^|\n)addDeck\(([\s\S]*)\);?$", text)
            if data:
                value = json.loads(data[1])
                if value.get("id") == deck_id:
                    break
        else:
            raise ValueError("Колода отсутствует")
        if any(value.get(k) != v for k, v in change["before"].items()):
            raise ValueError("Колода изменилась")
        value.update(change["after"])
    if set(value) - {"id","title","words"} or not value.get("words") or not value.get("title"):
        raise ValueError("Не заполнена официальная колода")
    for word in value["words"]:
        if set(word) - {"hanzi","pinyin","translation"} or not word.get("hanzi"):
            raise ValueError("Некорректная карточка")
    path.write_text("addDeck(" + json.dumps(value, ensure_ascii=True, indent=2) + ");\n")
    if change.get("create"):
        names.append(path.name)
        index.write_text(index_text[:match.start(1)] + json.dumps(names, indent=2) + index_text[match.end(1):])


def check_attachments(files,old,access):
    import re
    previous = {f["id"]: f for f in old}
    for f in files:
        if f["id"] in previous:
            if f != previous[f["id"]]:
                raise ValueError("Содержимое или путь существующего вложения изменились")
            continue
        sha = f["checksum"]["value"]
        if not f.get("managed") or f["checksum"]["algorithm"]!="sha256" or not re.fullmatch(r"[a-f0-9]{64}",sha):
            raise ValueError("Вложение не прошло облачную проверку")
        if f["format"] not in {"pdf","mp3","mp4","docx","pptx","jpg","jpeg","png"}:
            raise ValueError("Формат закрыт")
        if access=="public" and f.get("storage")!={"bucket":"chineasy-public","key":"catalog/"+sha+"."+f["format"]}:
            raise ValueError("Неизвестный публичный объект")
        if access=="private" and f.get("storage"):
            raise ValueError("Закрытая привязка попала в Git")


def apply_manifest(document_path, manifest):
    original = document_path.read_bytes()
    if hashlib.sha256(original).hexdigest() != manifest["catalogVersion"]:
        raise ValueError("Каталог изменился после предпросмотра")
    document = json.loads(original)
    by_id = {r["id"]: r for r in document["materials"]}
    seen = set()
    for change in manifest["changes"]:
        key, before, after = change["id"], change["before"], change["after"]
        if key in seen or not after:
            raise ValueError("Недопустимая операция")
        seen.add(key)
        if key.startswith("deck:"):
            edit_deck(document_path.parent.parent, change)
            continue
        if key.startswith("page:"):
            edit_page(document["textbookPages"][key[5:]], before, after)
            continue
        if change.get("create"):
            if key in by_id or key != after["id"] or after["access"] not in {"public","private"}:
                raise ValueError("Недопустимое создание материала")
            check_attachments(after.get("files",[]),[],after["access"])
            document["materials"].append(after)
            continue
        if set(after) - FIELDS or set(before) != set(after):
            raise ValueError("Недопустимая операция")
        record = by_id[key]
        if "files" in after:
            check_attachments(after["files"],record["files"],after.get("access",record["access"]))
        if "access" in after and after["access"] != record["access"] and record["files"]:
            raise ValueError("Смена доступа требует проверки прежних URL")
        for field, value in after.items():
            if record.get(field) != before[field]:
                raise ValueError("Конфликт версий")
            if field not in {"placements","files","levels","standards","tags","coverAsset"} and value is not None and (not isinstance(value, str) or len(value) > 12000 or "<" in value or ">" in value):
                raise ValueError("Недопустимое значение поля")
        record.update(after)
    catalog.validate(document)
    document_path.write_text(json.dumps(document, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def job(step):
    url = os.environ["ACTIONS_ID_TOKEN_REQUEST_URL"] + "&audience=chineasy-release-v1"
    token_request = request.Request(url, headers={"Authorization": "Bearer " + os.environ["ACTIONS_ID_TOKEN_REQUEST_TOKEN"]})
    with request.urlopen(token_request, timeout=10) as res:
        token = json.load(res)["value"]
    payload = {"id": os.environ["RELEASE_ID"], "oidc": token, "step": step}
    if step == "review":
        payload["candidate"] = subprocess.check_output(["git","rev-parse","HEAD"],text=True).strip()
    data = json.dumps(payload).encode()
    api = request.Request("https://functions.yandexcloud.net/d4e5l7ms6jgosooeo1be?r=/internal/release", data=data,
                          headers={"Content-Type": "application/json"})
    with request.urlopen(api, timeout=20) as res:
        return json.load(res)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("step", choices=["build", "review", "failed"])
    args = parser.parse_args()
    result = job(args.step)
    if args.step == "build":
        if result["base"] != os.environ["GITHUB_SHA"]:
            raise ValueError("main изменился, требуется новый предпросмотр")
        apply_manifest(Path("_catalog/materials.json"), result["manifest"])
