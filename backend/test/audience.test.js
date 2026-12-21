"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { randomUUID } = require("node:crypto");
const { aggregate,botEvent,event,period,DAY } = require("../src/audience");
const now = Date.parse("2026-12-12T10:00:00Z");
const secret = "test".repeat(12);

test("Moscow calendar periods compare equivalent elapsed time", () => {
  const today = period({period:"today"},now);
  assert.equal(new Date(today.start).toISOString(),"2026-12-11T21:00:00.000Z");
  assert.equal(today.end - today.start,today.previousEnd - today.previousStart);
  assert.equal(period({period:"yesterday"},now).end,today.start);
  assert.equal(period({period:"90"},now).start,today.start-89*DAY);
  assert.throws(()=>period({period:"custom",from:"2026-02-31",to:"2026-12-12"},now),{status:400});
});

test("consent, normalized paths and bounded attribution protect collected data", () => {
  const body = {event:randomUUID(),visitor:randomUUID(),visit:randomUUID(),kind:"page",page:"/dictionary/index.html",
    consent:true,consentAt:Date.now(),consentVersion:"2026-12-20",utmSource:"telegram",utmCampaign:"name@example.com",link:"tg-december"};
  assert.throws(()=>event({...body,consent:false},secret,false),{status:400});
  assert.throws(()=>event({...body,page:"/admin/"},secret,false),{status:400});
  const result = event(body,secret,true);
  assert.notEqual(result.subject,body.visitor);
  const meta = JSON.parse(result.data);
  assert.equal(meta.path,"/dictionary/");
  assert.equal(meta.campaign,undefined);
  assert.equal(meta.link,"");
  assert.equal(meta.entered,true);
});

test("guest and authenticated views in one browser share one visitor and one visit", () => {
  const body = {consent:true,consentAt:Date.now(),consentVersion:"2026-12-20",visitor:randomUUID(),visit:randomUUID(),page:"/flashcards/",source:"telegram",kind:"page"};
  function row(when,fields,entered=false) {
    const data = event({...body,...fields,event:randomUUID()},secret,entered);
    return {kind:data.kind,subject:data.subject,material:data.data,recorded:new Date(now-when).toISOString()};
  }
  const starts = botEvent({update:7},secret,secret,secret);
  assert.equal(starts.id,botEvent({update:7},secret,secret,secret).id);
  assert.throws(()=>botEvent({update:7},"bad",secret,secret),{status:403});
  const report = aggregate([row(180000,{newVisitor:true}),row(120000,{},true),row(60000,{kind:"cards"},true),
    {...starts,material:"{}",recorded:new Date(now-9000).toISOString()}],
    period({period:"today"},now),{registrations:3,previous:1},now,new Date(now-180000).toISOString());
  assert.deepEqual(report.totals,{visitors:1,visits:1,views:2,registrations:3});
  assert.equal(report.audience.guests,0);
  assert.equal(report.audience.entered,1);
  assert.equal(report.audience.average,120);
  assert.equal(report.telegram.starts,1);
  assert.equal(report.telegram.links,1);
  assert.equal(report.actions.cards,1);
  assert.equal(report.now,1);
  assert.equal(report.previous.visitors,null);
});

test("version and expiry are checked, aggregates do not double count",()=>{
  const body = {consent:true,consentVersion:"2026-12-20",consentAt:now,visitor:randomUUID(),
    event:randomUUID(),visit:randomUUID(),kind:"page",page:"/",opening:true};
  for (const change of [{consentVersion:"old"},{consentAt:now-367*DAY},{consentAt:now+DAY}])
    assert.throws(()=>event({...body,...change},secret,false,now),{status:400});
  const data = JSON.parse(event(body,secret,false,now).data);
  assert.equal(data.consentAt,now);
  assert.equal(data.opening,true);
  const basic = require("../src/audience").summarizeBasic(["home","library"].map(section=>({
    material:JSON.stringify({day:"2026-12-20",section,views:3,openings:1})})));
  assert.equal(basic.views,6);
  assert.equal(basic.series[0].openings,2);
  assert.equal(basic.sections.length,2);
});
