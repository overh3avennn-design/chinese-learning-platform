"use strict";
const { badRequest, HttpError } = require("./errors");
const defaults = { announcement: "", from: "", until: "", maintenance: false, submissions: true, ai: true };

function validateSettings(value) {
  if (!value || Object.keys(value).some(k => !Object.hasOwn(defaults, k))) throw badRequest("invalid_settings");
  if (["maintenance","submissions","ai"].some(k => typeof value[k] !== "boolean")) throw badRequest("invalid_settings");
  if (typeof value.announcement !== "string" || value.announcement.length > 2000) throw badRequest("invalid_announcement");
  const schedule = {};
  for (const k of ["from","until"]) {
    if (typeof value[k] !== "string" || (value[k] && (!/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:?\d{2})$/i.test(value[k]) || !Number.isFinite(Date.parse(value[k]))))) throw badRequest("invalid_schedule");
    if (value[k]) {
      const day = value[k].slice(0,10);
      if (new Date(day + "T00:00:00Z").toISOString().slice(0,10) !== day) throw badRequest("invalid_schedule");
    }
    schedule[k] = value[k] ? new Date(value[k]).toISOString() : "";
  }
  if (value.from && value.until && Date.parse(value.from) >= Date.parse(value.until)) throw badRequest("invalid_schedule");
  return {...value,...schedule};
}
function projection(value, now) {
  const started = !value.from || Date.parse(value.from) <= now;
  const ended = value.until && Date.parse(value.until) <= now;
  return { announcement: started && !ended ? value.announcement : "", maintenance: value.maintenance, ai: value.ai, submissions: value.submissions };
}
async function settingsAdmin(req, store, actor, readJson) {
  if (req.method === "GET") return store.getConfig("platform", defaults);
  if (req.method !== "PUT") throw new HttpError(405, "method_not_allowed");
  const { value, revision, confirmed } = readJson(req);
  if (confirmed !== true || !Number.isSafeInteger(revision) || revision < 0) throw badRequest("confirmation_required");
  return store.saveConfig("platform", validateSettings(value), revision, actor);
}
module.exports = { settingsAdmin, defaults, projection, validateSettings };
