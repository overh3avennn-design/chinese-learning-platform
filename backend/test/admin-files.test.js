const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { scanUpload, scanResult, attachFile } = require("../src/admin-files");
const { publishFiles } = require("../src/publish-files");
const { catalogVersion } = require("../src/admin-library");
test("scanner result is bound to the leased job; attachment keeps private location off the catalog", async () => {
  const id = crypto.randomUUID(), material = crypto.randomUUID();
  let upload = {id,actor:"owner",format:"pdf",size:9,parts:[],revision:1,state:"quarantined"}, job, patch;
  const store = {getUpload:async () => upload, saveUpload:async row => { upload={...row,revision:row.revision+1}; },
    getAdminDraft:async () => ({revision:1,base:catalogVersion,patch:{create:{id:material,files:[],access:"public"}}}),
    saveAdminDraft:async (...args) => { patch=args[4]; } };
  const config = {jwtSecret:crypto.randomBytes(40).toString("hex"),invokeScanner:async value=>{job=value;}};
  const now=Date.now();
  await scanUpload({id},"owner",store,config,now);
  await assert.rejects(attachFile({material,id,revision:1,access:"public"},"owner",store),{status:409});
  await assert.rejects(scanResult({id,token:"invalid"},store,config,now),{status:401});
  assert.deepEqual(await scanResult({id,token:job.token,check:true},store,config,now),{active:true});
  assert.equal(upload.state,"scanning");
  await scanResult({id,token:job.token,sha256:"a".repeat(64)},store,config,now);
  assert.deepEqual(await scanResult({id,token:job.token,check:true},store,config,now),{active:false});
  await attachFile({material,id,revision:1,access:"private"},"owner",store);
  assert.equal(patch.create.access,"private");
  assert.equal(patch.create.files[0].storage,undefined);
  await publishFiles({changes:[{before:{},after:patch.create}]},{},()=>{throw Error("unexpected public copy")});
});
test("detaching the only published file archives the material and preserves storage", async () => {
  const {detachFile} = require("../src/admin-files");
  const item = require("../src/admin-library").inventory().find(r=>r.status==="published" && r.files.length===1);
  let patch;
  await detachFile({material:item.id,file:item.files[0].id,revision:0},"editor",{
    getAdminDraft:async () => null,saveAdminDraft:async (...args) => { patch=args[4]; }
  });
  assert.deepEqual(patch,{files:[],status:"archived"});
  assert.equal(item.files.length,1);
});
test("an uploaded cover must be a verified image owned by the editor", async () => {
  const {setCover} = require("../src/admin-files");
  const material = require("../src/admin-library").inventory()[0].id;
  const id = crypto.randomUUID();
  const upload = {actor:"editor",format:"jpg",size:123,state:"quarantined",sha256:"a".repeat(64)};
  let patch;
  const store = {getUpload:async () => upload,getAdminDraft:async () => null,
    saveAdminDraft:async (...args) => { patch=args[4]; }};
  await assert.rejects(setCover({material,id,revision:0},"editor",store),{status:409});
  upload.state = "verified";
  await assert.rejects(setCover({material,id,revision:0},"other",store),{status:409});
  await setCover({material,id,revision:0},"editor",store);
  assert.deepEqual(patch,{cover:null,coverAsset:{format:"jpg",size:123,sha256:upload.sha256}});
});
