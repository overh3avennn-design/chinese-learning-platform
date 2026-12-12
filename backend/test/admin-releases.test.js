const test = require("node:test");
const assert = require("node:assert/strict");
const { inventory, catalogVersion } = require("../src/admin-library");
const { proposal, verifyJob } = require("../src/admin-releases");
test("release preview binds old and new values and filters outdated drafts",async () => {
  const item = inventory()[0];
  const draft = { id:item.id,base:catalogVersion,revision:1,patch:{ title:"Правка" } };
  const make = d => proposal({ releaseDrafts:async () => [d] });
  const a = await make(draft);
  assert.equal(a.changes[0].before.title,item.title);
  assert.notEqual(a.digest,(await make({ ...draft,revision:2 })).digest);
  assert.equal((await make({ ...draft,base:"obsolete" })).changes.length,0);
  await assert.rejects(verifyJob("invalid"),{status:403});
});
