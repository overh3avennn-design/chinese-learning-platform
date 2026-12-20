"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {randomUUID} = require("node:crypto");
const {current,save,maximum,checkRelease} = require("../src/upload-policy");
const {uploads} = require("../src/admin-uploads");
const {scanUpload} = require("../src/admin-files");
const {issue} = require("../src/admin-confirm");

test("owner policy applies to uploads and releases and cannot exceed scanner bounds",async()=>{
  const value = {files:1,documentMiB:1,videoMiB:2};
  let saved;
  const store = {getUpload:async()=>null,saveConfig:(k,v)=>{saved=v;},getConfig:(k,v)=>({value:saved || v})};
  assert.deepEqual((await current(store)).value,maximum);
  await save(store,"owner",{value,revision:0});
  assert.deepEqual((await current(store)).value,value);
  for(const key of Object.keys(value)) for(const n of [0,1.5,maximum[key]+1,"2"])
    await assert.rejects(save(store,"owner",{revision:1,value:{...value,[key]:n}}),{code:"invalid_upload_limits"});
  const file={id:randomUUID(),format:"pdf",managed:true,size:1024**2};
  await assert.rejects(uploads("start",{...file,size:file.size+1},"owner",store,{},0,value),{code:"upload_size_limit"});
  const release = files=>checkRelease(store,{changes:[{before:{},after:{files}}]});
  await release([file]);
  await assert.rejects(release([file,file]),{code:"upload_count_limit"});
  await assert.rejects(release([{...file,size:2*file.size}]),{code:"upload_size_limit"});
  await release([{...file,format:"mp4",size:2*file.size}]);
  for(const role of ["administrator","editor","member"])
    assert.throws(()=>issue("other",role,{target:"/admin/v1/upload-limits",method:"PUT",payload:{value}},"secret",1),{status:403});
});

test("reprocessing requires upload ownership and takes scanner mode only from backend",async()=>{
  for(const actor of ["owner","editor"]) {
    const id=randomUUID();
    let row={id,actor,state:"rejected",revision:2,expires:1,format:"pdf",size:100,parts:[{sum:"a".repeat(64)}]};
    const store={getUpload:async()=>row,saveUpload:async u=>{row=u;}};
    const jobs=[];
    const config={adminOwnerId:"owner",jwtSecret:"x".repeat(40),invokeScanner:async task=>jobs.push(task)};
    const request=user=>scanUpload({id,owner:true},user,store,config,Date.now());
    await assert.rejects(request("another"),{status:404});
    await request(actor);
    await request(actor);
    assert.equal(jobs.length,1);
    assert.equal(jobs[0].owner,actor==="owner");
    assert.equal(row.state,"scanning");
    assert.deepEqual(jobs[0].parts,["a".repeat(64)]);
  }
});
