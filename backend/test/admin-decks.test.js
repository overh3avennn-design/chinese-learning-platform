const test = require("node:test");
const assert = require("node:assert/strict");
const { filterDecks } = require("../src/admin-decks");
test("hidden decks disappear from every public collection", () => {
  const d = { id:"x",moderationKey:"abc" };
  assert.deepEqual(filterDecks({ decks:[d], folders:[{ id:"a",decks:["x"] }], catalog:[d] },["abc"]),
    { decks:[],folders:[],catalog:[] });
});
test("moderators can resolve reports for a removed public deck without retrieving private data",async () => {
  const {deckRoute} = require("../src/admin-decks");
  const key = "a".repeat(64);
  const result = await deckRoute({path:"/admin/v1/decks",method:"PUT"},{
    getConfig:async () => ({revision:0,value:[]}),
    publicCards:async () => ({decks:[]}),
    resolveDeckReports:async (...args) => args
  },"moderator",{},[],()=>({resolve:true,key}));
  assert.deepEqual(result,[key,"moderator"]);
});
