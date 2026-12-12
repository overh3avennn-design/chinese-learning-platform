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
