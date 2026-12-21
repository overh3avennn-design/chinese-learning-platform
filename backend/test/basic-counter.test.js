"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {createAdminStore} = require("../src/admin-store");
const {summarizeBasic} = require("../src/audience");

test("basic storage keeps one aggregate per Moscow day and section, without visitor records",async()=>{
  const rows = new Map();
  const store = createAdminStore({
    tx:(_label,_mode,work)=>work({}),
    async run(_session,sql,params) {
      const key = params.$id.value.textValue;
      if (sql.includes("SELECT material")) return [rows.has(key) ? [rows.get(key)] : []];
      if (rows.has(key)) {
        assert.match(sql,/UPDATE activity_events SET material=\$data WHERE event_id=\$id/);
        assert.deepEqual(Object.keys(params).sort(),["$data","$id"]);
      } else {
        assert.match(sql,/INSERT INTO activity_events/);
        assert.match(sql,/VALUES \(\$id,"basic","",\$data,\$date\)/);
        assert.deepEqual(Object.keys(params).sort(),["$data","$date","$id"]);
      }
      rows.set(key,{material:params.$data.value.textValue});
    }
  });
  const t = Date.parse("2026-12-21T20:59:59Z");
  await store.incrementBasic("home",true,t);
  await store.incrementBasic("home",false,t+200);
  await store.incrementBasic("library",false,t+300);
  await store.incrementBasic("home",true,t+1000);
  assert.equal(rows.size,3);
  assert.deepEqual(JSON.parse(rows.get("basic:2026-12-21:home").material),
    {day:"2026-12-21",section:"home",openings:1,views:2});
  const result = summarizeBasic([...rows.values()]);
  assert.equal(result.openings,2);
  assert.equal(result.views,4);
  assert.deepEqual(result.series,[{day:"2026-12-21",openings:1,views:3},{day:"2026-12-22",openings:1,views:1}]);
});
