"use strict";
const {badRequest, HttpError} = require("./errors");
const maximum = Object.freeze({documentMiB:256,videoMiB:1024,files:20});
const key = "upload_limits";

function validate(value) {
  if (!value || Array.isArray(value) || Object.keys(value).length !== Object.keys(maximum).length ||
      Object.entries(maximum).some(([k,max]) => !Number.isSafeInteger(value[k]) || value[k]<1 || value[k]>max))
    throw badRequest("invalid_upload_limits");
  return value;
}

async function current(store) {
  const {value,revision} = await store.getConfig(key,maximum);
  return {value:validate(value),revision,maximum};
}

async function save(store,actor,{value,revision}) {
  if (!Number.isSafeInteger(revision) || revision<0) throw badRequest("invalid_revision");
  return store.saveConfig(key,validate(value),revision,actor);
}

function checkSize(file,limits) {
  if (file.size > (file.format === "mp4" ? limits.videoMiB : limits.documentMiB)*1024**2)
    throw new HttpError(413,"upload_size_limit");
}

async function checkRelease(store,manifest) {
  if (manifest.restores) return;
  const files = manifest.changes.flatMap(c => (c.after.files || []).filter(f =>
    f.managed && !c.before.files?.some(previous => previous.id === f.id)));
  if (!files.length) return;
  const {value} = await current(store);
  if (files.length > value.files) throw badRequest("upload_count_limit");
  for (const file of files) checkSize(file,value);
}
module.exports = {current,save,maximum,checkSize,checkRelease};
