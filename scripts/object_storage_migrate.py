#!/usr/bin/env python3
"""Перенос библиотеки Chineasy из локальных копий и Яндекс Диска.

Запускать в обычном macOS Terminal, после отключения VPN:
    /usr/bin/python3 scripts/object_storage_migrate.py --public-bucket ИМЯ --private-bucket ИМЯ
Укажите точные имена двух существующих бакетов. Профиль AWS CLI по умолчанию: chineasy.

--dry-run проверяет каталог и локальные файлы, без сети и записи в бакеты.
--publish-textbooks ПУТЬ [ПУТЬ ...] копирует выбранные учебники из приватного
бакета в публичный. Используется для файлов с разрешённым публичным доступом.
--finish-library ждёт соединения, сверяет всю библиотеку и завершает перенос.
Отчёт, журнал и ссылки сохраняются в library/.object-storage-migration/.
Для продолжения после обрыва снова запустить ту же команду.
"""

import argparse
import base64
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, replace
from datetime import datetime, timezone
import fcntl
import hashlib
import http.client
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
from unicodedata import normalize
import urllib.error
import urllib.request
from urllib.parse import quote, urlencode
from uuid import uuid4
import zipfile

from generate_pages import disk_links
from yadisk_upload import API, DISK_ROOT, is_disk_url, load_token, ssl_context

SITE = Path(__file__).resolve().parents[1]
OUT = SITE / "library" / ".object-storage-migration"
ENDPOINT = "https://storage.yandexcloud.net"
REGION = "ru-central1"
SITE_ORIGIN = "https://overh3avennn-design.github.io"
FILMS = Path("library/culture/films")
FILMS_DISK = "Культура Китая/Фильмы «Привет, Китай»"
FILMS_URL = "https://yadi.sk/d/me9PgNIJYJZhpQ"
MIMES = {
    ".pdf": "application/pdf",
    ".mp4": "video/mp4",
    ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".mp3": "audio/mpeg",
    ".m4a": "audio/mp4",
    ".wav": "audio/wav",
    ".ogg": "audio/ogg",
    ".flac": "audio/flac",
    ".aac": "audio/aac",
    ".zip": "application/zip",
    ".epub": "application/epub+zip",
}
DENIED = {401, 403}
FATAL_CODES = {"NetworkUnavailable", "Timeout", "NoCredentials", "ProfileNotFound", "AccessDenied", "Forbidden", "403",
               "InvalidAccessKeyId", "SignatureDoesNotMatch", "ExpiredToken", "NoSuchBucket"}
SSL = ssl_context()


class MigrationError(Exception):
    pass


class StorageError(MigrationError):
    def __init__(self, operation, code, bucket=None):
        target = f" для бакета «{bucket}»" if bucket else ""
        super().__init__(f"{operation}{target}: {code}")
        self.operation = operation
        self.code = code
        self.bucket = bucket


@dataclass(frozen=True)
class Material:
    local: str
    source: str
    key: str
    bucket: str
    old_url: str = ""
    title: str = ""


def save_json(path, data):
    temporary = path.with_suffix(".tmp")
    temporary.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    temporary.replace(path)


def now():
    return datetime.now(timezone.utc).isoformat()


def notify(message):
    code = 'on run argv\n display notification (item 1 of argv) with title "Chineasy · Object Storage"\nend run'
    try:
        subprocess.run(["/usr/bin/osascript", "-e", code, message], capture_output=True, timeout=10)
    except (OSError, subprocess.TimeoutExpired):
        pass


def plan():
    layout = json.loads((SITE / "data/yadisk-layout.json").read_text(encoding="utf-8"))
    links = json.loads((SITE / "data/links.json").read_text(encoding="utf-8"))
    links = {path: url for path, url in links.items() if is_disk_url(url)}
    materials = []
    for local, source in sorted(layout.items()):
        file = Path(local)
        section = file.parts[1]
        bucket = "public"
        if section.startswith("hsk-"):
            prefix = f"hsk/{section[4:]}/{file.parts[2]}"
            if file.name.startswith("standard-course-"):
                bucket = "private"
        elif source.startswith("Учебники/"):
            series = next(name for name in ("hanyu-jiaocheng", "practical-course", "rukodelnikova", "spoken-chinese")
                          if file.name.startswith(name))
            prefix, bucket = f"textbooks/{series}", "private"
        elif source.startswith("Материалы/Билеты к экзамену/"):
            prefix, bucket = "exam-tickets", "private"
        elif section == "journals" and source.startswith("Журналы/"):
            prefix = "journals"
        else:
            prefix = {"Грамматика": "grammar", "Материалы к занятиям": "lesson-materials",
                      "Культура Китая": "culture"}.get(source.split("/")[-2])
            if prefix is None:
                raise MigrationError(f"Не определён бакет для {local}")
        materials.append(Material(local, source, f"{prefix}/{file.name.replace('_', '-')}",
                                  bucket, links.get(local, "")))

    koshkin = "koshkin-elementary-grammar.pdf"
    materials.append(Material(f"library/textbooks/{koshkin}", "", f"textbooks/{koshkin}", "private"))

    videos = list((SITE / FILMS).glob("*.mp4"))
    videos += list((SITE.parent / ".film-tools/en").glob("*.mp4"))
    for path in sorted(videos, key=lambda p: p.name):
        number = re.match(r"^(\d+)、", path.name)
        if not number:
            raise MigrationError(f"Не определён номер фильма {path.name}")
        language = "-en" if "на английском" in path.name else ""
        key = f"culture/films/hello-china-{int(number[1]):03d}{language}.mp4"
        materials.append(Material(os.path.relpath(path, SITE), normalize("NFC", f"{FILMS_DISK}/{path.name}"),
                                  key, "public", FILMS_URL, normalize("NFC", path.stem)))

    keys = [item.key for item in materials]
    if len(set(keys)) != len(keys) or any(not re.fullmatch(r"[a-z0-9./-]+", key) for key in keys):
        raise MigrationError("В плане есть повторяющиеся или недопустимые ключи объектов")
    return materials


def digests(path):
    md5, sha = hashlib.md5(), hashlib.sha256()
    size = 0
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            size += len(block)
            md5.update(block)
            sha.update(block)
    return {"size": size, "md5": md5.hexdigest(), "sha256": sha.hexdigest()}


def valid_format(path, extension):
    with path.open("rb") as stream:
        header = stream.read(12)
    if extension == ".pdf":
        return header.startswith(b"%PDF-")
    if extension in (".mp4", ".m4a"):
        return header[4:8] == b"ftyp"
    if extension in (".mp3", ".aac"):
        return header.startswith(b"ID3") or len(header) > 1 and header[0] == 255 and header[1] & 224 == 224
    if extension == ".wav":
        return header.startswith(b"RIFF") and header[8:12] == b"WAVE"
    if extension == ".ogg":
        return header.startswith(b"OggS")
    if extension == ".flac":
        return header.startswith(b"fLaC")
    with zipfile.ZipFile(path) as archive:
        if extension in (".zip", ".epub"):
            return archive.testzip() is None
        part = "ppt/presentation.xml" if extension == ".pptx" else "word/document.xml"
        return part in archive.namelist() and archive.testzip() is None


def inspect(item, path):
    if not valid_format(path, Path(item.key).suffix):
        raise MigrationError("Содержимое файла не соответствует расширению")
    return digests(path)


def disk_request(endpoint, token, *, timeout=10, **params):
    url = f"{API}/{endpoint}?{urlencode(params)}"
    headers = {"Authorization": f"OAuth {token}"} if token else {}
    request = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(request, context=SSL, timeout=timeout) as response:
        return json.load(response)


def disk_catalog(strict=False, request=None):
    request = request or disk_request
    token = load_token()
    if not token:
        if strict:
            raise MigrationError("В профиле проекта отсутствует токен чтения Яндекс Диска")
        return {}, "Токен Яндекс Диска отсутствует. Используются локальные копии."
    files, folders = {}, [DISK_ROOT]
    fields = "_embedded.total," + ",".join(
        f"_embedded.items.{field}" for field in ("path", "type", "size", "md5")
    )

    def listing(path):
        offset, result = 0, []
        while True:
            page = request("resources", token, path=path, limit=1000, offset=offset, fields=fields)["_embedded"]
            entries = page["items"]
            result += entries
            offset += len(entries)
            if offset >= page["total"]:
                return result
            if not entries:
                raise MigrationError("Список файлов Яндекс Диска изменился")

    try:
        with ThreadPoolExecutor(5) as pool:
            while folders:
                children = []
                for entries in pool.map(listing, folders):
                    for entry in entries:
                        if entry["type"] == "dir":
                            children.append(entry["path"])
                        else:
                            relative = normalize("NFC", entry["path"]).removeprefix(DISK_ROOT + "/")
                            files[relative] = entry
                folders = children
    except (OSError, ValueError, KeyError, http.client.HTTPException, MigrationError):
        if strict:
            raise
        return {}, "Не удалось сверить каталог Яндекс Диска. Используются локальные копии."
    return files, ""


def source_file(item, originals, directory):
    path = SITE / item.local
    original = originals.get(item.source)
    local = None
    if path.is_file():
        try:
            local = inspect(item, path)
        except (OSError, zipfile.BadZipFile, MigrationError):
            if not original and not item.old_url:
                raise
    if local and not original:
        return path, local, "local"
    if local and (local["size"], local["md5"]) == (original["size"], original.get("md5")):
        return path, local, "disk-md5"

    fetched = directory / Path(item.key).name
    if original:
        download = disk_request("resources/download", load_token(), path=original["path"])
    elif item.old_url and not item.title:
        download = disk_request("public/resources/download", "", public_key=item.old_url)
    else:
        raise MigrationError("Исходный файл отсутствует или недоступен")
    if not download["href"].startswith("https://"):
        raise MigrationError("Яндекс Диск не вернул HTTPS-ссылку на исходник")
    with urllib.request.urlopen(download["href"], context=SSL, timeout=30) as response, fetched.open("wb") as stream:
        shutil.copyfileobj(response, stream)
    downloaded = inspect(item, fetched)
    if original and (downloaded["size"] != original["size"] or
                     original.get("md5") and downloaded["md5"] != original["md5"]):
        raise MigrationError("Размер или MD5 скачанного оригинала не совпадает с Яндекс Диском")
    return fetched, downloaded, "disk-md5" if original and original.get("md5") else "disk-download"


class Storage:
    def __init__(self, profile, timeout=8, read_timeout=45, attempts=3):
        self.command = ["aws", "--profile", profile, "--region", REGION, "--endpoint-url", ENDPOINT,
                        "--output", "json", "--cli-connect-timeout", str(timeout),
                        "--cli-read-timeout", str(read_timeout), "s3api"]
        self.env = dict(os.environ, AWS_PAGER="", AWS_MAX_ATTEMPTS=str(attempts),
                        AWS_REQUEST_CHECKSUM_CALCULATION="when_required")

    def call(self, operation, *args):
        bucket = args[args.index("--bucket") + 1] if "--bucket" in args else None
        try:
            result = subprocess.run(self.command + [operation, *args], env=self.env, stdout=subprocess.PIPE,
                                    stderr=subprocess.PIPE, text=True,
                                    timeout=900 if operation == "put-object" else 240, check=False)
        except subprocess.TimeoutExpired:
            raise StorageError(operation, "Timeout", bucket) from None
        if result.returncode:
            code = re.search(r"An error occurred \(([A-Za-z0-9.]+)\)", result.stderr)
            if code:
                raise StorageError(operation, code[1], bucket)
            if re.search(r"timeout|Could not connect|SSL validation failed", result.stderr, re.IGNORECASE):
                raise StorageError(operation, "NetworkUnavailable", bucket)
            if "config profile" in result.stderr.lower() and "could not be found" in result.stderr.lower():
                raise StorageError(operation, "ProfileNotFound", bucket)
            if "credentials" in result.stderr.lower():
                raise StorageError(operation, "NoCredentials", bucket)
            raise StorageError(operation, f"AWS CLI exit {result.returncode}", bucket)
        return json.loads(result.stdout) if result.stdout.strip() else {}

    def list(self, bucket):
        entries = self.call("list-objects-v2", "--bucket", bucket).get("Contents", [])
        return {entry["Key"]: entry for entry in entries}


def bucket_names(args):
    buckets = {"public": args.public_bucket, "private": args.private_bucket}
    for kind, name in buckets.items():
        if not name or not re.fullmatch(r"[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]", name):
            raise MigrationError(f"Укажите точное имя существующего бакета в --{kind}-bucket")
    if buckets["private"] == buckets["public"]:
        raise MigrationError("Публичный и приватный бакеты должны различаться")
    return buckets


def object_url(bucket, key):
    return f"{ENDPOINT}/{bucket}/{quote(key)}"


def anonymous(url, origin=None):
    headers = {"Range": "bytes=0-15"}
    if origin:
        headers["Origin"] = origin
    request = urllib.request.Request(url, headers=headers)
    try:
        with urllib.request.urlopen(request, context=SSL, timeout=12) as result:
            return result.status, result.headers
    except urllib.error.HTTPError as error:
        with error:
            return error.code, error.headers


def access_probe(storage, bucket, directory, public):
    probe = directory / "access-probe"
    probe.write_bytes(b"Chineasy access probe\n")
    prefix = "grammar" if public else "textbooks"
    key = f"{prefix}/.chineasy-access-check-{uuid4().hex}"
    created = storage.call("put-object", "--bucket", bucket, "--key", key, "--body", str(probe),
                           "--if-none-match", "*", "--content-type", "text/plain")
    try:
        status = anonymous(object_url(bucket, key))[0]
        if public and status not in (200, 206):
            raise MigrationError(f"Публичный бакет не отдал проверочный объект без авторизации (HTTP {status})")
        if not public and status not in DENIED:
            raise MigrationError("Приватный бакет разрешает анонимное чтение проверочного объекта")
    finally:
        version = ["--version-id", created["VersionId"]] if created.get("VersionId") else []
        storage.call("delete-object", "--bucket", bucket, "--key", key, *version)


def private_preflight(storage, bucket, objects, directory):
    warnings = []
    if anonymous(f"{ENDPOINT}/{bucket}?list-type=2&max-keys=1")[0] not in DENIED:
        raise MigrationError("Приватный бакет разрешает анонимное чтение списка объектов")
    acl = storage.call("get-bucket-acl", "--bucket", bucket)
    for grant in acl.get("Grants", []):
        uri = grant.get("Grantee", {}).get("URI", "")
        if uri.endswith(("/AllUsers", "/AuthenticatedUsers")):
            raise MigrationError("ACL приватного бакета содержит группу с широким доступом")
    try:
        policy = json.loads(storage.call("get-bucket-policy", "--bucket", bucket)["Policy"])
    except StorageError as error:
        if error.code in ("AccessDenied", "403"):
            warnings.append("AWS-профиль не может прочитать политику приватного бакета. "
                            "Проверяется фактический доступ без авторизации.")
        elif error.code not in ("NoSuchBucketPolicy", "404"):
            raise
    else:
        rules = policy["Statement"]
        for rule in rules if isinstance(rules, list) else [rules]:
            principal = rule.get("Principal")
            identifiers = principal.values() if isinstance(principal, dict) else [principal]
            broad = any(value == "*" or isinstance(value, list) and "*" in value for value in identifiers)
            if rule.get("Effect") == "Allow" and (broad or "NotPrincipal" in rule):
                raise MigrationError("Политика приватного бакета содержит разрешение для широкой группы")

    if objects:
        key = next(iter(objects))
        if anonymous(object_url(bucket, key))[0] not in DENIED:
            raise MigrationError("Объект приватного бакета читается анонимно")
    access_probe(storage, bucket, directory, public=False)
    return warnings


def check_bytes(storage, bucket, key, meta, expected, directory):
    size = meta.get("ContentLength", meta.get("Size"))
    etag = meta.get("ETag", "").strip('"')
    if size != expected["size"]:
        return False
    if re.fullmatch(r"[a-f\d]{32}", etag):
        return etag == expected["md5"]
    # ETag составной загрузки не равен MD5 файла.
    destination = directory / "remote-check"
    try:
        storage.call("get-object", "--bucket", bucket, "--key", key, str(destination))
        return digests(destination)["sha256"] == expected["sha256"]
    finally:
        destination.unlink(missing_ok=True)


def public_delivery(url, metadata, size, mime, mode, name):
    def match(status, headers, disposition):
        return (status == 206 and headers.get("Content-Range", "").endswith(f"/{size}")
                and headers.get_content_type() == mime
                and headers.get("Content-Disposition", "").split(";", 1)[0].lower() == disposition
                and headers.get("ETag") == metadata.get("ETag"))

    if not match(*anonymous(url), mode):
        raise MigrationError("Анонимное чтение не подтвердило размер, ETag или HTTP-заголовки")
    if mode != "inline" or mime == "video/mp4":
        return {"open": url, "download": url, "download_method": "url"}
    attachment = "attachment; filename=" + name
    download = url + "?" + urlencode({"response-content-disposition": attachment})
    if match(*anonymous(download), "attachment"):
        return {"open": url, "download": download, "download_method": "url"}
    status, headers = anonymous(url, SITE_ORIGIN)
    if match(status, headers, "inline") and headers.get("Access-Control-Allow-Origin") in ("*", SITE_ORIGIN):
        return {"open": url, "download": url, "download_method": "cors"}
    return {"open": url, "download": None, "download_method": None}


def private_source_file(storage, bucket, item, directory):
    metadata = storage.call("head-object", "--bucket", bucket, "--key", item.key)
    if anonymous(object_url(bucket, item.key))[0] not in DENIED:
        raise MigrationError("Внимание: исходный объект читается без авторизации")
    local = SITE / item.local
    expected_sha = metadata.get("Metadata", {}).get("sha256")

    def verified(path):
        try:
            expected = inspect(item, path)
        except (OSError, zipfile.BadZipFile, MigrationError):
            return None
        if expected_sha and expected["sha256"] != expected_sha:
            return None
        if check_bytes(storage, bucket, item.key, metadata, expected, directory):
            return expected
        return None

    if local.is_file():
        expected = verified(local)
        if expected:
            return local, expected, "private-bucket"
    fetched = directory / Path(item.key).name
    storage.call("get-object", "--bucket", bucket, "--key", item.key, str(fetched))
    expected = verified(fetched)
    if not expected:
        raise MigrationError("Копия из приватного бакета не прошла проверку размера и контрольной суммы")
    return fetched, expected, "private-bucket"


def transfer(storage, buckets, objects, by_size, item, originals, directory, from_private=False, *, reuse_only=False):
    if from_private:
        path, expected, source_check = private_source_file(storage, buckets["private"], item, directory)
    else:
        path, expected, source_check = source_file(item, originals, directory)
    bucket = buckets[item.bucket]
    key = item.key
    metadata = objects[item.bucket].get(key)
    existing_mirror = (item.bucket == "private"
                       and disk_links().get(item.local) == object_url(buckets["public"], key))
    for kind, other_key in by_size.get(expected["size"], []):
        if (kind, other_key) == (item.bucket, key):
            continue
        if other_key == key and (from_private and kind == "private" or existing_mirror and kind == "public"):
            continue
        if check_bytes(storage, buckets[kind], other_key, objects[kind][other_key], expected, directory):
            raise MigrationError(f"Дубликат в бакете {kind}: {other_key}")
    ext = Path(key).suffix
    mime = MIMES[ext]
    mode = "inline" if ext in (".pdf", ".mp4") or mime.startswith("audio/") else "attachment"
    name = Path(key).name
    disposition = f'{mode}; filename="{name}"'

    if metadata:
        metadata = storage.call("head-object", "--bucket", bucket, "--key", key)
        if not check_bytes(storage, bucket, key, metadata, expected, directory):
            raise MigrationError("У существующего объекта с этим ключом другое содержимое")
    state = "already_verified"
    if not metadata or metadata.get("ContentType") != mime or metadata.get("ContentDisposition") != disposition:
        if metadata and reuse_only:
            raise MigrationError("Содержимое найдено, но HTTP-заголовки отличаются. Проверьте метаданные объекта.")
        condition = ["--if-match", metadata["ETag"]] if metadata else ["--if-none-match", "*"]
        user_metadata = dict(metadata.get("Metadata", {}) if metadata else {}, sha256=expected["sha256"])
        state = "metadata_updated" if metadata else "uploaded"
        try:
            storage.call("put-object", "--bucket", bucket, "--key", key, "--body", str(path),
                         *condition, "--content-md5", base64.b64encode(bytes.fromhex(expected["md5"])).decode(),
                         "--content-type", mime, "--content-disposition", disposition,
                         "--metadata", json.dumps(user_metadata))
        except StorageError as error:
            if error.code not in ("409", "412", "Conflict", "ConditionalRequestConflict", "PreconditionFailed"):
                raise
            state = "already_verified"
        metadata = storage.call("head-object", "--bucket", bucket, "--key", key)

    if not check_bytes(storage, bucket, key, metadata, expected, directory):
        raise MigrationError("Сохранённый объект не прошёл проверку размера и контрольной суммы")
    if (metadata.get("ContentType"), metadata.get("ContentDisposition")) != (mime, disposition):
        raise MigrationError("Сохранённый объект имеет другие HTTP-заголовки")
    objects[item.bucket][key] = metadata
    if (item.bucket, key) not in by_size.setdefault(expected["size"], []):
        by_size[expected["size"]].append((item.bucket, key))

    result = dict(expected, status=state, source_check=source_check)
    url = object_url(bucket, key)
    if item.bucket == "private":
        if anonymous(url)[0] not in DENIED:
            raise MigrationError("Внимание: объект приватного бакета читается без авторизации")
    else:
        result.update(public_delivery(url, metadata, expected["size"], mime, mode, name))
    return result


def error_text(error):
    if isinstance(error, urllib.error.HTTPError):
        return f"HTTP {error.code}"
    if isinstance(error, urllib.error.URLError):
        return f"Ошибка подключения ({type(error.reason).__name__})"
    if isinstance(error, MigrationError):
        return str(error)
    return type(error).__name__


def dry_run(materials, output=None):
    output = output or OUT
    entries = []
    for item in materials:
        try:
            data = inspect(item, SITE / item.local)
        except (OSError, zipfile.BadZipFile, MigrationError) as error:
            data = {"error": error_text(error)}
        entries.append(dict(vars(item), **data))
    save_json(output / "inventory.json", entries)
    for bucket in ("public", "private"):
        selected = [entry for entry in entries if entry["bucket"] == bucket]
        print(f"{bucket}: {len(selected)} файлов, {sum(entry.get('size', 0) for entry in selected)} байт")
    errors = [entry for entry in entries if "error" in entry]
    counts = Counter(entry["sha256"] for entry in entries if "sha256" in entry)
    duplicates = sum(count - 1 for count in counts.values())
    for entry in errors:
        print(f"{entry['local']}: {entry['error']}")
    print(f"Всего: {len(entries)}. Ошибок: {len(errors)}. Повторяющихся копий: {duplicates}.")
    print(f"Инвентарь: {output / 'inventory.json'}")
    return int(bool(errors or duplicates))


def publish_report(report, expected, output):
    results = report["results"]
    counts = Counter(entry["status"] for entry in results)
    critical_errors = int("critical_error" in report)
    failed = counts["failed"] + int(critical_errors and not report.get("critical_object"))
    report["summary"] = {
        "planned": len(expected), "processed": len(results), "status_counts": counts,
        "verified": sum(counts[status] for status in ("uploaded", "metadata_updated", "already_verified")),
        "failed": failed,
        "object_errors": counts["failed"],
        "critical_errors": critical_errors,
        "public_without_download": sum(bool(entry.get("open")) and not entry.get("download") for entry in results),
        "source_checks": Counter(entry["source_check"] for entry in results if "source_check" in entry),
    }
    ready = {entry["local"]: {k: entry[k] for k in ("old_url", "open", "download", "download_method", "title", "size")}
             for entry in results if entry.get("download")}
    save_json(output / "links.json", ready)
    save_json(output / "report.json", report)


def run(args, materials, output=None, from_private=False):
    output = output or OUT
    run_id = uuid4().hex
    report = {"run_id": run_id, "started": now(), "state": "running", "results": [], "warnings": []}
    report["storage"] = {"profile": args.profile, "endpoint": ENDPOINT, "region": REGION}
    by_size = {}
    storage = Storage(args.profile)
    notify("Начат перенос материалов. Проверяю доступ к бакетам.")
    journal = (output / "migration.jsonl").open("a", encoding="utf-8", buffering=1)

    def log(event, **details):
        print(json.dumps(dict(time=now(), run_id=run_id, event=event, **details), ensure_ascii=False), file=journal)

    try:
        log("start", planned=len(materials), **report["storage"])
        buckets = bucket_names(args)
        report["buckets"] = buckets
        objects = {}
        for kind, bucket in buckets.items():
            storage.call("head-bucket", "--bucket", bucket)
            objects[kind] = storage.list(bucket)
            log("bucket_checked", kind=kind, bucket=bucket, objects=len(objects[kind]))
        report["before"] = {kind: len(index) for kind, index in objects.items()}
        log("bucket_preflight", buckets=buckets, counts=report["before"])
        for kind, index in objects.items():
            for key, entry in index.items():
                by_size.setdefault(entry["Size"], []).append((kind, key))

        with tempfile.TemporaryDirectory(dir=output) as directory:
            directory = Path(directory)
            warnings = private_preflight(storage, buckets["private"], objects["private"], directory)
            access_probe(storage, buckets["public"], directory, public=True)
            log("access_verified")
            originals, warning = ({}, "") if from_private else disk_catalog()
            if warning:
                warnings.append(warning)
            report["warnings"].extend(warnings)
            for message in warnings:
                print(message, flush=True)
                log("warning", message=message)
            known = {item.source for item in materials if item.source}
            report["disk_files"] = len(originals) if originals else None
            report["disk_unmapped"] = sorted(originals.keys() - known)
            report["disk_missing"] = sorted(known - originals.keys()) if originals else None
            for number, item in enumerate(materials, 1):
                entry = dict(vars(item))
                try:
                    entry.update(transfer(storage, buckets, objects, by_size, item, originals,
                                          directory, from_private=from_private))
                except (OSError, ValueError, KeyError, zipfile.BadZipFile, http.client.HTTPException,
                        MigrationError) as error:
                    entry.update(status="failed", error=error_text(error))
                    if isinstance(error, StorageError):
                        entry["storage_code"] = error.code
                report["results"].append(entry)
                log("object", **entry)
                publish_report(report, materials, output)
                print(f"[{number}/{len(materials)}] {item.bucket}/{item.key}: "
                      f"{entry.get('error', entry['status'])}", flush=True)
                if entry.get("error", "").startswith("Внимание:"):
                    report["critical_object"] = item.key
                    raise MigrationError(entry["error"])
                if entry.get("storage_code") in FATAL_CODES:
                    report["critical_object"] = item.key
                    raise MigrationError(f"Операция с бакетом остановлена ({entry['error']}). Проверьте сеть и права.")

        report["after"] = {kind: len(storage.list(bucket)) for kind, bucket in buckets.items()}
        report["state"] = "finished"
    except (OSError, ValueError, KeyError, http.client.HTTPException, MigrationError, KeyboardInterrupt) as error:
        report.update(state="interrupted", critical_error=error_text(error))
        details = {}
        if isinstance(error, StorageError):
            details = {"operation": error.operation, "bucket": error.bucket, "code": error.code}
            report["critical_storage_error"] = details
        log("critical", message=report["critical_error"], **details)
        print(f"Перенос остановлен: {report['critical_error']}", file=sys.stderr, flush=True)
        notify(f"Нужно вмешательство: {report['critical_error']}")
    finally:
        report["finished"] = now()
        publish_report(report, materials, output)
        log("finish", state=report["state"], **report["summary"])
        journal.close()
    summary = report["summary"]
    total, failed = summary["verified"], summary["failed"]
    print(f"Проверено: {total}. Ошибок: {failed}. Отчёт: {output / 'report.json'}", flush=True)
    if report["state"] == "finished":
        notify(f"Перенос завершён. Успешно: {total}, ошибок: {failed}. Можно снова включить VPN.")
    return int(report["state"] != "finished" or failed > 0)


def select_public_textbooks(materials, paths):
    books = {item.local: item for item in materials if item.bucket == "private"
             and item.key.startswith(("textbooks/", "hsk/")) and item.key.endswith(".pdf")}
    selected = []
    for path in dict.fromkeys(paths):
        item = books.get(path)
        if not item:
            raise MigrationError(f"Файл отсутствует в списке учебников: {path}")
        selected.append(replace(item, bucket="public"))
    return selected


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--dry-run", action="store_true", help="проверить локальные файлы без сети")
    parser.add_argument("--profile", default="chineasy", help="существующий профиль AWS CLI")
    parser.add_argument("--public-bucket", help="точное имя публичного бакета")
    parser.add_argument("--private-bucket", help="точное имя приватного бакета")
    parser.add_argument("--publish-textbooks", nargs="+", metavar="ПУТЬ",
                        help="скопировать в публичный бакет только перечисленные PDF из приватного бакета")
    parser.add_argument("--finish-library", action="store_true", help="дождаться сети и сверить всю библиотеку")
    parser.add_argument("--video-probe", type=Path, help="локальная программа пробного воспроизведения видео")
    args = parser.parse_args()
    if args.finish_library and args.publish_textbooks:
        parser.error("--finish-library и --publish-textbooks запускаются отдельно")
    OUT.mkdir(mode=0o700, parents=True, exist_ok=True)
    try:
        with (OUT / "migration.lock").open("a", encoding="utf-8") as lock:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                raise MigrationError("Другой экземпляр переноса уже работает") from None
            if args.finish_library:
                # Передаём этот модуль с уже захваченной блокировкой.
                from object_storage_finish import finish
                return finish(sys.modules[__name__], args)
            materials = plan()
            output = OUT
            from_private = bool(args.publish_textbooks)
            if from_private:
                materials = select_public_textbooks(materials, args.publish_textbooks)
                output = OUT / "public-textbooks"
                output.mkdir(mode=0o700, exist_ok=True)
            return dry_run(materials, output) if args.dry_run else run(args, materials, output, from_private)
    except (OSError, ValueError, KeyError, MigrationError) as error:
        message = error_text(error)
        print(f"Перенос не запущен: {message}", file=sys.stderr)
        if not args.dry_run:
            notify(f"Нужно вмешательство: {message}")
        return 1


if __name__ == "__main__":
    sys.exit(main())
