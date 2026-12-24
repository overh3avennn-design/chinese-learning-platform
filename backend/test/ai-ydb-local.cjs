"use strict";
// Only the ephemeral Docker instance in PR checks. No external endpoint or IAM credentials.
const { Driver, AnonymousAuthService } = require("ydb-sdk");
const { createYdbStore } = require("../src/store-ydb");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {randomUUID} = require("node:crypto");
const {setTimeout: delay} = require("node:timers/promises");

async function main(){
  const driver = new Driver({endpoint:"grpc://localhost:2136",database:"/local",
    authService:new AnonymousAuthService()});
  try {
    assert(await driver.ready(90000),"Local YDB unavailable");
    const execute = text => driver.queryClient.do({fn:async session=>{
      const result = await session.execute({text});
      await result.opFinished;
    }});
    const schema = readFileSync(__dirname+"/../scripts/schema.sql","utf8");
    const tables = ["ai_receipts","admin_audit","platform_settings","ai_usage","ai_reservations","ai_rate","ai_rate"];
    for(const table of tables){
      const sql = schema.split(";").find(s=>s.includes("CREATE TABLE IF NOT EXISTS "+table+" ("));
      assert(sql,table);
      for(let attempt=0;;attempt++){
        try {await execute(sql+";");break;}
        catch(err){if(attempt>=4)throw err;await delay(2000);}
      }
    }
    const store = createYdbStore(async()=>driver);
    const month="2099-01", caps={test:{kopecks:7,until:"2099-02-01"}};
    const reserve = id=>store.reserveAI(id,"guests","chat",month,caps,"a".repeat(64));
    await assert.rejects(reserve(randomUUID()),{code:"ai_price_unverified"});
    const policy={model:"test",monthly:200,perUser:100,maxCharge:10};
    await store.saveConfig("ai",policy,0,"fixture");
    assert.deepEqual((await store.getConfig("ai",{})).value,policy);
    const id=randomUUID();
    await reserve(id);
    await assert.rejects(reserve(id),{status:409});
    await store.trackAI(id,"gen_example");
    assert.deepEqual(await store.pendingAI(),[]);
    await store.settleAI(id,null,"cancelled","gen_example");
    assert.deepEqual(await store.pendingAI(),[{id,generation:"gen_example"}]);
    assert.equal((await store.aiSummary(month)).used,10);
    await store.settleAI(id,2,"cancelled");
    await store.settleAI(id,2,"cancelled");
    assert.deepEqual(await store.trackAI(id,"gen_example"),{tracked:false});
    assert.equal((await store.aiSummary(month)).used,2);
    assert.deepEqual(await store.pendingAI(),[]);
    for(let i=1;i<20;i++){
      const next=randomUUID();
      await reserve(next);
      await store.settleAI(next,0,"");
    }
    await assert.rejects(reserve(randomUUID()),{status:429});
    const {internalAI,trialModels,trialLedger}=require("../src/admin-ai");
    const trialCfg={aiTrial:true,aiServiceKey:"s".repeat(32),
      aiPriceCaps:{[trialModels.model]:{kopecks:100,until:"2099-01-01"}}};
    await store.saveConfig("ai",{...policy,...trialModels,monthly:2000,perUser:2000,maxCharge:100},1,"fixture");
    const trialReserve = (id,month)=>internalAI("/internal/ai/reserve",
      {requestId:id,task:"chat",trial:true,serviceKey:trialCfg.aiServiceKey,rateKey:"b".repeat(64)},
      store,trialCfg,Date.UTC(2026,month,1));
    const first=randomUUID();
    await trialReserve(first,10);
    await assert.rejects(trialReserve(first,11),{status:409});
    for(let i=0;i<4;i++) await trialReserve(randomUUID(),11);
    await assert.rejects(trialReserve(randomUUID(),12),{status:429});
    await store.settleAI(first,null,"cancelled");
    await assert.rejects(trialReserve(randomUUID(),12),{status:429});
    await store.settleAI(first,0,"cancelled");
    await store.settleAI(first,0,"cancelled");
    const race=await Promise.allSettled([trialReserve(randomUUID(),12),trialReserve(randomUUID(),12)]);
    assert.equal(race.filter(r=>r.status==="fulfilled").length,1);
    assert.equal((await store.aiSummary(trialLedger)).used,500);
    console.log("Trial ledger: no monthly reset, concurrent reserve and late refund OK");
    console.log("Local YDB migration, idempotency, rate and budget OK");
  } finally {await driver.destroy();}
}
main().then(()=>process.exit(0)).catch(e=>{console.error(e);process.exit(1);});
