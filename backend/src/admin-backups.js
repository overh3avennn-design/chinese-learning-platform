"use strict";
const aws4 = require("aws4");
const crypto = require("node:crypto");
const {HttpError} = require("./errors");
const {sourceFor,catalogVersion} = require("./admin-library");
const host = "storage.yandexcloud.net";
const safeKey = key => typeof key === "string" && key.split("/").every(p => p && p!=="." && p!=="..");

function objectApi(credentials, transport = fetch) {
  if (!credentials?.accessKeyId || !credentials.secretAccessKey) throw new HttpError(503,"backup_unconfigured");
  return async (method,bucket,key,headers = {},body) => {
    if (!["chineasy-private","chineasy-public"].includes(bucket) || !safeKey(key)) throw new HttpError(422,"invalid_backup_object");
    const path = "/" + bucket + "/" + key.split("/").map(encodeURIComponent).join("/");
    const signed = aws4.sign({method,service:"s3",region:"ru-central1",host,path,headers,body},credentials);
    return transport("https://" + host + signed.path,{method,headers:signed.headers,body,redirect:"error",signal:AbortSignal.timeout(10000)});
  };
}
async function matchBytes(api,location,file) {
  const head = await api("HEAD",location.bucket,location.key);
  if (!head.ok || Number(head.headers.get("content-length")) !== file.size) throw new HttpError(409,"backup_source_changed");
  const tag = head.headers.get("etag") || "";
  const alg = file.checksum.algorithm;
  const sum = file.checksum.value;
  const verified = alg === "md5" ? tag.replaceAll('"',"") === sum : head.headers.get("x-amz-meta-sha256") === sum;
  if (!verified) {
    const read = await api("GET",location.bucket,location.key,{"If-Match":tag});
    if (!read.ok) throw new HttpError(409,"backup_source_changed");
    const hash = crypto.createHash(alg);
    for await (const chunk of read.body) hash.update(chunk);
    if (hash.digest("hex") !== sum) throw new HttpError(409,"backup_checksum_failed");
  }
  return tag;
}
function sources(changes,bindings) {
  const rows = [];
  for (const change of changes) {
    const record = sourceFor(change.id);
    for (const f of record?.files || []) {
      const ref = record.id + "/" + f.id;
      const location = f.storage || (f.managed ? {bucket:"chineasy-private",key:"verified/" + f.checksum.value + "." + f.format} : bindings?.[ref]);
      if (location) rows.push({ref,file:f,location});
      else if (record.access === "private" && record.status === "published") throw new HttpError(409,"backup_binding_missing");
      // Tracked images and other versioned site data are retained by the base Git commit.
    }
  }
  return rows;
}
async function backupStep(id,actor,store,config,transport) {
  if (!/^[a-f0-9-]{36}$/.test(id || "")) throw new HttpError(400,"invalid_release");
  const release = await store.getRelease(id);
  if (!release || release.state !== "review" || release.manifest.catalogVersion !== catalogVersion)
    throw new HttpError(409,"release_changed");
  const name = "release_backup:" + id;
  const {revision,value} = await store.getConfig(name,{index:0,ready:false});
  if (value.ready) return value;
  const rows = sources(release.manifest.changes,config.library?.bindings);
  const api = objectApi(config.backupCredentials,transport);
  if (value.index < rows.length) {
    const {file,location} = rows[value.index];
    const tag = await matchBytes(api,location,file);
    const target = "admin-backups/" + id + "/" + value.index;
    const copy = await api("PUT","chineasy-private",target,{ "x-amz-copy-source":"/" + location.bucket + "/" + location.key.split("/").map(encodeURIComponent).join("/"),
      "x-amz-copy-source-if-match":tag });
    if (!copy.ok || !/<CopyObjectResult\b/.test(await copy.text())) throw new HttpError(502,"backup_copy_failed");
    await matchBytes(api,{bucket:"chineasy-private",key:target},file);
    const next = {index:value.index+1,total:rows.length,ready:false};
    await store.saveConfig(name,next,revision,actor);
    return next;
  }
  const grants = {};
  for (const row of rows.filter(r=>r.location.bucket === "chineasy-private")) grants[row.ref] = await store.fileGrantsForBackup(row.ref);
  const manifest = { base:release.base,changes:release.manifest,objects:rows,grants };
  const key = "admin-backups/" + id + "/manifest.json";
  const bytes = Buffer.from(JSON.stringify(manifest));
  const saved = await api("PUT","chineasy-private",key,{"Content-Type":"application/json"},bytes);
  if (!saved.ok) throw new HttpError(502,"backup_manifest_failed");
  const sha256 = crypto.createHash("sha256").update(bytes).digest("hex");
  await matchBytes(api,{bucket:"chineasy-private",key},{size:bytes.length,checksum:{algorithm:"sha256",value:sha256}});
  const next = {index:rows.length,total:rows.length,ready:true,sha256};
  await store.saveConfig(name,next,revision,actor);
  return next;
}
module.exports = {backupStep,sources,matchBytes};
