"use strict";
const files = require("./library-files.json");
const { catalogVersion, sourceFor } = require("./admin-library");
const { HttpError, badRequest } = require("./errors");
async function accessAdmin(req, store, actor, library, readJson) {
  const root = "/admin/v1/access";
  if (req.path === root && req.method === "GET") return { files: Object.keys(files), metadata:files };
  const ref = req.path.slice(root.length + 1);
  if (!Object.hasOwn(files, ref)) throw new HttpError(404, "not_found");
  if (req.method !== "PUT" && req.method !== "GET") throw new HttpError(405, "method_not_allowed");
  const input = req.method === "PUT" ? readJson(req) : req.query || {};
  const { user, allowed, revision } = input;
  if (input.policy === true || input.policy === "true") {
    const id = ref.split("/")[0];
    const record = sourceFor(id);
    if (!record || record.access !== "private") throw new HttpError(409,"catalog_changed");
    const draft = await store.getAdminDraft(id);
    if (req.method === "GET") return { current:files[ref].audience || "individual",
      proposed:draft?.patch.audience || record.audience || "individual",revision:draft?.revision || 0 };
    if (!["individual","registered"].includes(input.audience) || !Number.isSafeInteger(revision) || revision < 0 ||
        !input.confirmed || (draft && draft.base !== catalogVersion)) throw badRequest("invalid_policy");
    const patch = { ...draft?.patch,audience:input.audience };
    return store.saveAdminDraft(id,actor,catalogVersion,revision,patch);
  }
  if (typeof user !== "string" || !/^[a-f0-9-]{36}$/.test(user)) throw badRequest("invalid_user");
  if (!await store.getUser(user)) throw new HttpError(404, "user_not_found");
  if (req.method === "GET") {
    const row = await store.getFileGrant(ref, user);
    return row || { allowed: files[ref].audience === "registered" || library.grants?.[ref]?.includes(user) === true, revision: 0 };
  }
  if (typeof allowed !== "boolean" || !Number.isSafeInteger(revision) || revision < 0) throw badRequest("invalid_grant");
  return store.setFileGrant(ref, user, allowed, revision, actor);
}
module.exports = { accessAdmin };
