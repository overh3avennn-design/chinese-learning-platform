"""Apply a confirmed manifest in the isolated Actions checkout."""
import argparse
import hashlib
import json
import os
from pathlib import Path
from urllib import request

import library_catalog as catalog

FIELDS = {"title", "description", "author", "category", "subcategory"}


def apply_manifest(document_path, manifest):
    original = document_path.read_bytes()
    if hashlib.sha256(original).hexdigest() != manifest["catalogVersion"]:
        raise ValueError("Каталог изменился после предпросмотра")
    document = json.loads(original)
    by_id = {r["id"]: r for r in document["materials"]}
    seen = set()
    for change in manifest["changes"]:
        key, before, after = change["id"], change["before"], change["after"]
        if key in seen or not after or set(after) - FIELDS or set(before) != set(after):
            raise ValueError("Недопустимая операция")
        seen.add(key)
        record = by_id[key]
        for field, value in after.items():
            if record.get(field) != before[field]:
                raise ValueError("Конфликт версий")
            if value is not None and (not isinstance(value, str) or len(value) > 12000 or "<" in value or ">" in value):
                raise ValueError("Недопустимое значение поля")
        record.update(after)
    catalog.validate(document)
    document_path.write_text(json.dumps(document, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def job(step):
    url = os.environ["ACTIONS_ID_TOKEN_REQUEST_URL"] + "&audience=chineasy-release-v1"
    token_request = request.Request(url, headers={"Authorization": "Bearer " + os.environ["ACTIONS_ID_TOKEN_REQUEST_TOKEN"]})
    with request.urlopen(token_request, timeout=10) as res:
        token = json.load(res)["value"]
    data = json.dumps({"id": os.environ["RELEASE_ID"], "oidc": token, "step": step}).encode()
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
