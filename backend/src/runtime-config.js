"use strict";
const crypto = require("node:crypto");
const MAX_SNAPSHOT_BYTES = 64 * 1024;
const prefix = "deployment-config/";
const uuid = "[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}";
const pointerPattern = new RegExp("^(" + uuid + ")\\.([a-f0-9]{64})\\.([A-Za-z0-9_-]{43})$");
const fields = {
  service: ["aiServiceKey","materialAI","telegramAnalyticsKey","aiPriceCaps","uploadCredentials","inventoryCredentials","library"],
  release: ["releaseApp","backupCredentials","publisherCredentials"]
};
const credentials = (env,id,key) => ({accessKeyId:env[id],secretAccessKey:env[key]});
function deploymentValues(env) {
  return {
    releaseApp:JSON.parse(env.RELEASE_APP || "{}"), aiServiceKey:env.AI_SERVICE_KEY, telegramAnalyticsKey:env.TELEGRAM_ANALYTICS_KEY,
    aiPriceCaps:JSON.parse(env.AI_PRICE_CAPS || "{}"), materialAI:env.MATERIAL_AI_APPROVED === "true",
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

function objectUrl(bucket,section,id) {
  if (!/^[a-z0-9-]{3,63}$/.test(bucket) || !Object.hasOwn(fields,section)) throw Error("configuration_invalid");
  return "https://storage.yandexcloud.net/" + bucket + "/" + prefix + section + "/" + id;
}

function digest(bytes) {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

function prepareSnapshot(values,section,bucket) {
  const {id,key,ciphertext} = seal({section,values:Object.fromEntries(fields[section].map(k=>[k,values[k]]))});
  const body = Buffer.from(ciphertext,"base64");
  if (body.length > MAX_SNAPSHOT_BYTES) throw Error("configuration_too_large");
  return { url:objectUrl(bucket,section,id),body,pointer:[id,digest(body),key].join(".") };
}

async function loadSnapshot(pointer,section,bucket,token,transport=fetch) {
  const parts = pointerPattern.exec(pointer || "");
  if (!parts || !token) throw Error("configuration_unavailable");
  const [,id,sha,key] = parts;
  const response = await transport(objectUrl(bucket,section,id), {
    headers:{Authorization:"Bearer " + token},
    redirect:"error",signal:AbortSignal.timeout(2000)
  });
  if (!response.ok || !response.body || Number(response.headers.get("content-length")) > MAX_SNAPSHOT_BYTES) {
    await response.body?.cancel();
    throw Error("configuration_unavailable");
  }
  const chunks = [];
  let length = 0;
  for await (const chunk of response.body) {
    length += chunk.length;
    if (length > MAX_SNAPSHOT_BYTES) throw Error("configuration_too_large");
    chunks.push(chunk);
  }
  const body = Buffer.concat(chunks,length);
  if (digest(body) !== sha) throw Error("configuration_checksum_mismatch");
  const decoded = open(body.toString("base64"),key);
  if (decoded.section !== section || !decoded.values || Array.isArray(decoded.values) ||
      typeof decoded.values !== "object" || Object.keys(decoded.values).some(k=>!fields[section].includes(k))) {
    throw Error("configuration_invalid");
  }
  return decoded.values;
}

module.exports = {deploymentValues,seal,open,prepareSnapshot,loadSnapshot};
