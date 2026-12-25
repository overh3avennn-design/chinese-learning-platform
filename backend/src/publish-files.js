"use strict";
const aws4 = require("aws4");
const {HttpError} = require("./errors");
const types = {pdf:"application/pdf",mp4:"video/mp4",mp3:"audio/mpeg",png:"image/png",jpg:"image/jpeg",jpeg:"image/jpeg",
  docx:"application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  pptx:"application/vnd.openxmlformats-officedocument.presentationml.presentation"};
async function publishFiles(manifest,credentials,transport = fetch) {
  const planned = manifest.changes.flatMap(c => (c.after.files || []).filter(f => f.managed && f.storage &&
    !c.before.files?.some(previous => previous.id === f.id && previous.checksum?.value === f.checksum?.value)));
  for (const change of manifest.changes) {
    const asset = change.after.coverAsset;
    if (!asset || asset.sha256 === change.before.coverAsset?.sha256) continue;
    if (!["png","jpg","jpeg"].includes(asset.format) || asset.size > 2*1024*1024) throw new HttpError(422,"invalid_cover");
    planned.push({size:asset.size,format:asset.format,checksum:{value:asset.sha256},
      storage:{bucket:"chineasy-public",key:"catalog/" + asset.sha256 + "." + asset.format}});
  }
  if (!planned.length) return;
  if (!credentials?.accessKeyId || !credentials.secretAccessKey) throw new HttpError(503,"publisher_storage_unconfigured");
  const host = "storage.yandexcloud.net";
  for (const f of planned) {
    const hash = f.checksum.value, name = hash + "." + f.format;
    if (!/^[a-f0-9]{64}$/.test(hash) || !Object.hasOwn(types,f.format) || f.storage.bucket !== "chineasy-public" ||
      f.storage.key !== "catalog/" + name) throw new HttpError(422,"invalid_public_object");
    const path = "/chineasy-public/catalog/" + name;
    const url = "https://" + host + path;
    const head = await transport(url,{method:"HEAD",redirect:"error",signal:AbortSignal.timeout(3500)});
    if (head.ok) {
      if (Number(head.headers.get("content-length")) !== f.size || head.headers.get("x-amz-meta-sha256") !== hash)
        throw new HttpError(409,"public_object_conflict");
      continue;
    }
    if (head.status !== 404 && head.status !== 403) throw new HttpError(502,"public_object_unavailable");
    const signed = aws4.sign({host,method:"PUT",path,service:"s3",region:"ru-central1",
      headers:{ "x-amz-copy-source":"/chineasy-private/verified/" + name, "x-amz-metadata-directive":"REPLACE",
        "x-amz-meta-sha256":hash,"Content-Type":types[f.format],"Content-Disposition":"inline" }},credentials);
    const copy = await transport(url,{method:"PUT",headers:signed.headers,redirect:"error",signal:AbortSignal.timeout(10000)});
    if (!copy.ok || !/<CopyObjectResult\b/.test(await copy.text())) throw new HttpError(502,"public_copy_failed");
    const verify = await transport(url,{method:"HEAD",redirect:"error",signal:AbortSignal.timeout(3500)});
    if (!verify.ok || Number(verify.headers.get("content-length")) !== f.size || verify.headers.get("x-amz-meta-sha256") !== hash)
      throw new HttpError(502,"public_copy_unverified");
  }
}
module.exports = {publishFiles};
