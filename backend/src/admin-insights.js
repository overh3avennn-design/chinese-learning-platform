"use strict";
const { inventory } = require("./admin-library");
const { HttpError } = require("./errors");


async function probe(name, url, expected, json, fetcher) {
  const started = Date.now();
  try {
    const response = await fetcher(url, { method: json ? "GET" : "HEAD", redirect: "error", signal: AbortSignal.timeout(3500) });
    const ok = response.status === expected && (!json || json(await response.json()));
    return { name, ok, http: response.status, ms: Date.now() - started };
  } catch { return { name, ok: false, ms: Date.now() - started }; }
}

async function health({ fetcher = fetch,store,deployedSha } = {}) {
  const started = Date.now();
  const pages = "https://overh3avennn-design.github.io/chinese-learning-platform/";
  const [results, provider] = await Promise.all([
    Promise.all([
      probe("GitHub Pages",pages,200,null,fetcher),
      probe("Версия Pages",pages + "release.json",200,b => Boolean(deployedSha && b.sha === deployedSha),fetcher),
      probe("Telegram Worker","https://chinese-form.overh3avennn.workers.dev/health",200,b => b.ready === true,fetcher),
      probe("AI Worker","https://chinese-ai.overh3avennn.workers.dev/",200,b => b.ready === true,fetcher),
      probe("Публичный Object Storage","https://storage.yandexcloud.net/chineasy-public/" +
        inventory().flatMap(r => r.files).find(file => file?.storage?.bucket === "chineasy-public").storage.key,200,null,fetcher)
    ]),
    store?.latestAIHealth?.().catch(() => null)
  ]);
  return { checked:new Date().toISOString(),results:[
    { name:"Backend, YDB, авторизация",ok:true }, ...results,
    { name:"AI API · последний вызов",ok:provider?.ok ?? null,observed:provider?.observed }
  ], elapsed:Date.now()-started };
}

async function inspectFile(id, index, bindings, fetcher = fetch) {
  const file = inventory().find(row => row.id === id)?.files?.[index];
  if (!file) throw new HttpError(404, "not_found");
  const binding = file.storage || bindings?.[id + "/" + file.id];
  if (!binding || !["chineasy-private", "chineasy-public"].includes(binding.bucket) || typeof binding.key !== "string")
    throw new HttpError(422, "missing_binding");
  const encoded = binding.key.split("/").map(encodeURIComponent).join("/");
  if (binding.key.split("/").some(part => !part || part === "." || part === "..")) throw new HttpError(422, "invalid_binding");
  const url = "https://storage.yandexcloud.net/" + binding.bucket + "/" + encoded;
  const privateFile = binding.bucket === "chineasy-private";
  const result = await probe("Object Storage", url, privateFile ? 403 : 200, null, fetcher);
  return { ...result, check: privateFile ? "anonymous_denial" : "anonymous_read" };
}

function storageInventory() {
  const rows = inventory().flatMap(r => (r.files || []).map((f, index) => ({ material: r.id, index, title: r.title,
    file: f.id, access: r.access, size: f.size ?? null, sum: f.checksum?.value || null })));
  const counts = new Map();
  for (const row of rows) if (row.sum) counts.set(row.sum, (counts.get(row.sum) || 0) + 1);
  return { indexed: rows.length, bytes: rows.reduce((n, r) => n + (r.size || 0), 0),
    unknown: rows.filter(r => r.size === null).length, items: rows.map(r => ({ ...r, duplicate: counts.get(r.sum) > 1 })) };
}

function materialForLink(href) {
  if (typeof href !== "string" || href.length > 1024) return null;
  let url;
  try { url = new URL(href); } catch { return null; }
  if (url.protocol !== "https:" || url.hostname !== "storage.yandexcloud.net") return null;
  let path;
  try { path = decodeURI(url.pathname); } catch { return null; }
  return inventory().find(row => row.access === "public" && row.files?.some(file => file.storage &&
    path === "/" + file.storage.bucket + "/" + file.storage.key))?.id || null;
}

function analyticsSubject(id, secret) {
  return id ? require("node:crypto").createHmac("sha256", secret).update("analytics:" + id).digest("hex") : null;
}

module.exports = { health, inspectFile, storageInventory, materialForLink, analyticsSubject };
