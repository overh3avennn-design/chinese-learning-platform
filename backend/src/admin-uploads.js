"use strict";
const { createHash } = require("node:crypto");
const { HttpError, badRequest } = require("./errors");

const policy = require("./upload-policy");
const PART = 6 * 1024 * 1024;
const BLOCK = 384 * 1024;
const formats = new Set(["pdf","mp3","mp4","docx","pptx","jpg","jpeg","png"]);
const day = 86400000;
function signature(bytes, format) {
  if (format === "pdf") return bytes.subarray(0,5).toString() === "%PDF-";
  if (format === "mp3") return bytes.subarray(0,6).toString("hex") === "494433030000";
  if (format === "mp4") return bytes.subarray(4,8).toString() === "ftyp";
  if (format === "png") return bytes.subarray(0,8).toString("hex") === "89504e470d0a1a0a";
  if (format === "jpg" || format === "jpeg") return bytes.subarray(0,3).toString("hex") === "ffd8ff";
  return bytes.subarray(0,4).toString("hex") === "504b0304";
}
function info(upload) {
  return { id: upload.id, state: upload.state, parts: upload.parts.map(p => p.sum), partSize: PART, blockSize: BLOCK, expires: upload.expires };
}

async function uploads(action, input, actor, store, s3, now, limits = policy.maximum) {
  const { id } = input;
  if (typeof id !== "string" || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id)) throw badRequest("invalid_upload_id");
  const dest = id + "/document";
  let u = await store.getUpload(id);
  if (u && u.actor !== actor) throw new HttpError(403, "upload_denied");
  if (u && now >= u.expires) throw new HttpError(410, "upload_expired");
  if (action === "start") {
    const { size, format } = input;
    const maximum = (format === "mp4" ? policy.maximum.videoMiB : policy.maximum.documentMiB) * 1024 ** 2;
    if (!formats.has(format) || !Number.isSafeInteger(size) || size <= 0 || size > maximum) throw badRequest("invalid_upload");
    policy.checkSize(input,limits);
    if (u) {
      if (u.size !== size || u.format !== format) throw new HttpError(409, "upload_changed");
      return info(u);
    }
    const handle = await s3.initiate(dest);
    u = { id, actor, size, format, parts: [], state: "receiving", handle, expires: now + day, revision: 0 };
    try { await store.saveUpload(u, 0); }
    catch (err) { await s3.abort(dest, handle).catch(() => {}); throw err; }
    return info(u);
  }
  if (!u) throw new HttpError(404, "upload_not_found");
  if (action === "status") return info(u);
  if (action === "finish") {
    if (u.state === "quarantined") return info(u);
    if (u.parts.length !== Math.ceil(u.size / PART)) throw new HttpError(409, "parts_missing");
    await s3.finish(dest, u.handle, u.parts);
    u.state = "quarantined";
    await store.saveUpload(u, u.revision);
    return info(u);
  }
  if (u.state !== "receiving") throw new HttpError(409, "upload_closed");
  const { index, sum } = input;
  if (!Number.isInteger(index) || index < 0 || index >= Math.ceil(u.size / PART) ||
      typeof sum !== "string" || !/^[a-f0-9]{64}$/.test(sum)) throw badRequest("invalid_part");
  if (index < u.parts.length && u.parts[index].sum === sum) return { accepted: true };
  if (index !== u.parts.length) throw new HttpError(409, "upload_changed");
  const size = Math.min(PART, u.size - index * PART);
  const key = id + "/stage/" + index + "/" + sum;
  if (action === "url") return { url: s3.presign(key, size) };
  if (action === "block") {
    const { block, bytes } = input;
    if (!Number.isInteger(block) || block < 0 || block >= Math.ceil(size / BLOCK) || typeof bytes !== "string")
      throw badRequest("invalid_block");
    const buffer = Buffer.from(bytes, "base64");
    if (buffer.length !== Math.min(BLOCK, size - block * BLOCK) || buffer.toString("base64") !== bytes) throw badRequest("invalid_block");
    await s3.put(key + "/" + block, buffer);
    return { accepted: true };
  }
  if (action !== "verify") throw new HttpError(404, "not_found");
  const bytes = input.relay === true ? Buffer.concat(await Promise.all(
    Array.from({ length: Math.ceil(size / BLOCK) }, (_,i) => s3.read(key + "/" + i, Math.min(BLOCK, size - i * BLOCK)))))
    : await s3.read(key, size);
  if (createHash("sha256").update(bytes).digest("hex") !== sum || (!index && !signature(bytes, u.format)))
    throw new HttpError(422, "file_check_failed");
  // Reserve the digest with a CAS before sending bytes to the immutable sequence.
  if (u.pending && u.pending !== sum) throw new HttpError(409, "upload_changed");
  if (!u.pending) {
    const rev = u.revision;
    u.pending = sum;
    await store.saveUpload(u, rev);
    u.revision = rev + 1;
  }
  const etag = await s3.part(dest, u.handle, index + 1, bytes);
  u.parts.push({ etag, sum, size });
  delete u.pending;
  await store.saveUpload(u, u.revision);
  return { accepted: true };
}
module.exports = { uploads, signature, PART, BLOCK };
