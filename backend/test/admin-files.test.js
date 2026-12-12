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
  await scanResult({id,token:job.token,sha256:"a".repeat(64)},store,config,now);
  await attachFile({material,id,revision:1,access:"private"},"owner",store);
  assert.equal(patch.create.access,"private");
  assert.equal(patch.create.files[0].storage,undefined);
  await publishFiles({changes:[{before:{},after:patch.create}]},{},()=>{throw Error("unexpected public copy")});
});
