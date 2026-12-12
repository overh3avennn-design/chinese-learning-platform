const test = require("node:test");
const assert = require("node:assert/strict");
const { filterDecks } = require("../src/admin-decks");
test("hidden decks disappear from every public collection", () => {
  const d = { id:"x",moderationKey:"abc" };
  assert.deepEqual(filterDecks({ decks:[d], folders:[{ id:"a",decks:["x"] }], catalog:[d] },["abc"]),
    { decks:[],folders:[],catalog:[] });
});
