"""Итоговая сверка и дозагрузка библиотеки Chineasy для object_storage_migrate.py."""

from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
import hashlib
import http.client
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import time
from unicodedata import normalize
from urllib.error import HTTPError, URLError
from urllib.parse import quote

from yadisk_upload import is_disk_url

KOSHKIN = "library/textbooks/koshkin-elementary-grammar.pdf"
KOSHKIN_SOURCE = "Учебники/Кошкин А. П. — Элементарная грамматика китайского языка.pdf"
TRANSIENT = {"NetworkUnavailable", "Timeout", "SlowDown", "RequestTimeout", "InternalError",
             "ServiceUnavailable", "Throttling", "408", "429", "500", "502", "503", "504"}
VERIFIED = {"uploaded", "metadata_updated", "already_verified"}


def transient(error):
    # HTTPError наследуется от URLError. Отказы в доступе обрабатываются отдельно.
    if isinstance(error, HTTPError):
        return error.code in (408, 429) or 500 <= error.code < 600
    if hasattr(error, "code"):
        return error.code in TRANSIENT
    return isinstance(error, (URLError, TimeoutError, ConnectionError, http.client.HTTPException))


def retry(call, *args, **kwargs):
    for attempt in range(4):
        try:
            return call(*args, **kwargs)
        except Exception as error:
            if attempt == 3 or not transient(error):
                raise
            time.sleep(5)


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def textbook(entry):
    return entry["key"].startswith(("textbooks/", "hsk/"))


def approved_mirror(entry, links, public_bucket):
    if entry["bucket"] != "private" or not textbook(entry):
        return False
    address = links.get(entry["local"])
    public = f"https://storage.yandexcloud.net/{public_bucket}/{quote(entry['key'])}"
    return address == public or (is_disk_url(entry.get("old_url")) and is_disk_url(address))


def extra_key(source, md5):
    file = Path(source)
    stem = normalize("NFKD", file.stem).encode("ascii", "ignore").decode().lower()
    stem = re.sub(r"[^a-z0-9]+", "-", stem).strip("-") or "material"
    suffix = hashlib.sha256(f"{source}:{md5}".encode()).hexdigest()[:12]
    return f"textbooks/supplementary/{stem[:60]}-{suffix}{file.suffix.lower()}"


class LibraryAudit:
    def __init__(self, m, args):
        self.m = m
        self.args = args
        self.output = m.OUT / "final-library"
        self.output.mkdir(mode=0o700, exist_ok=True)
        self.baseline = read_json(m.OUT / "report.json")
        self.site_links = read_json(m.SITE / "data/links.json")
        self.buckets = m.bucket_names(args)
        if self.baseline.get("buckets") != self.buckets:
            raise m.MigrationError("Имена бакетов не совпадают с отчётом исходного переноса")
        self.initial = self.baseline["results"]
        if self.baseline["state"] != "finished" or not all(row["status"] in VERIFIED for row in self.initial):
            raise m.MigrationError("Нужен успешный отчёт исходного переноса")
        self.storage = m.Storage(args.profile)
        self.report = {"pid": os.getpid(), "started": m.now(), "state": "starting",
                       "buckets": self.buckets, "baseline_files": len(self.initial),
                       "source_files": [], "objects": [], "failures": [], "playback": []}
        self.links = {}

    def record(self, message):
        print(f"{self.m.now()} {message}", flush=True)

    def state(self, phase):
        self.report["state"] = phase
        self.report["updated"] = self.m.now()
        self.m.save_json(self.output / "report.json", self.report)

    def wait(self):
        m = self.m
        token = m.load_token()
        if not token:
            raise m.MigrationError("В проекте отсутствует токен чтения Яндекс Диска")
        probe = m.Storage(self.args.profile, timeout=2, read_timeout=2, attempts=1)

        def disk():
            return m.disk_request("resources", token, path=m.DISK_ROOT, limit=1, fields="type", timeout=4)

        with ThreadPoolExecutor(3) as pool:
            self.state("waiting")
            m.notify("Chineasy: всё готово. Отключите VPN")
            self.record("Ожидание Яндекс Диска и Object Storage")
            while True:
                started = time.monotonic()
                requests = {"disk": pool.submit(disk)}
                requests.update({kind: pool.submit(probe.call, "head-bucket", "--bucket", bucket)
                                 for kind, bucket in self.buckets.items()})
                pending = []
                for name, request in requests.items():
                    try:
                        request.result()
                    except Exception as error:
                        if not transient(error):
                            raise m.MigrationError(f"{name}: {m.error_text(error)}") from error
                        pending.append(name)
                self.report["waiting_for"] = pending
                self.state("waiting" if pending else "transferring")
                if not pending:
                    return
                time.sleep(max(0, 5 - (time.monotonic() - started)))

    def request(self, operation, *args):
        return retry(self.storage.call, operation, *args)

    def indexes(self):
        return {kind: retry(self.storage.list, name) for kind, name in self.buckets.items()}

    def expected_objects(self, sources):
        known = {}
        tasks = {}
        extras = {}
        for entry in self.initial:
            source = normalize("NFC", entry["source"] or (KOSHKIN_SOURCE if entry["local"] == KOSHKIN else ""))
            known[source] = entry
            original = sources.get(source)
            if original and (original.get("size"), original.get("md5")) == (entry["size"], entry["md5"]):
                source_status = "disk_matches_baseline"
            elif original:
                source_status = "source_version_changed"
                extras[source] = original
                if entry["local"] != KOSHKIN:
                    self.report["failures"].append({"source": source, "error": "источник изменился после первой загрузки"})
            else:
                source_status = "source_missing"
                self.report["failures"].append({"source": source, "error": "файл отсутствует в исходной папке Диска"})
            self.report["source_files"].append({"source": source, "key": entry["key"], "status": source_status})
            item = self.m.Material(entry["local"], source, entry["key"], entry["bucket"],
                                   entry.get("old_url", ""), entry.get("title", ""))
            tasks[(item.bucket, item.key)] = (item, entry, False)
            if source_status == "disk_matches_baseline" and approved_mirror(entry, self.site_links, self.buckets["public"]):
                tasks[("public", item.key)] = (replace(item, bucket="public"), entry, True)

        extras.update({source: item for source, item in sources.items() if source not in known})
        for source, item in sorted(extras.items()):
            extension = Path(source).suffix.lower()
            if extension not in self.m.MIMES or not item.get("md5"):
                self.report["failures"].append({"source": source, "error": "неподдерживаемый тип или нет MD5 источника"})
                continue
            key = extra_key(source, item["md5"])
            material = self.m.Material("", source, key, "private")
            expected = {"size": item["size"], "md5": item["md5"]}
            tasks[("private", key)] = (material, expected, False)
        return tasks

    def audit_object(self, identity, task, remote):
        m = self.m
        kind, key = identity
        item, expected, mirror = task
        url = m.object_url(self.buckets[kind], key)
        if not remote or (remote.get("Size"), remote.get("ETag", "").strip('"')) != (expected["size"], expected["md5"]):
            raise m.MigrationError("Отсутствует объект с ожидаемыми размером и MD5")
        result = {"source": item.source, "local": item.local, "key": key, "bucket": kind,
                  "size": expected["size"], "md5": expected["md5"], "status": "verified"}
        if kind == "private":
            if retry(m.anonymous, url)[0] not in m.DENIED:
                raise m.MigrationError("Приватный объект доступен без авторизации")
        else:
            mime = m.MIMES[Path(key).suffix]
            mode = "inline" if mime == "application/pdf" or mime.startswith(("audio/", "video/")) else "attachment"
            result.update(retry(m.public_delivery, url, remote, expected["size"], mime, mode, Path(key).name))
            if result["download_method"] != "url":
                raise m.MigrationError("Не подтверждён прямой адрес скачивания")
        return result

    def sync(self, tasks, sources):
        m = self.m
        indexes = self.indexes()
        self.report["before"] = {kind: len(index) for kind, index in indexes.items()}
        by_size = {}
        for kind, index in indexes.items():
            for key, entry in index.items():
                by_size.setdefault(entry["Size"], []).append((kind, key))

        self.report["transfers"] = []
        tasks = dict(tasks)
        failures = self.report["failures"]
        for identity, task in list(tasks.items()):
            kind, key = identity
            item, expected, mirror = task
            existing = indexes[kind].get(key)
            if existing and (existing["Size"], existing["ETag"].strip('"')) == (expected["size"], expected["md5"]):
                continue
            if existing:
                failures.append({"source": item.source, "key": key, "bucket": kind,
                                 "error": "существующий объект имеет другую контрольную сумму"})
                continue
            # При совпадении нового приватного исходника с сохранённой копией
            # используем тот же объект и учитываем новый путь в отчёте.
            if not item.local:
                duplicate = next((candidate for other, candidate in by_size.get(expected["size"], [])
                                  if other == kind and indexes[other][candidate]["ETag"].strip('"') == expected["md5"]), None)
                if duplicate:
                    tasks.pop(identity)
                    self.report["source_files"].append({"source": item.source, "key": duplicate,
                                                        "status": "same_bytes_in_existing_object"})
                    continue
            try:
                with tempfile.TemporaryDirectory(dir=self.output) as directory:
                    result = retry(m.transfer, self.storage, self.buckets, indexes, by_size, item, sources,
                                   Path(directory), from_private=mirror)
                    if (result["size"], result["md5"]) != (expected["size"], expected["md5"]):
                        raise m.MigrationError("Размер или MD5 изменился во время копирования")
                    self.report["transfers"].append({"key": key, "bucket": kind, "source": item.source, **result})
                    self.record(f"{result['status']} {kind}/{key}")
            except Exception as error:
                message = m.error_text(error)
                failures.append({"source": item.source, "key": key, "bucket": kind, "error": message})
                self.record(f"Ошибка {kind}/{key}: {message}")
                if isinstance(error, m.StorageError) and (error.code in m.FATAL_CODES or error.code in TRANSIENT):
                    self.state("interrupted")
                    raise
            self.state("transferring")

        self.state("verifying")
        indexes = self.indexes()
        self.report["after"] = {kind: len(index) for kind, index in indexes.items()}
        expected_keys = {kind: {key for bucket, key in tasks if bucket == kind} for kind in self.buckets}
        self.report["unmanaged_objects"] = {kind: sorted(index.keys() - expected_keys[kind])
                                            for kind, index in indexes.items()}

        def verify(pair):
            identity, task = pair
            kind, key = identity
            try:
                return self.audit_object(identity, task, indexes[kind].get(key)), None
            except Exception as error:
                return None, {"source": task[0].source, "key": key, "bucket": kind, "error": m.error_text(error)}

        with ThreadPoolExecutor(8) as pool:
            for result, error in pool.map(verify, tasks.items()):
                if error:
                    failures.append(error)
                    continue
                self.report["objects"].append(result)
                if result.get("open") and result["local"]:
                    item, _, _ = tasks[("public", result["key"])]
                    self.links[result["local"]] = {k: result[k] for k in ("open", "download", "download_method", "size")}
                    self.links[result["local"]].update(old_url=item.old_url, title=item.title)

    def playback(self, sources):
        videos = sorted((entry for entry in self.report["objects"] if entry["key"].endswith(".mp4")
                         and entry.get("open")), key=lambda entry: entry["key"])
        audio = [source for source in sources if self.m.MIMES.get(Path(source).suffix.lower(), "").startswith("audio/")]
        self.report["source_audio"] = audio
        if not self.args.video_probe:
            self.report["playback_unverified"] = "Не задана программа пробного воспроизведения"
            return
        if videos:
            samples = [videos[0], videos[len(videos) // 2], videos[-1]]
            for entry in samples:
                result = subprocess.run([str(self.args.video_probe), entry["open"]], capture_output=True,
                                        text=True, timeout=28, check=False)
                self.report["playback"].append({"key": entry["key"], "ok": result.returncode == 0,
                                                "detail": result.stdout.strip() or result.stderr.strip()[:160]})
        for source in audio:
            entry = next((row for row in self.report["objects"] if row["source"] == source), None)
            if not entry:
                continue
            with tempfile.TemporaryDirectory(dir=self.output) as directory:
                path = Path(directory) / Path(entry["key"]).name
                self.request("get-object", "--bucket", self.buckets[entry["bucket"]], "--key", entry["key"], str(path))
                result = subprocess.run([str(self.args.video_probe), path.as_uri(), "audio"], capture_output=True,
                                        text=True, timeout=28, check=False)
                self.report["playback"].append({"key": entry["key"], "ok": result.returncode == 0,
                                                "detail": result.stdout.strip() or result.stderr.strip()[:160]})

    def run(self):
        self.m.save_json(self.output / "process.json", {"pid": os.getpid(), "started": self.report["started"]})
        try:
            self.wait()
            self.m.notify("Chineasy: соединение установлено. Перенос начался")
            self.record("Соединение установлено. Сверка исходных папок.")
            sources, _ = self.m.disk_catalog(strict=True, request=lambda *a, **k: retry(self.m.disk_request, *a, **k))
            self.report["disk_total"] = len(sources)
            self.report["disk_bytes"] = sum(row["size"] for row in sources.values())
            tasks = self.expected_objects(sources)
            self.report["expected_objects"] = len(tasks)
            self.report["source_textbook_and_related"] = sum(
                source.startswith(("Учебники/", "HSK ", "Материалы/Билеты к экзамену/"))
                or self.m.MIMES.get(Path(source).suffix.lower(), "").startswith("audio/")
                for source in sources
            )
            self.sync(tasks, sources)
            self.playback(sources)
            for entry in self.report["playback"]:
                if not entry["ok"]:
                    self.report["failures"].append({"key": entry["key"], "error": "не удалось воспроизвести файл"})
        except (OSError, ValueError, KeyError, self.m.MigrationError, http.client.HTTPException,
                subprocess.SubprocessError, KeyboardInterrupt) as error:
            message = self.m.error_text(error)
            self.report["critical_error"] = message
            self.record(f"Критическая ошибка: {message}")
            self.m.notify(f"Chineasy: обнаружена критическая ошибка. {message}")
        finally:
            self.m.save_json(self.output / "links.json", self.links)
            self.report["finished"] = self.m.now()
            self.report["summary"] = {
                "uploaded": sum(row["status"] == "uploaded" for row in self.report.get("transfers", [])),
                "verified": dict(Counter(row["bucket"] for row in self.report["objects"])),
                "errors": len(self.report["failures"]) + int("critical_error" in self.report),
            }
            errors = self.report["summary"]["errors"]
            self.state("interrupted" if self.report.get("critical_error") else "finished")
        uploaded = self.report["summary"]["uploaded"]
        self.record(f"Загружено: {uploaded}. Ошибок: {errors}.")
        if "critical_error" not in self.report:
            self.m.notify(f"Chineasy: перенос завершён. Включите VPN. Загружено: {uploaded}. Ошибок: {errors}.")
        return int(errors > 0)


def finish(m, args):
    audit = LibraryAudit(m, args)
    if args.dry_run:
        mirrored = sum(approved_mirror(entry, audit.site_links, audit.buckets["public"]) for entry in audit.initial)
        pending = sum(approved_mirror(entry, audit.site_links, audit.buckets["public"])
                      and is_disk_url(audit.site_links[entry["local"]])
                      for entry in audit.initial)
        print(f"Исходный отчёт: {len(audit.initial)} файлов. Публичных копий для сверки: {mirrored}. "
              f"С прежними ссылками на Диск: {pending}. Сеть и бакеты не проверялись.")
        return 0
    return audit.run()
