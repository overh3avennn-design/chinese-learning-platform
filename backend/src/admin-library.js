"use strict";

const { createHash } = require("node:crypto");
const { readFileSync, existsSync } = require("node:fs");
const path = require("node:path");
const { HttpError, badRequest } = require("./errors");

const packaged = path.join(__dirname, "materials.json");
const bytes = readFileSync(existsSync(packaged) ? packaged : path.join(__dirname, "../../_catalog/materials.json"));
const catalogVersion = createHash("sha256").update(bytes).digest("hex");
const { materials } = JSON.parse(bytes);
const records = new Map(materials.map(record => [record.id, record]));
const fields = { title: 500, description: 12000, author: 500, subcategory: 150, category: 150 };

function editable(record) {
  return Object.fromEntries(Object.keys(fields).map(key => [key, record[key] ?? ""]));
}

function patchFor(record, input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw badRequest("invalid_fields");
  const patch = {};
  for (const [key, value] of Object.entries(input)) {
    if (!Object.hasOwn(fields, key) || typeof value !== "string" || value.length > fields[key] ||
        /[<>\u0000-\u0008]/u.test(value) || (["category", "title"].includes(key) && !value.trim())) {
      throw badRequest("invalid_fields");
    }
    const clean = value.trim();
    if (clean !== (record[key] ?? "")) patch[key] = clean || (record[key] === null ? null : "");
  }
  return patch;
}

async function libraryAdmin(req, store, actor, readJson) {
  const root = "/admin/v1/library/materials";
  const { method, path: route } = req;
  if (route === root && method === "GET") {
    const { q = "", status = "", offset = "0" } = req.query || {};
    const start = Number(offset);
    if (!Number.isSafeInteger(start) || start < 0 || typeof q !== "string" || q.length > 200) throw badRequest("invalid_query");
    const query = q.toLowerCase().trim();
    const filtered = materials.filter(row => (!status || row.status === status) &&
      [row.title, row.id, row.category, row.author].some(v => String(v ?? "").toLowerCase().includes(query)));
    return { total: filtered.length, items: filtered.slice(start, start + 40).map(({ id, title, status, category }) =>
      ({ id, title, status, category })), next: start + 40 < filtered.length ? start + 40 : null };
  }
  const id = route.slice(root.length + 1);
  const record = records.get(id);
  if (!route.startsWith(root + "/") || !record) throw new HttpError(404, "not_found");
  if (method === "GET") {
    const draft = await store.getAdminDraft(id);
    return { id, fields: editable(record), status: record.status, access: record.access,
      base: catalogVersion, draft };
  }
  if (method !== "PUT") throw new HttpError(405, "method_not_allowed");
  const { base, revision, fields: input } = readJson(req);
  if (base !== catalogVersion) throw new HttpError(409, "catalog_changed");
  if (!Number.isSafeInteger(revision) || revision < 0) throw badRequest("invalid_revision");
  return store.saveAdminDraft(id, actor, base, revision, patchFor(record, input));
}
module.exports = { catalogVersion, libraryAdmin, inventory: () => materials };
