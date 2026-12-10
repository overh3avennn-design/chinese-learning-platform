"""Prepare and resume a catalog upload. Queue and progress are local (ignored by Git)."""
import argparse
from collections import defaultdict
from datetime import date
import json
from pathlib import Path
import tempfile
import time
from uuid import uuid4

import generate_pages
import library_catalog as catalog
import object_storage_migrate as storage
from object_storage_finish import transient
from resume_new1 import BUCKETS, wait


def read(path):
    return json.loads(path.read_text(encoding="utf-8"))


def record(records, mid):
    return next((r for r in records if r["id"] == mid), None)


def prepare(mid, work):
    material = record(catalog.load(), mid)
    catalog.require(material and material["status"] == "draft" and material["files"],
                    "Требуется черновик с файлами")
    path = work / "queue.json"
    old = read(path) if path.exists() else {}
    previous_keys = {row["file"]: row["key"] for row in old.get("rows", [])} if (
        old.get("material", {}).get("access") == material["access"]) else {}
    rows = []
    for file in material["files"]:
        key = file.get("storage", {}).get("key", f"materials/{mid}/{file['id']}.{file['format']}")
        if material["access"] == "private":
            key = previous_keys.get(file["id"], f"materials/{uuid4().hex}.{file['format']}")
        item = storage.Material(file["path"], "", key, material["access"])
        catalog.require(Path(key).suffix in storage.MIMES and Path(key).suffix == "." + file["format"],
                        "Неподдерживаемый тип файла")
        digest = storage.inspect(item, catalog.ROOT / item.local)
        rows.append(dict(file=file["id"], key=key, **digest))
    storage.save_json(work / "queue.json", dict(material=material, rows=rows))


def publish(queue, results):
    document = read(catalog.CATALOG)
    current = record(document["materials"], queue["material"]["id"])
    catalog.require(current == queue["material"], "Черновик изменился, подготовьте очередь заново")
    bindings = read(catalog.PRIVATE_BINDINGS) if catalog.PRIVATE_BINDINGS.exists() else {}
    for file, row in zip(current["files"], queue["rows"], strict=True):
        result = results[row["file"]]
        catalog.require(file["id"] == row["file"] and
                        all(result[k] == row[k] for k in ("size", "md5", "sha256")),
                        "Содержимое объекта не совпадает с очередью")
        location = dict(bucket=BUCKETS[current["access"]], key=row["key"])
        if current["access"] == "public":
            catalog.require(result["open"] == storage.object_url(location["bucket"], row["key"]),
                            "Проверена другая ссылка")
            catalog.require(result.get("download_method") == "url"
                            and result.get("download") == generate_pages.remote_download_href(result["open"]),
                            "Не подтверждена ссылка скачивания")
            file["storage"] = location
        else:
            bindings[current["id"] + "/" + file["id"]] = location
        file.update(size=result["size"], checksum=dict(algorithm="sha256", value=result["sha256"]))
    current.update(status="published", updated=date.today().isoformat())
    catalog.validate(document)
    if current["access"] == "private":
        storage.save_json(catalog.PRIVATE_BINDINGS, bindings)
    storage.save_json(catalog.CATALOG, document)


def run(mid, work):
    queue = read(work / "queue.json")
    material = queue["material"]
    current = record(catalog.load(), mid)
    catalog.require(material["id"] == mid and current, "Очередь относится к другому материалу")
    if current["status"] == "published":
        expected = {row["file"]: (row["size"], row["sha256"]) for row in queue["rows"]}
        actual = {f["id"]: (f["size"], f["checksum"]["value"]) for f in current["files"]}
        catalog.require(actual == expected and current["access"] == material["access"],
                        "Опубликован другой набор файлов")
        generate_pages.main([])
        return
    catalog.require(current == material, "Черновик изменился, подготовьте очередь заново")
    access = material["access"]
    results = {}
    while True:
        wait(print)
        try:
            s3 = storage.Storage("chineasy")
            objects = {kind: s3.list(bucket) for kind, bucket in BUCKETS.items()}
            sizes = defaultdict(list)
            for kind, entries in objects.items():
                for key, meta in entries.items():
                    sizes[meta["Size"]].append((kind, key))
            with tempfile.TemporaryDirectory() as directory:
                temp = Path(directory)
                if access == "private":
                    storage.access_probe(s3, BUCKETS[access], temp, public=False)
                for file, row in zip(material["files"], queue["rows"], strict=True):
                    item = storage.Material(file["path"], "", row["key"], access)
                    expected = storage.inspect(item, catalog.ROOT / item.local)
                    catalog.require(all(row[k] == v for k,v in expected.items()), "Локальный файл изменился")
                    result = storage.transfer(s3, BUCKETS, objects, sizes, item, {}, temp, reuse_only=True)
                    results[file["id"]] = result
                    storage.save_json(work / "progress.json", results)
            publish(queue, results)
            break
        except Exception as error:
            if not transient(error):
                raise
            time.sleep(5)
    generate_pages.main([])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=["prepare", "run"])
    parser.add_argument("id")
    args = parser.parse_args()
    catalog.require(catalog.ID.fullmatch(args.id), "Некорректный ID")
    work = storage.OUT / "catalog" / args.id
    work.mkdir(parents=True, exist_ok=True)
    with catalog.write_lock():
        (prepare if args.command == "prepare" else run)(args.id, work)


if __name__ == "__main__":
    main()
