"""Private Yandex Cloud Functions handler. Only the backend may invoke it."""
import hashlib
import io
import json
import re
import struct
import tempfile
import warnings
import zipfile
from pathlib import PurePosixPath
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import Request, urlopen
from xml.etree import ElementTree

BUCKET_NAME = "chineasy-private"
BUCKET = "https://storage.yandexcloud.net/" + BUCKET_NAME + "/"
CALLBACK = "https://functions.yandexcloud.net/d4e5l7ms6jgosooeo1be?r=/internal/upload-result"
PART = 6 * 1024 ** 2
MAX_OFFICE = 256 * 1024 ** 2
UUID = r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}"
JOB_KEY = re.compile(r"admin-scan-jobs/(" + UUID + r")/" + UUID + r"\.json")


def check_office(stream, fmt):
    with zipfile.ZipFile(stream) as z:
        entries = z.infolist()
        names = {e.filename for e in entries}
        main = "word/document.xml" if fmt == "docx" else "ppt/presentation.xml"
        if len(entries) > 4000 or len(names) != len(entries) or main not in names or "[Content_Types].xml" not in names:
            raise ValueError("office_structure")
        if sum(e.file_size for e in entries) > MAX_OFFICE:
            raise ValueError("office_size")
        for entry in entries:
            name = entry.filename.lower()
            if entry.flag_bits & 1 or name.startswith("/") or "\\" in name or ".." in PurePosixPath(name).parts:
                raise ValueError("office_path")
            if any(part in name for part in ["vbaproject","/activex/","/embeddings/","customui/"]) or name.endswith((".exe",".bin",".js",".zip",".html")):
                raise ValueError("office_active")
            if entry.file_size > 32*1024**2 or entry.file_size > max(8192,entry.compress_size * 200):
                raise ValueError("office_expansion")
            data = z.read(entry)
            if name.endswith((".xml",".rels")):
                if b"<!DOCTYPE" in data.upper() or b"<!ENTITY" in data.upper():
                    raise ValueError("office_xml")
                root = ElementTree.fromstring(data)
                for el in root.iter():
                    if "macroenabled" in el.attrib.get("ContentType", "").lower():
                        raise ValueError("office_active")
                    if el.attrib.get("TargetMode", "").lower() == "external":
                        # Only user-activated web hyperlinks, never linked resources or templates.
                        target = urlsplit(el.attrib.get("Target", ""))
                        if (not name.endswith(".rels") or el.tag.split("}")[-1] != "Relationship" or
                                el.get("Type") not in {"http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink",
                                                       "http://purl.oclc.org/ooxml/officeDocument/relationships/hyperlink"} or
                                target.scheme not in {"https", "http"} or not target.hostname or target.username is not None):
                            raise ValueError("office_external")


def check_manifest(stream):
    """Bounded structural recognition only. No external resolution or identity claims."""
    import zlib
    limit = 8 * 1024**2
    raw = stream._data
    encoding = stream.get("/Filter")
    if len(raw) > limit or "/DecodeParms" in stream:
        raise ValueError("pdf_attachment")
    if encoding in ("/FlateDecode", ["/FlateDecode"]):
        decoder = zlib.decompressobj()
        raw = decoder.decompress(raw, limit + 1)
        if not decoder.eof or decoder.unused_data or len(raw) > limit:
            raise ValueError("pdf_attachment")
    elif encoding is not None:
        raise ValueError("pdf_attachment")

    def boxes(data):
        offset = 0
        while offset < len(data):
            if len(data) - offset < 8:
                raise ValueError("pdf_attachment")
            size, kind = struct.unpack_from(">I4s", data, offset)
            if size < 8 or size > len(data) - offset:
                raise ValueError("pdf_attachment")
            yield kind, data[offset+8:offset+size]
            offset += size

    suffix = bytes.fromhex("00110010800000aa00389b71")
    def group(kind, data):
        children = boxes(data)
        tag, desc = next(children, (None, b""))
        if kind != b"jumb" or tag != b"jumd" or len(desc) < 17 or desc[4:16] != suffix:
            raise ValueError("pdf_attachment")
        return bytes(desc[:4]), children

    root = boxes(memoryview(raw))
    label, manifests = group(*next(root, (None, b"")))
    if label != b"c2pa" or next(root, None):
        raise ValueError("pdf_attachment")
    count = 0
    for manifest in manifests:
        name, entries = group(*manifest)
        count += 1
        if name not in (b"c2ma", b"c2um") or count > 64:
            raise ValueError("pdf_attachment")
        required = {b"c2cl", b"c2cs"}
        for entry in entries:
            kind, parts = group(*entry)
            if kind in required:
                tag, payload = next(parts, (None, b""))
                if tag != b"cbor" or not payload or next(parts, None):
                    raise ValueError("pdf_attachment")
                required.remove(kind)
        if required:
            raise ValueError("pdf_attachment")
    if not count:
        raise ValueError("pdf_attachment")


def manifest_files(pdf):
    from pypdf.generic import StreamObject
    root = pdf.trailer["/Root"]
    associated = root.get("/AF")
    if associated is None:
        return set(), set()
    associated = associated.get_object()
    specs, streams = set(), set()
    for ref in associated if isinstance(associated, list) else [associated]:
        spec = ref.get_object()
        if (not isinstance(spec, dict) or spec.get("/AFRelationship") != "/C2PA_Manifest"
                or spec.get("/Type") != "/Filespec" or "/EF" not in spec or len(specs) >= 8):
            raise ValueError("pdf_attachment")
        files = spec["/EF"]
        if not files or set(files) - {"/F", "/UF"}:
            raise ValueError("pdf_attachment")
        for value in files.values():
            obj = value.get_object()
            if (not isinstance(obj, StreamObject) or obj.get("/Type") != "/EmbeddedFile"
                    or str(obj.get("/Subtype", spec.get("/Subtype", ""))).lstrip("/") != "application/c2pa"):
                raise ValueError("pdf_attachment")
            if id(obj) not in streams:
                check_manifest(obj)
                streams.add(id(obj))
        specs.add(id(spec))
    return specs, streams


def check_pdf(stream, owner=False):
    from pypdf import PdfReader
    from pypdf.generic import IndirectObject
    from pypdf.errors import PdfReadError
    try:
        pdf = PdfReader(stream, strict=True)
    except PdfReadError as error:
        raise ValueError("pdf_structure") from error
    if pdf.is_encrypted or not len(pdf.pages) or len(pdf.pages)>4000:
        raise ValueError("pdf_pages")
    blocked = {"/JS","/JavaScript","/Launch","/EmbeddedFiles","/EmbeddedFile","/RichMedia","/XFA","/AA",
               "/SubmitForm","/ImportData","/GoToR","/GoToE","/Movie","/Sound","/Rendition","/FileAttachment"}
    specs, streams = manifest_files(pdf) if owner else (set(), set())
    stack,seen = [pdf.trailer],set()
    count = 0
    while stack:
        obj = stack.pop()
        count += 1
        if count > 300000:
            raise ValueError("pdf_complexity")
        if isinstance(obj,IndirectObject):
            ident = (obj.idnum,obj.generation)
            if ident in seen:
                continue
            seen.add(ident)
            stack.append(obj.get_object())
        elif isinstance(obj,dict):
            forbidden = blocked.intersection(obj)
            if "/EmbeddedFiles" in obj and specs:
                tree = obj["/EmbeddedFiles"]
                names = tree.get("/Names")
                if names is None or "/Kids" in tree:
                    raise ValueError("pdf_attachment")
                pairs = names.get_object()
                if not isinstance(pairs, list) or len(pairs) % 2 or any(
                        id(ref.get_object()) not in specs for ref in pairs[1::2]):
                    raise ValueError("pdf_attachment")
                forbidden.discard("/EmbeddedFiles")
            annotation = obj.get("/Subtype") == "/FileAttachment"
            if ("/EmbeddedFiles" in forbidden or "/EmbeddedFile" in obj or
                    ("/EF" in obj and id(obj) not in specs) or
                    (obj.get("/Type") == "/EmbeddedFile" and id(obj) not in streams) or
                    (annotation and ("/FS" not in obj or id(obj["/FS"]) not in specs))):
                raise ValueError("pdf_attachment")
            if "/OpenAction" in obj:
                # A local initial page/zoom is common. Continue walking all nested objects.
                action = obj["/OpenAction"]
                if not ((owner and isinstance(action, str) and action) or
                        isinstance(action, list) and len(action) >= 2 or
                        isinstance(action, dict) and action.get("/S") == "/GoTo" and
                        "/D" in action and "/Next" not in action):
                    raise ValueError("pdf_active")
            if forbidden or str(obj.get("/S","")) in blocked or (not annotation and str(obj.get("/Subtype","")) in blocked):
                raise ValueError("pdf_active")
            stack.extend(obj.values())
        elif isinstance(obj,list):
            stack.extend(obj)

    return pdf


def document_sample(stream, fmt, pdf=None):
    """Bounded excerpt for optional metadata suggestions, after format validation."""
    sample = {}
    if fmt == "pdf":
        meta = pdf.metadata
        if meta:
            sample = {"title": meta.title, "author": meta.author, "description": meta.subject}
        pieces = []
        # Read the text layer of the first pages. A scanned PDF can lack text.
        for page in list(pdf.pages[:3]):
            contents = page.get_contents()
            if contents is None or len(contents.get_data()) > 256 * 1024:
                continue
            text = page.extract_text()
            if text:
                pieces.append(text[:4000])
            if sum(map(len, pieces)) >= 6000:
                break
        sample["text"] = "\n".join(pieces)
    elif fmt in {"docx", "pptx"}:
        with zipfile.ZipFile(stream) as archive:
            def read_xml(name):
                if archive.getinfo(name).file_size > 512 * 1024:
                    return None
                return ElementTree.fromstring(archive.read(name))

            if "docProps/core.xml" in archive.namelist():
                meta = read_xml("docProps/core.xml")
                keys = {"title": "title", "creator": "author", "description": "description",
                        "language": "language"}
                if meta is not None:
                    for part in meta:
                        key = keys.get(part.tag.split("}")[-1])
                        if key:
                            sample[key] = part.text
            pages = ["word/document.xml"] if fmt == "docx" else sorted(
                (name for name in archive.namelist() if re.fullmatch(r"ppt/slides/slide[0-9]+\.xml", name)),
                key=lambda name: int(name.rsplit("slide", 1)[1][:-4]))[:4]
            pieces = []
            size = 0
            for name in pages:
                root = read_xml(name)
                if root is None:
                    continue
                for item in root.iter():
                    if item.tag.endswith("}t") and item.text:
                        text = item.text[:1000]
                        pieces.append(text)
                        size += len(text)
                    if size >= 6000:
                        break
                if size >= 6000:
                    break
            sample["text"] = "\n".join(pieces)
    limits = {"title": 500, "author": 500, "description": 1000, "language": 40, "text": 6000}
    return {key: value.strip()[:limits[key]] for key, value in sample.items()
            if isinstance(value, str) and value.strip()}


def check_image(stream, fmt):
    from PIL import Image
    Image.MAX_IMAGE_PIXELS = 32_000_000
    with warnings.catch_warnings():
        warnings.simplefilter("error",Image.DecompressionBombWarning)
        with Image.open(stream) as img:
            if img.format != ("PNG" if fmt=="png" else "JPEG") or getattr(img,"n_frames",1) != 1:
                raise ValueError("image_format")
            img.verify()
        stream.seek(0)
        with Image.open(stream) as img:
            img.load()


def check_video(container, first_bytes, total):
    # Reject external data references. Parse movie metadata, never follow referenced URLs.
    def boxes(data):
        pos = 0
        while pos < len(data):
            if len(data)-pos < 8:
                raise ValueError("mp4_box")
            n, typ = struct.unpack_from(">I4s",data,pos)
            header = 8
            if n==1:
                n = struct.unpack_from(">Q",data,pos+8)[0]
                header=16
            elif n==0:
                n=len(data)-pos
            if n<header or n>len(data)-pos:
                raise ValueError("mp4_box_size")
            yield typ,data[pos+header:pos+n]
            pos+=n

    if first_bytes[4:8]!=b"ftyp" or not total or len(container)>16*1024**2:
        raise ValueError("mp4_header")
    tracks = [body for typ,body in boxes(container) if typ==b"trak"]
    if not tracks:
        raise ValueError("mp4_track")
    video = False
    for track in tracks:
        media = next(body for typ,body in boxes(track) if typ==b"mdia")
        handler = next(body for typ,body in boxes(media) if typ==b"hdlr")
        video |= handler[8:12]==b"vide"
        minf = next(body for typ,body in boxes(media) if typ==b"minf")
        dinf = next(body for typ,body in boxes(minf) if typ==b"dinf")
        refs = next(body for typ,body in boxes(dinf) if typ==b"dref")
        refs_list = list(boxes(refs[8:]))
        if not refs_list or any(t!=b"url " or payload!=b"\x00\x00\x00\x01" for t,payload in refs_list):
            raise ValueError("mp4_reference")
    if not video:
        raise ValueError("mp4_video")


def check_mp3(stream, size):
    """Accept ID3v2.3 followed by a complete MPEG-1 Layer III stream."""
    header = stream.read(10)
    if len(header) != 10 or header[:6] != b"ID3\x03\x00\x00" or max(header[6:]) > 127:
        raise ValueError("mp3_header")
    length = sum(n << (7 * i) for i, n in enumerate(reversed(header[6:])))
    if length > min(2 * 1024**2, size - 10):
        raise ValueError("mp3_tag_size")
    tag = stream.read(length)
    pos = 0
    seen = set()
    while pos < length and tag[pos]:
        key = tag[pos:pos+4]
        count = int.from_bytes(tag[pos+4:pos+8], "big")
        if key in seen or tag[pos+8:pos+10] != b"\0\0" or not 0 < count <= length-pos-10:
            raise ValueError("mp3_tag")
        seen.add(key)
        pos += 10
        value = tag[pos:pos+count]
        pos += count
        if key == b"APIC" and value.startswith(b"\0image/jpeg\0\x03\0"):
            check_image(io.BytesIO(value[14:]), "jpg")
        elif key == b"PRIV" and value.startswith(b"XMP\0") and count <= 65536:
            ElementTree.fromstring(value[4:].rstrip(b"\0"))
        elif key not in {b"TALB", b"TIT2", b"TPE1", b"TCON", b"TYER", b"TDAT", b"TIME"} or count > 4096:
            raise ValueError("mp3_metadata")
    if any(tag[pos:]):
        raise ValueError("mp3_padding")
    rates = (0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0)
    frames = 0
    while stream.tell() < size:
        frame = stream.read(4)
        if size - stream.tell() == 124 and frame.startswith(b"TAG"):
            stream.seek(124, 1)  # fixed-length ID3v1 footer
            break
        if len(frame) != 4 or frame[:2] not in (b"\xff\xfa", b"\xff\xfb"):
            raise ValueError("mp3_frame")
        bitrate = rates[frame[2] >> 4]
        hz = (44100, 48000, 32000, 0)[(frame[2] >> 2) & 3]
        if not bitrate or not hz or (frame[3] & 3) == 2:
            raise ValueError("mp3_rate")
        stream.seek(144000 * bitrate // hz + ((frame[2] >> 1) & 1) - 4, 1)
        frames += 1
    if stream.tell() != size or frames < 3:
        raise ValueError("mp3_length")


def scan(response, size, fmt, expected_parts, evidence=None, owner=False):
    sha = hashlib.sha256()
    legacy = hashlib.md5(usedforsecurity=False) if evidence is not None else None
    if fmt != "mp4" and size > MAX_OFFICE:
        raise ValueError("document_size")
    class Reader:
        def __init__(self):
            self.pos = self.index = 0
            self.part = hashlib.sha256()

        def read(self, length):
            if length>16*1024**2 or length<0 or self.pos+length>size:
                raise ValueError("size")
            out = bytearray()
            while len(out)<length:
                chunk=response.read(min(length-len(out),PART-self.pos%PART,1024**2))
                if not chunk:
                    raise ValueError("short_file")
                sha.update(chunk)
                if legacy is not None:
                    legacy.update(chunk)
                self.part.update(chunk)
                self.pos+=len(chunk)
                out.extend(chunk)
                if self.pos%PART==0 or self.pos==size:
                    if self.part.hexdigest()!=expected_parts[self.index]:
                        raise ValueError("part_changed")
                    self.index+=1
                    self.part=hashlib.sha256()
            return bytes(out)
    reader=Reader()
    if fmt=="mp4":
        first, movie, media = b"", None, False
        while reader.pos<size:
            start=reader.pos
            header=reader.read(8)
            first=first or header
            n,typ=struct.unpack(">I4s",header)
            if n==1:
                n=struct.unpack(">Q",reader.read(8))[0]
            if n==0:
                n=size-start
            left=n-(reader.pos-start)
            if left<0 or left>size-reader.pos:
                raise ValueError("mp4_size")
            if typ==b"moov":
                if movie is not None:
                    raise ValueError("mp4_duplicate_movie")
                movie=reader.read(left)
            else:
                media |= typ==b"mdat" and left>0
                while left:
                    take=min(left,1024**2)
                    reader.read(take)
                    left-=take
        check_video(movie or b"",first,media)
    else:
        with tempfile.TemporaryFile() as temp:
            while reader.pos<size:
                temp.write(reader.read(min(size-reader.pos,1024**2)))
            temp.seek(0)
            pdf = None
            if fmt in {"docx","pptx"}:
                check_office(temp,fmt)
            elif fmt=="mp3":
                check_mp3(temp, size)
            elif fmt=="pdf":
                pdf = check_pdf(temp, owner)
            elif fmt in {"jpg","jpeg","png"}:
                check_image(temp,fmt)
            else:
                raise ValueError("format")
            if evidence is not None and fmt in {"docx", "pptx", "pdf"} and size <= 12 * 1024**2:
                try:
                    temp.seek(0)
                    evidence.update(document_sample(temp, fmt, pdf))
                except Exception:
                    # Suggestions are optional. A parsing failure leaves the verified file intact.
                    pass
    if response.read(1) or reader.index!=len(expected_parts):
        raise ValueError("size")
    if legacy is not None:
        evidence["md5"] = legacy.hexdigest()
    return sha.hexdigest()


def read_job(event, token):
    if "messages" not in event:
        return event
    messages = event["messages"]
    if not isinstance(messages, list) or len(messages) != 1:
        raise ValueError("invalid_batch")
    message = messages[0]
    details = message.get("details", {})
    key = details.get("object_id", "")
    match = JOB_KEY.fullmatch(key)
    if (not match or details.get("bucket_id") != BUCKET_NAME or
            message.get("event_metadata", {}).get("event_type") != "yandex.cloud.events.storage.ObjectCreate"):
        return None
    try:
        with urlopen(Request(BUCKET + key, headers={"Authorization": "Bearer " + token}), timeout=15) as response:
            data = response.read(16385)
    except HTTPError as error:
        if error.code == 404:
            return None
        raise
    if len(data) > 16384:
        raise ValueError("job_too_large")
    task = json.loads(data)
    if task.get("id") != match[1]:
        raise ValueError("job_key_mismatch")
    return task


def callback(result, token):
    req = Request(CALLBACK, data=json.dumps(result).encode(),
                  headers={"Content-Type": "application/json", "Authorization": "Bearer " + token})
    try:
        with urlopen(req, timeout=20) as res:
            return json.loads(res.read(4096))
    except HTTPError as error:
        if error.code == 409:
            return {}
        if error.code == 401 and json.loads(error.read(4096)).get("error") == "token_expired":
            return {}
        raise


def handler(event, context):
    event = json.loads(event) if isinstance(event, (bytes,str)) else event
    token = context.token["access_token"]
    task = read_job(event, token)
    if task is None:
        return {"recorded": False}
    uid = task["id"]
    fmt = task["format"]
    limit = 1024**3 if fmt == "mp4" else MAX_OFFICE
    if not re.fullmatch(UUID,uid) or not 0 < task["size"] <= limit:
        raise ValueError("invalid_job")
    origin = "admin-incoming/"+uid+"/document"
    result = {"token":task["token"],"id":uid}
    if "messages" in event and callback({**result, "check": True}, token).get("active") is not True:
        return {"recorded": False}
    evidence = {}
    try:
        req = Request(BUCKET+origin,headers={"Authorization":"Bearer "+token})
        with urlopen(req,timeout=30) as data:
            etag = data.headers.get("ETag", "")
            if not re.fullmatch(r'"[a-fA-F0-9-]+"', etag):
                raise ValueError("missing_source_etag")
            checksum=scan(data,task["size"],fmt,task["parts"], evidence if task.get("analyze") else None, owner=task.get("owner") is True)
        target="verified/"+checksum+"."+fmt
        copy=Request(BUCKET+target,method="PUT",headers={"Authorization":"Bearer "+token,
            "x-amz-copy-source":"/"+BUCKET_NAME+"/"+origin,"x-amz-copy-source-if-match":etag,
            "x-amz-metadata-directive":"REPLACE", "x-amz-meta-sha256":checksum,
            "Content-Type":"application/octet-stream","Content-Disposition":"attachment"})
        with urlopen(copy,timeout=90) as copied:
            if ElementTree.fromstring(copied.read(8192)).tag.split("}")[-1]!="CopyObjectResult":
                raise ValueError("copy_failed")
        result["sha256"]=checksum
        if evidence:
            result["evidence"] = evidence
    except HTTPError as error:
        if error.code == 404:
            result = {"token": task["token"], "id": uid, "rejected": True, "reason": "source_missing"}
        elif error.code == 412:
            result = {"token": task["token"], "id": uid, "rejected": True, "reason": "part_changed"}
        else:
            result = {"token": task["token"], "id": uid, "retry": True}
    except (URLError, TimeoutError, ConnectionError):
        result = {"token": task["token"], "id": uid, "retry": True}
    except Exception as error:
        code = str(error) if isinstance(error, ValueError) else ""
        reason = code if code in {"office_external", "office_active", "pdf_active", "pdf_attachment", "pdf_structure", "pdf_pages",
                                  "office_size", "office_expansion", "pdf_complexity", "image_format",
                                  "part_changed", "short_file", "copy_failed", "missing_source_etag"} else "invalid_document"
        result = {"token": task["token"], "id": uid, "rejected": True, "reason": reason}
        if reason in {"copy_failed", "missing_source_etag", "short_file"}:
            result = {"token": task["token"], "id": uid, "retry": True}
    return {"recorded": callback(result, token).get("recorded") is True}
