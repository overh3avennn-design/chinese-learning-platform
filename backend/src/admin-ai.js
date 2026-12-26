"use strict";

const { createHash, timingSafeEqual, createHmac } = require("node:crypto");
const { HttpError, badRequest } = require("./errors");
const { signToken, verifyToken } = require("./jwt");
const tasks = new Set(["chat","translate-sentence","explain-word","notebook-cards","check-cards","material-metadata"]);
const trialModels = {model:"qwen/qwen3.8-flash",visionModel:"qwen/qwen3.8-omni-flash"};
const trialLedger = "trial-pr17";
const defaults = { model: "", visionModel: "", prompt: "", monthly: 0, perUser: 0, maxCharge: 0 };
const money = n => Number.isSafeInteger(n) && n >= 0 && n <= 1000000000;
function policy(value) {
  if (!value || ["model","visionModel"].some(k => typeof value[k] !== "string" || !/^[a-zA-Z0-9._/-]{1,120}$/.test(value[k])) ||
      typeof value.prompt !== "string" || value.prompt.length > 4000 ||
      ["monthly","perUser","maxCharge"].some(k => !money(value[k]))) throw badRequest("invalid_ai_policy");
  return Object.fromEntries(Object.keys(defaults).map(k => [k, value[k]]));
}
function authorizeService(key, expected) {
  const digest = s => createHash("sha256").update(s).digest();
  if (!expected || expected.length < 32 || typeof key !== "string" || !timingSafeEqual(digest(key), digest(expected)))
    throw new HttpError(403, "service_denied");
}
function checkBalance(value, total, used) {
  if (!value.maxCharge || value.maxCharge + total > value.monthly || value.maxCharge + used > value.perUser)
    throw new HttpError(429, "ai_budget_exhausted");
}
function ticketKey(secret) { return createHmac("sha256", secret).update("ai-identity-v1").digest("hex"); }
function identityTicket(id, config, now) { return signToken(id, ticketKey(config.jwtSecret), { now, ttl: 90 }); }
async function internalAI(path, body, store, config, now) {
  authorizeService(body.serviceKey, config.aiServiceKey);
  const trial = config.aiTrial === true;
  if (trial !== (body.trial === true)) throw new HttpError(403,"wrong_environment");
  if (path === "/internal/ai/ready") {
    const [ai,platform] = await Promise.all([store.getConfig("ai",defaults),store.getConfig("platform",{}),store.pendingAI(),store.checkAIRate()]);
    const value = ai.value;
    const ready = platform.value.ai !== false && !platform.value.maintenance && value.maxCharge > 0 &&
      value.perUser >= value.maxCharge && value.monthly >= value.maxCharge &&
      [value.model,value.visionModel].every(model=>{
        const cap = config.aiPriceCaps?.[model];
        return cap && Date.parse(cap.until)>now && Number.isSafeInteger(cap.kopecks) &&
          cap.kopecks > 0 && cap.kopecks <= value.maxCharge;
      });
    if (trial) return {trial:true,ready:!!ready && value.maxCharge <= 500 &&
      value.model === trialModels.model && value.visionModel === trialModels.visionModel};
    return {ready:!!ready};
  }
  if (path === "/internal/ai/pending") return {items:await store.pendingAI()};
  if (!/^[a-f0-9-]{36}$/.test(body.requestId || "")) throw badRequest("invalid_request_id");
  if (path === "/internal/ai/reserve") {
    if (trial && (body.task !== "chat" || body.ticket)) throw new HttpError(403,"trial_chat_only");
    if (!tasks.has(body.task)) throw badRequest("invalid_task");
    let subject = "guests";
    let state;
    if (body.ticket) {
      subject = verifyToken(body.ticket, ticketKey(config.jwtSecret), { now }).sub;
      const [user, account] = await Promise.all([store.getUser(subject),store.getAccountState(subject)]);
      state = account;
      if (!user || state.status !== "active") throw new HttpError(403, "account_blocked");
    }
    if (body.task === "material-metadata" &&
        (config.materialAI !== true || subject === "guests" ||
          (subject !== config.adminOwnerId && state.role !== "editor"))) {
      throw new HttpError(403,"material_ai_disabled");
    }
    if (body.task !== "material-metadata" && !/^[a-f0-9]{64}$/.test(body.rateKey || ""))
      throw badRequest("invalid_rate_key");
    const period = trial ? trialLedger : new Date(now).toISOString().slice(0,7);
    const permit = await store.reserveAI(body.requestId,subject,body.task,period,config.aiPriceCaps || {},body.rateKey);
    return trial ? {...permit,trial:true} : permit;
  }
  if (path === "/internal/ai/track") {
    if (typeof body.generationId !== "string" || !/^gen[_-][a-zA-Z0-9_-]{1,120}$/.test(body.generationId))
      throw badRequest("invalid_generation");
    return store.trackAI(body.requestId, body.generationId);
  }
  if (path === "/internal/ai/settle") {
    const { cost, error } = body;
    if (cost !== null && !money(cost) || typeof error !== "string" || !/^[a-z_]{0,40}$/.test(error)) throw badRequest("invalid_charge");
    const generation = body.generationId;
    if (generation !== undefined && (typeof generation !== "string" || !/^gen[_-][a-zA-Z0-9_-]{1,120}$/.test(generation)))
      throw badRequest("invalid_generation");
    return store.settleAI(body.requestId, cost, error, generation);
  }
  throw new HttpError(404, "not_found");
}
module.exports = { trialLedger, trialModels, policy, defaults, checkBalance, internalAI, identityTicket };
