"""Read-only release checks. Start locally with HAPP on, then disconnect it."""
import argparse
import fcntl
from functools import partial
import json
from pathlib import Path
import re
import ssl
import tempfile
import time
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

import library_catalog as catalog
import object_storage_migrate as storage
from generate_pages import remote_download_href
from object_storage_finish import transient
from resume_new1 import BUCKETS, QUEUE, happ_active

REPORT = storage.OUT / "catalog-release-check.json"
DISCREPANCIES = {
    "library/hsk-3/2.0/standard-course-3-textbook.pdf",
    "library/hsk-3/2.0/standard-course-3-workbook.pdf",
    "library/journals/disney-2-finding-nemo.pdf",
}


def check_object(client, location, file, access):
    bucket, key = location["bucket"], location["key"]
    meta = client.call("head-object", "--bucket", bucket, "--key", key)
    checksum = file["checksum"]
    value = meta["ETag"].strip('"')
    method = "etag"
    if checksum["algorithm"] != "md5" or not re.fullmatch(r"[a-f0-9]{32}", value):
        with tempfile.TemporaryDirectory() as work:
            dest = Path(work) / "object"
            client.call("get-object", "--bucket", bucket, "--key", key, str(dest))
            value = storage.digests(dest)[checksum["algorithm"]]
        method = "get-object"
    size = meta["ContentLength"]
    url = storage.object_url(bucket, key)
    status, headers = storage.anonymous(url)
    result = dict(size=size, checksum=value, method=method, expected_size=file["size"],
                  expected_checksum=checksum["value"], anonymous_http=status)
    ok = size == file["size"] and value == checksum["value"]
    if access == "public":
        download_status, download_headers = storage.anonymous(remote_download_href(url))
        result["download_http"] = download_status
        ok = (ok and status == download_status == 206 and headers.get("Content-Range", "").endswith(f"/{size}")
              and download_headers.get("Content-Disposition", "").lower().startswith("attachment"))
    else:
        ok = ok and status in storage.DENIED
    if file["path"] in DISCREPANCIES:
        local = catalog.ROOT / file["path"]
        result["local_size"] = local.stat().st_size
        result["local_checksum"] = storage.digests(local)[checksum["algorithm"]]
        result["local_matches_remote"] = result["local_checksum"] == value and result["local_size"] == size
    return dict(result, ok=ok)


def check_backend(endpoint, route, invalid_token=False):
    query = {"r": route}
    if route == "/me":
        query["m"] = "GET"
    body = {"_token": "invalid"} if invalid_token else {}
    request = Request(endpoint + "?" + urlencode(query), data=json.dumps(body).encode(),
                      headers={"Content-Type": "text/plain;charset=UTF-8"})
    try:
        response = urlopen(request, context=storage.SSL, timeout=8)
    except HTTPError as error:
        response = error
    with response:
        try:
            code = json.loads(response.read(4096)).get("error")
        except (ValueError, AttributeError):
            code = None
        # The report only records known error codes, never a successful response body.
        expected = "bad_token" if invalid_token else "no_token"
        return dict(ok=response.status == 401 and code == expected, http=response.status,
                    code=code if code in ("no_token", "bad_token", "not_found") else None)


def run():
    files = catalog.published(catalog.load())
    keys = {r["key"] for r in json.loads(QUEUE.read_text())}
    private = json.loads(catalog.PRIVATE_BINDINGS.read_text())
    client = storage.Storage("chineasy", timeout=4, read_timeout=15, attempts=1)
    account = (catalog.ROOT / "js/account.js").read_text()
    endpoint = re.search(r'var API_URL = "(https://functions\.yandexcloud\.net/[a-z0-9]+)"', account)[1]
    checks = {"backend:me": partial(check_backend, endpoint, "/me"),
              "backend:invalid-token": partial(check_backend, endpoint, "/me", True)}
    for record in files:
        for file in record["files"]:
            ref = record["id"] + "/" + file["id"]
            if record["access"] == "private":
                location = private[ref]
                checks["backend:library:" + ref] = partial(check_backend, endpoint, "/library/" + ref)
            else:
                location = file.get("storage", {})
                if location.get("key") not in keys and file["path"] not in DISCREPANCIES:
                    continue
            catalog.require(location["bucket"] == BUCKETS[record["access"]], "Несовпадение бакета")
            checks["file:" + file["path"]] = partial(check_object, client, location, file, record["access"])
    REPORT.parent.mkdir(parents=True, exist_ok=True)
    report = dict(started=storage.now(), state="waiting", planned=len(checks), results={}, pending=list(checks))

    def save(state):
        report.update(state=state, updated=storage.now(), pending=list(checks))
        storage.save_json(REPORT, report)

    save("waiting")
    print(f"Отчёт: {REPORT}\nМожно отключить HAPP. Для остановки нажмите Ctrl+C.", flush=True)
    try:
        while checks:
            if happ_active():
                time.sleep(5)
                continue
            unavailable = set()
            for name, check in list(checks.items()):
                service = name.split(":", 1)[0]
                if service in unavailable:
                    continue
                try:
                    result = check()
                except Exception as error:
                    if transient(error) and not isinstance(getattr(error, "reason", error), ssl.SSLCertVerificationError):
                        report["waiting_for"] = name
                        save("waiting_for_network")
                        unavailable.add(service)
                        continue
                    result = dict(ok=False, error=getattr(error, "code", type(error).__name__))
                del checks[name]
                report.pop("waiting_for", None)
                report["results"][name] = result
                save("checking")
                print(name, "OK" if result["ok"] else "FAIL", flush=True)
            if checks:
                time.sleep(5)
    except KeyboardInterrupt:
        save("interrupted")
        return 130
    ok = all(row["ok"] for row in report["results"].values())
    save("passed" if ok else "failed")
    print(f"Проверка завершена. Можно включить HAPP. Отчёт: {REPORT}")
    return 0 if ok else 1


if __name__ == "__main__":
    argparse.ArgumentParser(description=__doc__).parse_args()
    REPORT.parent.mkdir(parents=True, exist_ok=True)
    with REPORT.with_suffix(".lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise SystemExit("Проверка уже запущена.")
        raise SystemExit(run())
