"use strict";

const aws4 = require("aws4");
const { HttpError } = require("./errors");
const HOST = "storage.yandexcloud.net";
const BUCKET = "chineasy-private";

function createUploadStorage(credentials, transport = fetch) {
  function sign(method, key, query, options = {}) {
    if (!credentials?.accessKeyId || !credentials.secretAccessKey) throw new HttpError(503, "upload_not_configured");
    return aws4.sign({ method, host: HOST, region: "ru-central1", service: "s3",
      path: "/" + BUCKET + "/admin-incoming/" + key + (query ? "?" + new URLSearchParams(query) : ""), ...options }, credentials);
  }
  async function send(method, key, query, options) {
    const signed = sign(method, key, query, options);
    const res = await transport("https://" + HOST + signed.path, { method, headers: signed.headers, body: signed.body,
      redirect: "error", signal: AbortSignal.timeout(10000) });
    return res;
  }
  function check(res) {
    if (!res.ok) throw new HttpError(502, "quarantine_storage_error");
    return res;
  }
  return {
    presign(key, size) {
      const signed = sign("PUT", key, { "X-Amz-Expires": "120" }, {
        signQuery: true, headers: { "Content-Length": String(size) }, extraHeadersToInclude: { "content-length": true }
      });
      return "https://" + HOST + signed.path;
    },
    async put(key, bytes) {
      check(await send("PUT", key, null, { body: bytes, headers: { "Content-Type": "application/octet-stream" } }));
    },
    async read(key, size) {
      const res = check(await send("GET", key));
      if (Number(res.headers.get("content-length")) !== size) {
        await res.body?.cancel();
        throw new HttpError(422, "upload_size_mismatch");
      }
      return Buffer.from(await res.arrayBuffer());
    },
    async initiate(key) {
      const res = check(await send("POST", key, { uploads: "" }, { headers: { "Content-Type": "application/octet-stream" } }));
      const xml = await res.text();
      const id = /<UploadId>([a-zA-Z0-9._+/=-]+)<\/UploadId>/.exec(xml)?.[1];
      if (!id) throw new HttpError(502, "invalid_multipart_response");
      return id;
    },
    async part(key, handle, number, bytes) {
      const res = check(await send("PUT", key, { uploadId: handle, partNumber: String(number) }, { body: bytes }));
      const etag = res.headers.get("etag") || "";
      if (!/^"[a-fA-F0-9-]+"$/.test(etag)) throw new HttpError(502, "invalid_part_tag");
      return etag;
    },
    async finish(key, handle, parts) {
      const xml = "<CompleteMultipartUpload>" + parts.map((p,i) =>
        "<Part><PartNumber>" + (i + 1) + "</PartNumber><ETag>" + p.etag + "</ETag></Part>").join("") + "</CompleteMultipartUpload>";
      const res = await send("POST", key, { uploadId: handle }, { body: xml, headers: { "Content-Type": "application/xml" } });
      if (res.ok && /<CompleteMultipartUploadResult\b/.test(await res.text())) return;
      // The response can be lost after assembly. This key is unique to the upload.
      const head = await send("HEAD", key);
      if (!head.ok || Number(head.headers.get("content-length")) !== parts.reduce((s,p) => s + p.size, 0))
        throw new HttpError(502, "assembly_unconfirmed");
    },
    async abort(key, handle) { await send("DELETE", key, { uploadId: handle }); }
  };
}
module.exports = { createUploadStorage };
