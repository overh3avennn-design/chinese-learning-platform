"use strict";
const crypto = require("node:crypto");
const { signToken,verifyToken } = require("./jwt");
const { HttpError,badRequest } = require("./errors");
const { sourceFor,catalogVersion } = require("./admin-library");
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const scanKey = secret => crypto.createHmac("sha256",secret).update("upload-scan-v1").digest("hex");

async function scanUpload(body, actor, store, config, now) {
  if (!uuid.test(body.id || "")) throw badRequest("invalid_upload_id");
  const u = await store.getUpload(body.id);
  if (!u || u.actor !== actor) throw new HttpError(404,"upload_not_found");
  if (u.state === "verified") return {state:u.state,sha256:u.sha256};
  if (u.state === "scanning" && now < u.started + 900000) return {state:u.state};
  if (body.status === true) return {state:u.state === "scanning" ? "expired" : u.state,reason:u.reason};
  if (!["quarantined","scanning","rejected","scan_error"].includes(u.state)) throw new HttpError(409,"upload_not_complete");
  if (!config.invokeScanner) throw new HttpError(503,"scanner_unconfigured");
  const owner = Boolean(config.adminOwnerId) && actor === config.adminOwnerId;
  const nonce = crypto.randomUUID();
  await store.saveUpload({...u,state:"scanning",nonce,started:now},u.revision);
  const ticket = signToken(u.id + "/" + nonce,scanKey(config.jwtSecret),{now,ttl:900});
  try {
    await config.invokeScanner({owner,id:u.id,size:u.size,format:u.format,parts:u.parts.map(p=>p.sum),analyze:body.analyze === true,token:ticket.token},nonce);
  } catch {
    // An ambiguous network error can mean the scanner accepted the job. Keep its valid lease.
    throw new HttpError(503,"scanner_dispatch_unconfirmed");
  }
  return {state:"scanning"};
}

async function scanResult(body,store,config,now) {
  const sub = verifyToken(body.token,scanKey(config.jwtSecret),{now}).sub;
  const [id,nonce] = sub.split("/");
  if (!uuid.test(id) || id !== body.id) throw new HttpError(403,"scan_denied");
  const u = await store.getUpload(id);
  if (!u || u.nonce !== nonce) throw new HttpError(409,"scan_replaced");
  if (body.check === true) return { active:u.state === "scanning" };
  if (u.state !== "scanning") return {recorded:true};
  if (body.retry === true) {
    await store.saveUpload({...u,state:"scan_error",reason:"scanner_unavailable"},u.revision);
    return {recorded:true};
  }
  if (body.rejected !== true && !/^[a-f0-9]{64}$/.test(body.sha256 || "")) throw badRequest("invalid_scan");
  const evidence = body.rejected === true ? undefined : require("./admin-intake").cleanEvidence(body.evidence);
  await store.saveUpload({...u,evidence,reason:body.rejected && /^[a-z_]{1,40}$/.test(body.reason || "") ? body.reason : undefined,state:body.rejected ? "rejected" : "verified",sha256:body.rejected ? null : body.sha256},u.revision);
  return {recorded:true};
}

function managedFile(upload, material, access) {
  const id = "file-" + upload.sha256.slice(0,20);
  const file = { id,format:upload.format,size:upload.size,managed:true,checksum:{algorithm:"sha256",value:upload.sha256},
    path:"library/materials/" + material + "/" + id + "." + upload.format };
  if (access === "public") file.storage = { bucket:"chineasy-public",key:"catalog/" + upload.sha256 + "." + upload.format };
  return file;
}

async function attachFile(body,actor,store) {
  const { material,id,access,revision } = body;
  if (!uuid.test(id || "") || !/^[a-z0-9-]{1,100}$/.test(material || "") ||
    !["public","private"].includes(access) || !Number.isSafeInteger(revision) || revision<0)
    throw badRequest("invalid_attachment");
  const u = await store.getUpload(id);
  if (!u || u.actor !== actor || u.state !== "verified") throw new HttpError(409,"verification_required");
  const draft = await store.getAdminDraft(material);
  if (draft && draft.base !== catalogVersion) throw new HttpError(409,"catalog_changed");
  const original = sourceFor(material) || draft?.patch.create;
  if (!original) throw new HttpError(404,"not_found");
  const item = {...original,...(draft?.patch.create || draft?.patch)};
  if (item.url || (item.files.length && item.access !== access)) throw new HttpError(409,"mixed_access");
  const file = managedFile(u, material, access);
  const files = item.files.filter(f => f.id !== file.id);
  files.push(file);
  const patch = draft?.patch.create ? {create:{...item,files,access}} : {...draft?.patch,files,access};
  return store.saveAdminDraft(material,actor,catalogVersion,revision,patch);
}
async function setCover(body,actor,store) {
  const { material,id,revision } = body;
  if (!/^[a-z0-9-]{1,100}$/.test(material || "") || (id && !uuid.test(id)) ||
    !Number.isSafeInteger(revision) || revision < 0) throw badRequest("invalid_attachment");
  const draft = await store.getAdminDraft(material);
  if (draft && draft.base !== catalogVersion) throw new HttpError(409,"catalog_changed");
  const original = sourceFor(material) || draft?.patch.create;
  if (!original) throw new HttpError(404,"not_found");
  let coverAsset = null;
  if (id) {
    const upload = await store.getUpload(id);
    if (!upload || upload.actor !== actor || upload.state !== "verified") throw new HttpError(409,"verification_required");
    if (!["png","jpg","jpeg"].includes(upload.format) || upload.size > 2 * 1024 * 1024)
      throw badRequest("invalid_cover");
    coverAsset = {format:upload.format,size:upload.size,sha256:upload.sha256};
  }
  const cover = coverAsset ? null : original.cover;
  const patch = draft?.patch.create ? {create:{...draft.patch.create,cover,coverAsset}} : {...draft?.patch,cover,coverAsset};
  return store.saveAdminDraft(material,actor,catalogVersion,revision,patch);
}

async function detachFile(body,actor,store) {
  const { material,file,revision } = body;
  if (!/^[a-z0-9-]{1,100}$/.test(material || "") || !/^[a-z0-9-]{1,100}$/.test(file || "") ||
    !Number.isSafeInteger(revision) || revision < 0) throw badRequest("invalid_attachment");
  const draft = await store.getAdminDraft(material);
  if (draft && draft.base !== catalogVersion) throw new HttpError(409,"catalog_changed");
  const original = sourceFor(material) || draft?.patch.create;
  if (!original) throw new HttpError(404,"not_found");
  const item = {...original,...(draft?.patch.create || draft?.patch)};
  const files = item.files.filter(f => f.id !== file);
  if (files.length === item.files.length) throw new HttpError(404,"not_found");
  // An empty material can still be edited but cannot remain on the site.
  const status = !files.length && !item.url && item.status === "published" ? "archived" : item.status;
  const patch = draft?.patch.create ? {create:{...item,files,status}} : {...draft?.patch,files,status};
  return store.saveAdminDraft(material,actor,catalogVersion,revision,patch);
}
module.exports = {scanUpload,scanResult,attachFile,detachFile,setCover,managedFile};
