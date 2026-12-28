"use strict";

const { createHash } = require("node:crypto");
const { readFileSync, existsSync } = require("node:fs");
const path = require("node:path");
const { HttpError, badRequest } = require("./errors");

const packaged = path.join(__dirname, "materials.json");
const bytes = readFileSync(existsSync(packaged) ? packaged : path.join(__dirname, "../../_catalog/materials.json"));
const catalogVersion = createHash("sha256").update(bytes).digest("hex");
const { covers, officialDecks, pageFields, cleanWords } = require("./admin-content");
const { materials, textbookPages } = JSON.parse(bytes);
const records = new Map(materials.map(record => [record.id, record]));
const fields = { bookType:8, title: 500, description: 12000, author: 500, language: 80, subcategory: 150, category: 150, cover: 500, status: 30, url: 1000, source: 1000, badge: 100 };

const pages = Object.entries(textbookPages).map(([id,page]) => ({ id:"page:" + id,...pageFields(page) }));
const decks = officialDecks().map(d => ({ id:"deck:" + d.id, title:d.title, words:d.words }));
const sections = [...new Set(materials.flatMap(r => r.placements.map(p => p.section)))].sort();
const levels = [...new Set(materials.flatMap(r => r.levels))].sort();
const standards = ["2.0","3.0"];
const categories = [...new Set(materials.map(r => r.category))].sort();
const lists = {levels,standards,tags:null};
const templateCovers = [
  "images/icons/bamboo.svg", "images/icons/plum-blossom.svg",
  "images/icons/lantern-round.svg", "images/icons/fan.svg"
];
const intakeCategories = Object.fromEntries(categories.map(category => [category,
  [...new Set(materials.filter(r => r.category === category && r.placements.length && r.subcategory !== "resources")
    .map(r => r.subcategory))].sort()
]));
const intakeSections = Object.fromEntries(Object.entries(intakeCategories).flatMap(([category, subcategories]) =>
  subcategories.map(subcategory => [
    category + "/" + subcategory,
    [...new Set(materials.filter(r => r.category === category && r.subcategory === subcategory)
      .flatMap(r => r.placements.filter(p => p.style !== "figure").map(p => p.section)))].sort()
  ])
));

// Пустые разделы тоже должны принимать первый материал.
for (const [key, destinations] of Object.entries(require("./library-sections.json"))) {
  const [category, subcategory] = key.split("/");
  if (!categories.includes(category)) categories.push(category);
  const choices = intakeCategories[category] ??= [];
  if (!choices.includes(subcategory)) choices.push(subcategory);
  intakeSections[key] = [...new Set([...(intakeSections[key] || []), ...destinations])].sort();
  for (const section of destinations) if (!sections.includes(section)) sections.push(section);
}

const csca = require("./csca.json");
if (!categories.includes("csca")) categories.push("csca");
intakeCategories.csca = Object.keys(csca.subjects);
for (const subject of intakeCategories.csca) {
  const key = "csca/" + subject;
  intakeSections[key] = Object.keys(csca.groups).map(group => key + "#" + group);
  for (const section of intakeSections[key]) if (!sections.includes(section)) sections.push(section);
}

function sourceFor(id) {
  return records.get(id) || [...pages,...decks].find(r => r.id === id);
}
function emptyMaterial(id, date) {
  return { id,title:"Новый материал",description:"",category:"additional",subcategory:"books",levels:[],standards:[],
    author:null,source:null,cover:null,tags:[],added:date,updated:date,access:"public",status:"draft",files:[],placements:[] };
}
function editable(record) {
  if (record.id.startsWith("page:") || record.id.startsWith("deck:")) {
    const { id, ...values } = record;
    return values;
  }
  return { ...Object.fromEntries(Object.keys(fields).map(key => [key, record[key] ?? ""])), placements:record.placements, levels:record.levels, standards:record.standards, tags:record.tags };
}

function patchFor(record, input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw badRequest("invalid_fields");
  const patch = {};
  const allowed = editable(record);
  const targetStatus = input.status ?? record.status;
  const targetUrl = input.url ?? record.url;
  if (record.files && targetStatus === "published" && !record.files.length &&
      (typeof targetUrl !== "string" || !targetUrl.trim())) throw badRequest("invalid_status");
  for (const [key, value] of Object.entries(input)) {
    if (JSON.stringify(value) === JSON.stringify(allowed[key])) continue;
    if (key === "placements" && record.placements) {
      if (!Array.isArray(value) || value.length > 100 || value.some(p => !p || !sections.includes(p.section) ||
        !Number.isSafeInteger(p.order) || p.order < 0) || new Set(value.map(p => p.section)).size !== value.length) throw badRequest("invalid_placements");
      patch[key] = value.map(p => ({ ...(record.placements.find(old => old.section === p.section) || {}), section:p.section, order:p.order }));
      continue;
    }
    if (key === "words" && record.id.startsWith("deck:")) { patch.words = cleanWords(value); continue; }
    if (record.files && Object.hasOwn(lists,key)) {
      if (!Array.isArray(value) || value.length > 50 || value.some(v => typeof v !== "string" || !v.trim() ||
        v.length > 100 || /[<>\u0000-\u001f]/u.test(v) || (lists[key] && !lists[key].includes(v)))) throw badRequest("invalid_fields");
      patch[key] = [...new Set(value.map(v => v.trim()))];
      continue;
    }
    if (key === "bookType" && !["","textbook","workbook","other"].includes(value)) throw badRequest("invalid_fields");
    if (key === "status" && !["published","draft","archived"].includes(value)) throw badRequest("invalid_status");
    if (key === "url" && value) {
      let url;
      try { url = new URL(value); } catch { throw badRequest("invalid_url"); }
      if (record.access !== "public" || record.files.length || url.protocol !== "https:" || url.username || url.password ||
        url.hostname.endsWith("storage.yandexcloud.net") || [...url.searchParams.keys()].some(k => k.toLowerCase().startsWith("x-amz-")))
        throw badRequest("invalid_url");
    }
    if (key === "cover" && value && !covers.includes(value) && !templateCovers.includes(value)) throw badRequest("invalid_cover");
    if (!Object.hasOwn(allowed, key) || typeof value !== "string" || value.length > (fields[key] || 4000) ||
        /[<>\u0000-\u0008]/u.test(value) || (["category", "subcategory", "title"].includes(key) && !value.trim())) {
      throw badRequest("invalid_fields");
    }
    const clean = value.trim();
    if (clean !== (record[key] ?? "")) patch[key] = clean || (record[key] === null ? null : "");
  }
  const next = {...record,...patch};
  if (next.category === "csca" || next.placements?.some(p => p.section.startsWith("csca/"))) {
    if (next.category !== "csca" || !next.placements?.length ||
        next.placements.some(p => !intakeSections["csca/" + next.subcategory]?.includes(p.section)))
      throw badRequest("invalid_placements");
  }
  return patch;
}

async function libraryAdmin(req, store, actor, readJson) {
  const root = "/admin/v1/library/materials";
  const { method, path: route } = req;
  if (route === "/admin/v1/library/structure" && method === "GET") {
    const additions = (await store.releaseDrafts()).filter(d => d.id.startsWith("deck:") && d.patch.create && !sourceFor(d.id));
    return { pages,decks:[...decks,...additions.map(d => d.patch.create)],covers,sections };
  }
  if (route === root && method === "POST") {
    const { id,kind } = readJson(req);
    if (!/^[0-9a-f-]{36}$/.test(id || "") || !["material","deck"].includes(kind)) throw badRequest("invalid_id");
    const key = kind === "deck" ? "deck:" + id : id;
    if (sourceFor(key)) throw new HttpError(409,"id_exists");
    const created = kind === "deck" ? { id:key,title:"Новая колода",words:[] } : emptyMaterial(id,new Date().toISOString().slice(0,10));
    await store.saveAdminDraft(key,actor,catalogVersion,0,{ create:created });
    return { id:key };
  }
  if (route === root && method === "GET") {
    const { q = "", status = "", category = "", offset = "0" } = req.query || {};
    const start = Number(offset);
    if (!Number.isSafeInteger(start) || start < 0 || typeof q !== "string" || q.length > 200) throw badRequest("invalid_query");
    const query = q.toLowerCase().trim();
    const additions = store.releaseDrafts ? (await store.releaseDrafts()).filter(d => d.patch.create && !d.id.includes(":") && !records.has(d.id)).map(d => ({...d.patch.create,status:"draft",unpublished:true,revision:d.revision})) : [];
    const filtered = [...materials,...additions].filter(row => (!status || row.status === status) && (!category || row.category === category) &&
      [row.title, row.id, row.category, row.author, ...row.tags].some(v => String(v ?? "").toLowerCase().includes(query)));
    return { csca, categories:[...new Set([...categories,...additions.map(r=>r.category)])], total: filtered.length, items: filtered.slice(start, start + 40).map(({ id, title, status, category, unpublished, revision, placements, files, access }) =>
      ({ id, title, status, category, unpublished, revision, access, section:placements[0]?.section, managed:files[0]?.managed === true })), next: start + 40 < filtered.length ? start + 40 : null };
  }
  let id;
  try { id = decodeURIComponent(route.slice(root.length + 1)); }
  catch { throw badRequest("invalid_id"); }
  const draft = await store.getAdminDraft(id);
  const record = sourceFor(id) || draft?.patch.create;
  if (!route.startsWith(root + "/") || !record) throw new HttpError(404, "not_found");
  if (method === "GET") {
    const differs = draft && draft.base !== catalogVersion && (draft.patch.create
      ? sourceFor(id) && Object.entries(draft.patch.create).some(([k,v]) => k !== "status" && JSON.stringify(record[k] ?? null) !== JSON.stringify(v))
      : Object.entries(draft.patch).some(([k,v]) => JSON.stringify(record[k] ?? null) !== JSON.stringify(v)));
    const attachments = (draft?.patch.files || record.files || []).map(({id,format,size,checksum}) => ({id,format,size,checksum}));
    return { id, csca, unpublished:!sourceFor(id), attachments, lists, coverAsset: draft?.patch.coverAsset === undefined ? record.coverAsset : draft.patch.coverAsset, fileCount:(draft?.patch.files || record.files || []).length, requiresRebase:Boolean(differs), fields: editable(record), status: record.status, access: draft?.patch.access || record.access,
      covers:[...covers,...templateCovers],sections,base: catalogVersion, draft: draft ? { ...draft,patch: draft.patch.create ? {} : Object.fromEntries(Object.entries(draft.patch).filter(([k]) => Object.hasOwn(editable(record),k))) } : null };
  }
  if (method !== "PUT") throw new HttpError(405, "method_not_allowed");
  const { base, revision, fields: input, rebaseFrom } = readJson(req);
  if (base !== catalogVersion) throw new HttpError(409, "catalog_changed");
  if (!Number.isSafeInteger(revision) || revision < 0) throw badRequest("invalid_revision");
  if (draft && draft.base !== base) {
    const delta = draft.patch.create || draft.patch;
    const applied = Object.entries(delta).every(([k,v]) => (draft.patch.create && k === "status") || JSON.stringify(record[k] ?? null) === JSON.stringify(v));
    if (!applied && (rebaseFrom !== draft.base || Object.hasOwn(delta,"audience"))) throw new HttpError(409,"catalog_changed");
  }
  const effective = { ...record,files:draft?.patch.files || record.files,access:draft?.patch.access || record.access };
  const patch = patchFor(effective,input);
  for (const k of ["files","access"]) {
    if (draft?.patch[k] !== undefined && JSON.stringify(record[k]) !== JSON.stringify(draft.patch[k])) patch[k] = draft.patch[k];
  }
  if (patch.cover) patch.coverAsset = null;
  else if (draft?.patch.coverAsset !== undefined) patch.coverAsset = draft.patch.coverAsset;
  if (draft?.patch.audience && draft.patch.audience !== record.audience) patch.audience = draft.patch.audience;
  return store.saveAdminDraft(id, actor, base, revision, draft?.patch.create && !sourceFor(id) ? { create:{ ...record,...patch } } : patch,draft?.base);
}
module.exports = { sourceFor, catalogVersion, libraryAdmin, emptyMaterial, patchFor,
  intakeOptions: { csca,levels,standards,categories:intakeCategories,sections:intakeSections,covers:templateCovers },
  inventory: () => materials };
