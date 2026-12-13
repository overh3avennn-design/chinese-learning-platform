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
test("backup checksum rejects the wrong bytes even when size matches",async () => {
  const {matchBytes} = require("../src/admin-backups");
  const file={size:3,checksum:{algorithm:"sha256",value:"0".repeat(64)}};
  const api=async method => method==="HEAD" ? new Response(null,{headers:{"content-length":"3",etag:'"a"'}}) : new Response("abc");
  await assert.rejects(matchBytes(api,{bucket:"chineasy-private",key:"a"},file),{status:409});
});
