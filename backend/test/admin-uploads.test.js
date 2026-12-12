const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { uploads, PART, BLOCK } = require("../src/admin-uploads");
const { createUploadStorage } = require("../src/upload-storage");

for (const relay of [true,false]) test("multipart " + (relay ? "relay" : "direct") + " resumes and verifies full sequence before quarantine", async () => {
  const id = crypto.randomUUID();
  const objects = new Map(), parts = [];
  let row;
  const store = { getUpload: async () => structuredClone(row), saveUpload: async (value,revision) => {
    assert.equal(row?.revision || 0,revision);
    row = structuredClone({ ...value,revision:revision+1 });
  } };
  const s3 = { initiate:async () => "handle", put:async (key,b) => objects.set(key,b),
    read:async key => objects.get(key), presign:key => key,
    part:async (key,h,n,buf) => { parts[n-1] = buf; return '"abc"'; },
    finish:async () => { assert.equal(Buffer.concat(parts).length,PART+11); } };
  const call = (action,input,actor = "owner") => uploads(action,{ ...input,id },actor,store,s3,1);
  const bytes = Buffer.alloc(PART+11);
  bytes.write("%PDF-1.6");
  await call("start",{ size:bytes.length,format:"pdf" });
  await assert.rejects(call("status",{},"another"), {status:403});
  await assert.rejects(call("finish",{}),{status:409});
  for (let index = 0; index < 2; index++) {
    const part = bytes.subarray(index*PART,(index+1)*PART);
    const sum = crypto.createHash("sha256").update(part).digest("hex");
    if (relay) {
      for (let offset=0;offset<part.length;offset+=BLOCK)
        await call("block",{ index,sum,block:offset/BLOCK,bytes:part.subarray(offset,offset+BLOCK).toString("base64") });
    } else {
      const {url} = await call("url",{ index,sum });
      objects.set(url,part);
    }
    await call("verify",{ index,sum,relay });
    await call("verify",{ index,sum,relay });
    assert.equal((await call("status",{})).parts[index],sum);
  }
  assert.equal((await call("finish",{})).state,"quarantined");
  assert.deepEqual(Buffer.concat(parts),bytes);
});
test("presigned PUT binds size and expires in 120 seconds", () => {
  const storage = createUploadStorage({accessKeyId:"fixture",secretAccessKey:"fixture"});
  const url = new URL(storage.presign("id/stage/0/a",77));
  assert.equal(url.searchParams.get("X-Amz-Expires"),"120");
  assert.match(url.searchParams.get("X-Amz-SignedHeaders"),/content-length/);
  assert.match(url.pathname,/^\/chineasy-private\/admin-incoming\//);
});
