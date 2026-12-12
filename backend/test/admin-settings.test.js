const test = require("node:test");
const assert = require("node:assert/strict");
const { validateSettings, defaults, projection } = require("../src/admin-settings");
test("scheduled announcement respects both UTC boundaries", () => {
  const v = validateSettings({ ...defaults, announcement: "Текст", from: "2026-12-01T00:00Z", until: "2026-12-12T00:00Z" });
  assert.equal(projection(v, Date.parse(v.from)).announcement, "Текст");
  assert.equal(projection(v, Date.parse(v.until)).announcement, "");
  assert.throws(() => validateSettings({ ...v, until: v.from }));
});
