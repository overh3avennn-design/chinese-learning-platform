"""Возобновляемая загрузка проверенных материалов из каталога new-1."""
from collections import defaultdict
import fcntl
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import time

import object_storage_migrate as m
from object_storage_finish import transient
from generate_pages import remote_download_href

WORK = m.OUT / "new-1"
REPORT = WORK / "report.json"
QUEUE = Path(__file__).with_name("new1_queue.json")
BUCKETS = {"public": "chineasy-public", "private": "chineasy-private"}


def log(message):
    line = f"{m.now()} {message}"
    print(line, flush=True)
    with (WORK / "operations.log").open("a", encoding="utf-8") as stream:
        print(line, file=stream)


def happ_active():
    services = subprocess.check_output(["/usr/sbin/scutil", "--nc", "list"], text=True)
    return any("su.ffg.happ" in line and any(s in line for s in ("(Connected)", "(Connecting)"))
               for line in services.splitlines())


def wait(notify=log):
    probe = m.Storage("chineasy", timeout=3, read_timeout=4, attempts=1)
    notify("Ожидание Object Storage. Теперь можно отключить HAPP VPN.")
    while True:
        if not happ_active():
            try:
                for bucket in BUCKETS.values():
                    probe.call("head-bucket", "--bucket", bucket)
                return
            except Exception as error:
                if not transient(error):
                    raise
        time.sleep(5)


def run(rows, source):
    storage = m.Storage("chineasy")
    report = json.loads(REPORT.read_text()) if REPORT.exists() else {"results": {}}

    def state(value):
        report.update(state=value, updated=m.now(), planned=len(rows))
        m.save_json(REPORT, report)

    for row in rows:
        digest = m.digests(source / row["source"])
        if (digest["md5"], digest["size"]) != (row["md5"], row["size"]):
            raise ValueError(f"Исходный PDF изменился: {row['source']}")
    while True:
        state("waiting")
        wait()
        try:
            state("transferring")
            listed = {kind: storage.list(bucket) for kind, bucket in BUCKETS.items()}
            sizes = defaultdict(list)
            for kind, objects in listed.items():
                for key, meta in objects.items():
                    sizes[meta["Size"]].append((kind, key))
            with tempfile.TemporaryDirectory() as work:
                for row in rows:
                    key = row["key"]
                    item = m.Material(str(source / row["source"]), "", key, "public")
                    result = m.transfer(storage, BUCKETS, listed, sizes, item, {}, Path(work), reuse_only=True)
                    if result["download"] != remote_download_href(result["open"]):
                        raise ValueError(f"Не подтверждена ссылка скачивания: {key}")
                    meta = listed["public"][key]
                    remote_md5 = meta["ETag"].strip('"')
                    if remote_md5 != row["md5"]:
                        copy = Path(work) / "remote.pdf"
                        storage.call("get-object", "--bucket", BUCKETS["public"], "--key", key, str(copy))
                        remote_md5 = m.digests(copy)["md5"]
                    size = meta["ContentLength"]
                    if (remote_md5, size) != (row["md5"], row["size"]):
                        raise ValueError(f"Расхождение MD5 или размера: {key}")
                    first = report["results"].get(key, {}).get("first_status", result["status"])
                    report["results"][key] = dict(result, remote_md5=remote_md5, remote_size=size,
                                                  first_status=first, checked=m.now())
                    state("transferring")
                    log(f"{result['status']} {key} {size} байт MD5 {remote_md5}")
            from library_catalog import verify_existing
            verify_existing([(row["key"], row["size"], row["md5"]) for row in rows], report["results"])
            state("finished")
            log("Все объекты и ссылки проверены. Можно включить HAPP VPN.")
            return
        except Exception as error:
            log(str(error))
            if not transient(error):
                state("interrupted")
                raise


if __name__ == "__main__":
    WORK.mkdir(parents=True, exist_ok=True)
    source = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else Path.home() / "Desktop/new-1"
    with (m.OUT / "migration.lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            sys.exit("Загрузка уже запущена.")
        try:
            run(json.loads(QUEUE.read_text()), source)
        except KeyboardInterrupt:
            log("Очередь остановлена пользователем. Для продолжения повторите команду.")
            sys.exit(130)
