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
from urllib.error import HTTPError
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
                    if el.attrib.get("TargetMode","").lower() == "external" or "macroenabled" in el.attrib.get("ContentType","").lower():
                        raise ValueError("office_external")


def check_pdf(stream):
    from pypdf import PdfReader
    from pypdf.generic import IndirectObject
    pdf = PdfReader(stream, strict=True)
    if pdf.is_encrypted or not len(pdf.pages) or len(pdf.pages)>4000:
        raise ValueError("pdf_pages")
    blocked = {"/JS","/JavaScript","/Launch","/EmbeddedFiles","/EmbeddedFile","/RichMedia","/XFA","/OpenAction","/AA",
               "/SubmitForm","/ImportData","/GoToR","/GoToE","/Movie","/Sound","/Rendition","/FileAttachment"}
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
            if blocked.intersection(obj) or str(obj.get("/S","")) in blocked or str(obj.get("/Subtype","")) in blocked:
                raise ValueError("pdf_active")
            stack.extend(obj.values())
        elif isinstance(obj,list):
            stack.extend(obj)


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


def scan(response, size, fmt, expected_parts):
    sha = hashlib.sha256()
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
            if fmt in {"docx","pptx"}:
                check_office(temp,fmt)
            elif fmt=="pdf":
                check_pdf(temp)
            elif fmt in {"jpg","jpeg","png"}:
                check_image(temp,fmt)
            else:
                raise ValueError("format")
    if response.read(1) or reader.index!=len(expected_parts):
        raise ValueError("size")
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
    try:
        req = Request(BUCKET+origin,headers={"Authorization":"Bearer "+token})
        with urlopen(req,timeout=30) as data:
            etag = data.headers.get("ETag", "")
            if not re.fullmatch(r'"[a-fA-F0-9-]+"', etag):
                raise ValueError("missing_source_etag")
            checksum=scan(data,task["size"],fmt,task["parts"])
        target="verified/"+checksum+"."+fmt
        copy=Request(BUCKET+target,method="PUT",headers={"Authorization":"Bearer "+token,
            "x-amz-copy-source":"/"+BUCKET_NAME+"/"+origin,"x-amz-copy-source-if-match":etag,
            "x-amz-metadata-directive":"REPLACE", "x-amz-meta-sha256":checksum,
            "Content-Type":"application/octet-stream","Content-Disposition":"attachment"})
        with urlopen(copy,timeout=90) as copied:
            if ElementTree.fromstring(copied.read(8192)).tag.split("}")[-1]!="CopyObjectResult":
                raise ValueError("copy_failed")
        result["sha256"]=checksum
    except Exception:
        result["rejected"]=True
    return {"recorded": callback(result, token).get("recorded") is True}
