const test = require("node:test");
const assert = require("node:assert/strict");
const { validateSettings, defaults, projection } = require("../src/admin-settings");
test("scheduled announcement respects both UTC boundaries", () => {
  const v = validateSettings({ ...defaults, announcement: "Текст", from: "2026-12-01T00:00Z", until: "2026-12-12T00:00Z" });
  assert.equal(projection(v, Date.parse(v.from)).announcement, "Текст");
  assert.equal(projection(v, Date.parse(v.until)).announcement, "");
  assert.throws(() => validateSettings({ ...v, until: v.from }));
});

test("schedule requires an explicit timezone and saves a canonical UTC instant", () => {
  const value = validateSettings({...defaults,from:"2026-12-19T13:15:00+03:00"});
  assert.equal(value.from,"2026-12-19T10:15:00.000Z");
  assert.throws(() => validateSettings({...defaults,from:"2026-12-19T13:15"}),{code:"invalid_schedule"});
});
