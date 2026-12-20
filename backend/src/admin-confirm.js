"use strict";
const crypto = require("node:crypto");
const {signToken,verifyToken} = require("./jwt");
const {HttpError,badRequest} = require("./errors");

function rolesFor(method,path) {
  if (method === "PUT" && path === "/admin/v1/upload-limits") return ["owner"];
  if (method === "PUT" && /^\/admin\/v1\/users\/[a-f0-9-]+$/.test(path)) return ["owner"];
  if (method === "PUT" && (path === "/admin/v1/settings" || path === "/admin/v1/ai" ||
      path.startsWith("/admin/v1/ai/limits/") || path.startsWith("/admin/v1/access/"))) return ["owner","administrator"];
  if (method === "PUT" && path === "/admin/v1/decks") return ["owner","moderator"];
  if (method === "POST" && path === "/admin/v1/releases") return ["owner","publisher"];
  if (method === "POST" && ["/admin/v1/uploads/intake","/admin/v1/uploads/attach","/admin/v1/uploads/detach","/admin/v1/uploads/cover"].includes(path)) return ["owner","editor"];
  return null;
}
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])]));
}
function scope(actor,role,method,path,body) {
  return crypto.createHash("sha256").update(JSON.stringify([actor,role,method,path,canonical(body)])).digest("hex");
}
function key(secret) { return crypto.createHmac("sha256",secret).update("confirm-admin-v1").digest("hex"); }
function issue(actor,role,input,secret,now) {
  const {method,target,payload} = input;
  if (typeof target !== "string" || !payload || typeof payload !== "object" || Array.isArray(payload) || Object.hasOwn(payload,"confirmation"))
    throw badRequest("invalid_confirmation");
  if (!rolesFor(method,target)?.includes(role)) throw new HttpError(403,"admin_denied");
  return signToken(scope(actor,role,method,target,payload),key(secret),{now,ttl:120});
}
function check(actor,role,req,body,secret,now) {
  const roles = rolesFor(req.method,req.path);
  if (!roles) return;
  if (!roles.includes(role)) throw new HttpError(403,"admin_denied");
  const {confirmation,...data} = body;
  try {
    if (verifyToken(confirmation,key(secret),{now}).sub === scope(actor,role,req.method,req.path,data)) return;
  } catch { /* Missing, expired and malformed confirmations need the same UI action. */ }
  throw new HttpError(409,"confirmation_required");
}
module.exports = {rolesFor,issue,check};
