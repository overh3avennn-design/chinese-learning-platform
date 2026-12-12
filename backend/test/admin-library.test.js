"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { libraryAdmin } = require("../src/admin-library");
const root = "/admin/v1/library/materials";

test("catalog pagination and draft validation use the published material ID", async () => {
  const store = { getAdminDraft: async () => null, saveAdminDraft: async (...args) => args };
  const page = await libraryAdmin({ path: root, method: "GET", query: {} }, store);
  assert.equal(page.items.length, 40);
  const id = page.items[0].id;
  const path = root + "/" + id;
  const item = await libraryAdmin({ method: "GET", path }, store);
  const save = data => libraryAdmin({ method: "PUT", path }, store, "editor", () => data);
  const data = { base: item.base, revision: 0, fields: { ...item.fields, title: "Новое название" } };
  assert.deepEqual((await save(data))[4], { title: "Новое название" });
  await assert.rejects(save({ ...data, base: "old" }), { status: 409 });
  await assert.rejects(save({ ...data, fields: { access: "public" } }), { status: 400 });
});
