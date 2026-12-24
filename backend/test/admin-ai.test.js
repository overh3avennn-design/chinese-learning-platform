const test = require("node:test");
const assert = require("node:assert/strict");
const { internalAI, checkBalance } = require("../src/admin-ai");
test("budget requires service identity and sufficient global and user balances", async () => {
  await assert.rejects(internalAI("/internal/ai/reserve", {}, {}, {}, Date.now()), {status:403});
  const v = {maxCharge:20, monthly:100, perUser:40};
  checkBalance(v,80,20);
  assert.throws(() => checkBalance(v,81,0), {status:429});
  assert.throws(() => checkBalance(v,0,21), {status:429});
  assert.throws(() => checkBalance({...v,maxCharge:0},0,0), {status:429});
});

test("production reservation rejects AI requests while the platform switch is off", async () => {
  const {createAIStore} = require("../src/ai-store");
  const make = value => createAIStore({
    tx: (_name,_mode,run) => run({}),
    run: async () => [[],[{name:"platform",revision:1,value:JSON.stringify(value)}]]
  });
  for (const settings of [{ai:false,maintenance:false},{ai:true,maintenance:true}]) {
    await assert.rejects(make(settings).reserveAI("id","owner","chat","2026-12",{}),{code:"ai_disabled"});
  }
});

test("shared rate bucket and duplicate reservation reject before any writes", async () => {
  const {createAIStore} = require("../src/ai-store");
  const config = {name:"ai",value:JSON.stringify({model:"model",maxCharge:20,monthly:200,perUser:100})};
  const caps = {model:{kopecks:20,until:"2099-01-01"}};
  const make = seen => createAIStore({
    tx: (_name,_mode,run) => run({}),
    run: async (_,sql) => {
      assert.doesNotMatch(sql,/INSERT|UPSERT/);
      return [seen,[config],[],[{hits:JSON.stringify(Array(20).fill(Date.now()))}]];
    }
  });
  const args = ["id","guests","chat","2026-12",caps,"bucket"];
  await assert.rejects(make([]).reserveAI(...args),{status:429});
  await assert.rejects(make([{id:"id"}]).reserveAI(...args),{status:409});
});

test("unknown cost retains reserve, late actual releases difference exactly once", async () => {
  const {createAIStore} = require("../src/ai-store");
  const row = {subject:"guests",month:"2026-12",amount:"20",settled:false};
  const charges = [];
  const store = createAIStore({
    tx: (_name,_mode,run) => run({}),
    run: async (_,sql,p) => {
      if(sql.includes("FROM ai_reservations"))return [[row]];
      if(sql.includes("FROM ai_usage"))return [[{subject:"guests",charged:"20"},{subject:"total",charged:"40"}]];
      if(sql.includes("UPSERT")) charges.push(Number(p.$user.value.uint64Value));
      if(sql.includes("UPDATE")) {
        row.settled = true;
        if(p.$n) row.actual = "3";
      }
    }
  });
  await store.settleAI("id",null,"cancelled");
  assert.deepEqual(charges,[]);
  await store.settleAI("id",3,"cancelled");
  await store.settleAI("id",3,"cancelled");
  assert.deepEqual(charges,[3]);
});

test("readiness requires both verified models and a saved policy, no reservation",async()=>{
  const defaults=require("../src/admin-ai").defaults;
  const key="x".repeat(32);
  const config={aiServiceKey:key,aiPriceCaps:{chat:{kopecks:3,until:"2099-01-01"}}};
  let value=defaults;
  const store={pendingAI:async()=>[],checkAIRate:async()=>{},getConfig:async name=>({value:name==="ai"?value:{}})};
  const ready=async()=> (await internalAI("/internal/ai/ready",{serviceKey:key},store,config,Date.now())).ready;
  assert.equal(await ready(),false);
  value={...defaults,model:"chat",visionModel:"vision",monthly:100,perUser:10,maxCharge:5};
  assert.equal(await ready(),false);
  config.aiPriceCaps.vision=config.aiPriceCaps.chat;
  assert.equal(await ready(),true);
});

test("trial service cannot use production billing and production cannot issue trial permits",async()=>{
  const key="x".repeat(32);
  const call=(trial,aiTrial,extra={})=>internalAI("/internal/ai/reserve",{
    trial,requestId:"a".repeat(36),task:"chat",serviceKey:key,...extra
  },{},{aiServiceKey:key,aiTrial},Date.now());
  await assert.rejects(call(true,false),{code:"wrong_environment"});
  await assert.rejects(call(false,true),{code:"wrong_environment"});
  await assert.rejects(call(true,true,{ticket:"any"}),{code:"trial_chat_only"});
  await assert.rejects(call(true,true,{task:"notebook-cards"}),{code:"trial_chat_only"});
});
