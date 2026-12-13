"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { inventory } = require("../src/admin-library");
const { materialForLink, analyticsSubject, inspectFile, storageInventory } = require("../src/admin-insights");
test("storage index exposes logical IDs and checks only server-resolved links", async () => {
  const { indexed, items } = storageInventory();
  assert.equal(indexed, items.length);
  const r = inventory().find(row => row.files?.some(f => f.storage?.bucket === "chineasy-public"));
  const i = r.files.findIndex(f => f.storage?.bucket === "chineasy-public");
  const { key } = r.files[i].storage;
  const url = "https://storage.yandexcloud.net/chineasy-public/" + key;
  assert.equal(materialForLink(url), r.id);
  assert.equal(materialForLink("https://example.org"), null);
  const check = await inspectFile(r.id, i, {}, async () => ({ status: 200 }));
  assert.equal(check.ok, true);
  assert.equal(analyticsSubject(null, "test"), null);
});
test("bucket inventory counts physical bytes and keeps keys private",async () => {
  const {bucketPage} = require("../src/admin-buckets");
  const sample = "<ListBucketResult><Contents><Key>private</Key><Size>19</Size></Contents><IsTruncated>true</IsTruncated><NextContinuationToken>opaque</NextContinuationToken></ListBucketResult>";
  const result = await bucketPage({bucket:"chineasy-private"},{accessKeyId:"fixture",secretAccessKey:"fixture"},
    async () => ({ok:true,text:async () => sample}));
  assert.equal(result.bytes,19);
  assert.equal(result.next,"opaque");
  assert.ok(!JSON.stringify(result).includes("private"));
});
test("health distinguishes current probes from a missing provider observation", async () => {
  const {health} = require("../src/admin-insights");
  const report = await health({deployedSha:"expected",fetcher:async url => {
    if (url.endsWith("release.json")) return Response.json({sha:"old"});
    if (url.includes("workers.dev")) return Response.json({ready:true});
    return new Response(null);
  }});
  assert.equal(report.results.find(r=>r.name === "Версия Pages").ok,false);
  assert.equal(report.results.find(r=>r.name.startsWith("AI API")).ok,null);
  assert.equal(report.results.find(r=>r.name === "Публичный Object Storage").ok,true);
});
