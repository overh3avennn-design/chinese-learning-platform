const test = require("node:test");
const assert = require("node:assert/strict");
const {open,seal,deploymentValues,prepareSnapshot,loadSnapshot} = require("../src/runtime-config");
const {releases} = require("../src/admin-releases");
test("runtime snapshots reject changed ciphertext and use an independent key per version",() => {
  const value = deploymentValues({LIBRARY_BINDINGS:"{}",LIBRARY_GRANTS:'{"old":["reader"]}'});
  assert.deepEqual(value.library.grants,{});
  const a = seal(value), b = seal(value);
  assert.deepEqual(open(a.ciphertext,a.key),JSON.parse(JSON.stringify(value)));
  assert.throws(()=>open(a.ciphertext,b.key));
  const raw = Buffer.from(a.ciphertext,"base64"); raw[15] ^= 1;
  assert.throws(()=>open(raw.toString("base64"),a.key));
});

test("storage snapshots pin the ciphertext and keep release secrets separate",async () => {
  const bucket = "test-private";
  const values = deploymentValues({RELEASE_APP:'{"id":"test","key":"fixture"}',LIBRARY_BINDINGS:'{"ref":{"key":"book"}}'});
  const snapshot = prepareSnapshot(values,"service",bucket);
  const transport = async (url,options) => {
    assert.equal(url,snapshot.url);
    assert.equal(options.headers.Authorization,"Bearer fixture");
    assert.equal(options.redirect,"error");
    return new Response(snapshot.body);
  };
  const data = await loadSnapshot(snapshot.pointer,"service",bucket,"fixture",transport);
  assert.deepEqual(data.library.bindings,values.library.bindings);
  assert.equal(Object.hasOwn(data,"releaseApp"),false);
  await assert.rejects(loadSnapshot(snapshot.pointer,"service",bucket,"fixture",async () => new Response(null,{status:404})));
  await assert.rejects(loadSnapshot(snapshot.pointer,"service",bucket,"fixture",async () => new Response(Buffer.alloc(65000))),
    /configuration_checksum_mismatch/);
  await assert.rejects(loadSnapshot(snapshot.pointer,"service",bucket,"fixture",async () => new Response(Buffer.alloc(65537))),
    /configuration_too_large/);
  await assert.rejects(loadSnapshot(snapshot.pointer,"release",bucket,"fixture",async () => new Response(snapshot.body)),
    /configuration_invalid/);
});

test("release storage failure blocks changes before a release or backup is written",async () => {
  const {HttpError} = require("../src/errors");
  const config = {loadReleaseConfig:async () => { throw new HttpError(503,"release_not_configured"); }};
  for (const body of [{backup:true},{promote:true},{rollback:"fixture"},{}]) {
    await assert.rejects(releases({method:"POST"},"owner",{},config,()=>body),{status:503,message:"release_not_configured"});
  }
});

test("a cold instance keeps ordinary routes working when storage snapshots are unavailable",async t => {
  const {createMemoryStore} = require("./memory-store");
  const {signToken} = require("../src/jwt");
  const store = createMemoryStore();
  const secret = "local-test-secret".repeat(3);
  const user = await store.login({provider:"telegram",subject:1,name:"Fixture"},Date.now());
  t.mock.method(require("../src/store-ydb"),"createYdbStore",()=>store);
  const service = prepareSnapshot({},"service","chineasy-private");
  const storage = t.mock.method(globalThis,"fetch",async url => {
    assert.equal(url,service.url);
    return new Response(null,{status:503});
  });
  const values = {DEPLOYED_SHA:"e".repeat(40),JWT_SECRET:secret,SERVICE_CONFIG:service.pointer};
  for (const [name,value] of Object.entries(values)) {
    const saved = process.env[name];
    t.after(()=>{
      if (saved === undefined) delete process.env[name];
      else process.env[name] = saved;
    });
    process.env[name] = value;
  }
  const {handler} = require("../index");
  const context = {token:{access_token:"fixture"}};
  const version = await handler({httpMethod:"GET",path:"/version",headers:{}},context);
  assert.equal(version.statusCode,200);
  assert.deepEqual(JSON.parse(version.body),{sha:values.DEPLOYED_SHA});
  const headers = {authorization:"Bearer " + signToken(user.id,secret).token};
  const account = await handler({httpMethod:"GET",path:"/me",headers},context);
  assert.equal(account.statusCode,200);
  assert.equal(JSON.parse(account.body).user.id,user.id);
  const cards = await handler({httpMethod:"GET",path:"/cards",headers},context);
  assert.equal(cards.statusCode,200);
  assert.deepEqual(JSON.parse(cards.body).items,[]);
  assert.equal(storage.mock.callCount(),1);
});
