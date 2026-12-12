"use strict";

const { HttpError, badRequest } = require("./errors");
const roles = ["member", "observer", "editor", "moderator", "publisher", "administrator"];
async function accountAdmin(req, store, actor, ownerId, readJson) {
  const { path, method, query } = req;
  const root = "/admin/v1/users";
  if (path === root && method === "GET") {
    const { q = "", after = "", role = "", status = "" } = query || {};
    if (typeof q !== "string" || q.length > 100 || typeof after !== "string" || after.length > 80) throw badRequest("invalid_query");
    if ((role && ![...roles,"owner"].includes(role)) || (status && !["active","blocked"].includes(status))) throw badRequest("invalid_filter");
    return store.listAccounts(q.trim(), after, ownerId,role,status);
  }
  const id = path.slice(root.length + 1);
  if (!path.startsWith(root + "/") || !/^[a-f0-9-]{36}$/.test(id)) throw new HttpError(404, "not_found");
  if (method !== "PUT") throw new HttpError(405, "method_not_allowed");
  const { role, status, revision, confirm } = readJson(req);
  if (id === actor || id === ownerId || actor !== ownerId) throw new HttpError(403, "admin_denied");
  if (confirm !== id || !roles.includes(role) || !["active", "blocked"].includes(status) ||
    !Number.isSafeInteger(revision) || revision < 0) throw badRequest("invalid_account_state");
  return store.setAccountState(id, actor, { role, status, revision });
}
module.exports = { accountAdmin };
