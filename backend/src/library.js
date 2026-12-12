"use strict";

const { createHash } = require("node:crypto");
const aws4 = require("aws4");
const files = require("./library-files.json");
const { HttpError } = require("./errors");

// Bindings and per-file grants are resolved on the server.
function libraryFile(ref, userId, download, config, override) {
  const file = files[ref];
  const binding = file?.managed && file.checksum.algorithm === "sha256" && /^[a-f0-9]{64}$/.test(file.checksum.value)
    ? { bucket:"chineasy-private",key:"verified/" + file.checksum.value + "." + file.format } : config.bindings?.[ref];
  const users = config.grants?.[ref];
  if (!file || !binding || !(override ?? (file.audience === "registered" || (Array.isArray(users) && users.includes(userId))))) {
    throw new HttpError(403, "library_access_denied");
  }
  if (!config.credentials?.accessKeyId || !config.credentials.secretAccessKey) {
    throw new HttpError(503, "library_unavailable");
  }
  if (binding.bucket !== "chineasy-private" || !/^[a-zA-Z0-9._/-]+$/.test(binding.key)
      || binding.key.split("/").some(part => !part || part === "." || part === "..")) {
    throw new HttpError(503, "library_unavailable");
  }
  const query = new URLSearchParams({ "X-Amz-Expires": "60" });
  if (download) query.set("response-content-disposition", "attachment");
  const signed = aws4.sign({
    host: "storage.yandexcloud.net", region: "ru-central1", service: "s3", signQuery: true,
    path: "/" + binding.bucket + "/" + binding.key + "?" + query
  }, config.credentials);
  return { url: "https://storage.yandexcloud.net" + signed.path };
}

// Keep the signed URL flow for video and large files. Small documents can
// travel on the same origin as the API when Object Storage is unreachable
// from the browser. S3 responses are bounded before returning base64.
async function libraryDelivery(ref, signed, transport = fetch) {
  const file = files[ref];
  if (!file || file.size > 1024 * 1024) return signed;
  const response = await transport(signed.url,{redirect:"error",signal:AbortSignal.timeout(7000)});
  if (!response.ok || !response.body || Number(response.headers.get("content-length")) !== file.size) {
    await response.body?.cancel();
    throw new HttpError(502,"library_bytes_unavailable");
  }
  const bytes = Buffer.alloc(file.size);
  let length = 0;
  for await (const chunk of response.body) {
    if (length + chunk.length > file.size) throw new HttpError(502,"library_bytes_unavailable");
    bytes.set(chunk,length);
    length += chunk.length;
  }
  if (length !== file.size || createHash(file.checksum.algorithm).update(bytes).digest("hex") !== file.checksum.value)
    throw new HttpError(502,"library_checksum_mismatch");
  return { data:bytes.toString("base64"), filename:ref.replace("/","-") + "." + file.format };
}
module.exports = { libraryFile,libraryDelivery };
