"use strict";

const aws4 = require("aws4");
const files = require("./library-files.json");
const { HttpError } = require("./errors");

// Bindings and per-file grants exist only in the Function environment.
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

module.exports = { libraryFile };
