"use strict";
const crypto = require("node:crypto");
const credentials = (env,id,key) => ({accessKeyId:env[id],secretAccessKey:env[key]});
function deploymentValues(env) {
  return {
    releaseApp:JSON.parse(env.RELEASE_APP || "{}"), aiServiceKey:env.AI_SERVICE_KEY, telegramAnalyticsKey:env.TELEGRAM_ANALYTICS_KEY,
    aiPriceCaps:JSON.parse(env.AI_PRICE_CAPS || "{}"),
    backupCredentials:credentials(env,"BACKUP_KEY_ID","BACKUP_SECRET_KEY"),
    publisherCredentials:credentials(env,"STORAGE_PUBLISH_ID","STORAGE_PUBLISH_SECRET"),
    uploadCredentials:credentials(env,"UPLOAD_KEY_ID","UPLOAD_SECRET_KEY"),
    inventoryCredentials:credentials(env,"INVENTORY_KEY_ID","INVENTORY_SECRET_KEY"),
    library:{ bindings:JSON.parse(env.LIBRARY_BINDINGS || "{}"),grants:{},
      credentials:credentials(env,"LIBRARY_ACCESS_KEY_ID","LIBRARY_SECRET_ACCESS_KEY") }
  };
}
function seal(value) {
  const key = crypto.randomBytes(32), iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm",key,iv);
  const encrypted = Buffer.concat([iv,cipher.update(JSON.stringify(value),"utf8"),cipher.final(),cipher.getAuthTag()]);
  return { id:crypto.randomUUID(),key:key.toString("base64url"),ciphertext:encrypted.toString("base64") };
}
function open(ciphertext,key) {
  const bytes = Buffer.from(ciphertext,"base64");
  const cipher = crypto.createDecipheriv("aes-256-gcm",Buffer.from(key,"base64url"),bytes.subarray(0,12));
  cipher.setAuthTag(bytes.subarray(-16));
  return JSON.parse(Buffer.concat([cipher.update(bytes.subarray(12,-16)),cipher.final()]));
}
module.exports = {deploymentValues,seal,open};
