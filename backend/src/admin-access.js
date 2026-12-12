"use strict";
const files = require("./library-files.json");
const { HttpError, badRequest } = require("./errors");
async function accessAdmin(req, store, actor, library, readJson) {
  const root = "/admin/v1/access";
  if (req.path === root && req.method === "GET") return { files: Object.keys(files) };
  const ref = req.path.slice(root.length + 1);
  if (!Object.hasOwn(files, ref)) throw new HttpError(404, "not_found");
  if (req.method !== "PUT" && req.method !== "GET") throw new HttpError(405, "method_not_allowed");
  const input = req.method === "PUT" ? readJson(req) : req.query || {};
  const { user, allowed, revision } = input;
  if (typeof user !== "string" || !/^[a-f0-9-]{36}$/.test(user)) throw badRequest("invalid_user");
  if (!await store.getUser(user)) throw new HttpError(404, "user_not_found");
  if (req.method === "GET") {
    const row = await store.getFileGrant(ref, user);
    return row || { allowed: library.grants?.[ref]?.includes(user) === true, revision: 0 };
  }
  if (typeof allowed !== "boolean" || !Number.isSafeInteger(revision) || revision < 0) throw badRequest("invalid_grant");
  return store.setFileGrant(ref, user, allowed, revision, actor);
}
module.exports = { accessAdmin };
