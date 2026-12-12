const test = require("node:test");
const assert = require("node:assert/strict");
const {open,seal,deploymentValues} = require("../src/runtime-config");
test("runtime snapshots reject changed ciphertext and use an independent key per version",() => {
  const value = deploymentValues({LIBRARY_BINDINGS:"{}",LIBRARY_GRANTS:'{"old":["reader"]}'});
  assert.deepEqual(value.library.grants,{});
  const a = seal(value), b = seal(value);
  assert.deepEqual(open(a.ciphertext,a.key),JSON.parse(JSON.stringify(value)));
  assert.throws(()=>open(a.ciphertext,b.key));
  const raw = Buffer.from(a.ciphertext,"base64"); raw[15] ^= 1;
  assert.throws(()=>open(raw.toString("base64"),a.key));
});
