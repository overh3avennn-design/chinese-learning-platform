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
