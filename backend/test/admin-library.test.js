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

test("textbook pages and new official decks use versioned drafts",async () => {
  const drafts = new Map();
  const store = { releaseDrafts:async () => [...drafts.values()], getAdminDraft:async id => drafts.get(id) || null,
    saveAdminDraft:async (id,actor,base,rev,patch) => {
      drafts.set(id,{ id,base,revision:rev+1,patch }); return {revision:rev+1};
    } };
  const make = async (method,path,input) => libraryAdmin({ method,path },store,"editor",() => input);
  const structure = await make("GET","/admin/v1/library/structure");
  assert.ok(structure.pages.length);
  const p = root + "/" + encodeURIComponent(structure.pages[0].id);
  const page = await make("GET",p);
  await make("PUT",p,{ revision:0,base:page.base,fields:{lead:"Описание серии"} });
  const {id} = await make("POST",root,{ id:require("node:crypto").randomUUID(),kind:"deck" });
  const deck = await make("GET",root + "/" + id);
  const words = [{ hanzi:"字",pinyin:"zì",translation:"иероглиф" }];
  await make("PUT",root + "/" + id,{ revision:1,base:deck.base,fields:{title:"Слова",words} });
  assert.deepEqual((await make("GET",root + "/" + id)).fields.words,words);
});

test("materials can be filtered and saved with course metadata", async () => {
  const store = {getAdminDraft:async () => null,saveAdminDraft:async (...args) => args};
  const page = await libraryAdmin({path:root,method:"GET",query:{category:"additional"}},store);
  assert.ok(page.items.length);
  assert.ok(page.items.every(item => item.category === "additional"));
  const path = root + "/" + page.items[0].id;
  const item = await libraryAdmin({method:"GET",path},store);
  const save = fields => libraryAdmin({method:"PUT",path},store,"editor",() => ({base:item.base,revision:0,fields}));
  assert.deepEqual((await save({tags:["учебник","учебник"]}))[4].tags,["учебник"]);
  await assert.rejects(save({standards:["4.0"]}),{status:400});
});
