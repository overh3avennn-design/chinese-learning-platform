"use strict";

// Маршруты API. Не знает ни про Yandex Cloud, ни про YDB: получает запрос
// { method, path, headers, body, ip } и хранилище store (store-ydb.js на
// сервере, store-memory.js в тестах), возвращает { status, headers, body }.
//
//   POST /auth/telegram-miniapp   { initData }      → { token, expiresAt, user }
//   POST /auth/telegram-widget    { user: {…} }      → то же
//   POST /auth/google             { credential }     → то же
//   POST /auth/link/<способ>      то же тело + пропуск → { user, merged }
//   GET  /me                                         → { user }
//   GET  /cards?rev=&id=                             → { items, cursor, more }
//   PUT  /cards                   { items: [...] }   → { rev, results }
//   GET  /public  (без входа)                        → { folders, decks }
//
// /public — общие папки: папки с public: true у любого пользователя и
// колоды из них (только колоды владельца папки). Папки издателей (Telegram
// id из config.publisherTelegramIds) — первыми. Больше ничего из чужих
// карточек сервер не отдаёт. В user поле publisher — издатель ли человек
// (ему сайт предлагает перенести колоды-файлы в аккаунт).

const { HttpError, unauthorized, badRequest } = require("./errors");
const { verifyMiniAppInitData, verifyLoginWidget } = require("./telegram");
const { verifyGoogleIdToken } = require("./google");
const { signToken, verifyToken } = require("./jwt");
const { LIMITS, RATES, createRateLimiter } = require("./limits");
const { validateItems } = require("./sync");

function publicUser(u, publishers) {
  const out = { id: u.id, name: u.name || "", photo: u.photo || "", telegram: u.telegramId != null, google: u.googleSub != null };
  if (publishers) out.publisher = u.telegramId != null && publishers.has(String(u.telegramId));
  return out;
}

const confirmation = require("./admin-confirm");
const decks = require("./admin-decks");
const ai = require("./admin-ai");
const platform = require("./admin-settings");
const uploadPolicy = require("./upload-policy");
const audience = require("./audience");
const { automated } = require("./event");
const insights = require("./admin-insights");
const { libraryAdmin, inventory } = require("./admin-library");
const { libraryFile, libraryDelivery } = require("./library");
const { chatRoute } = require("./chat");

function createApp(options) {
  const store = options.store;
  const config = options.config;
  const limits = Object.assign({}, LIMITS, options.limits);
  const rates = Object.assign({}, RATES, options.rates);
  const now = options.now || Date.now;
  const hit = createRateLimiter(now);
  const origins = new Set(config.allowedOrigins || []);
  const publishers = new Set((config.publisherTelegramIds || []).map(String).filter((id) => /^\d{1,20}$/.test(id)));
  const log = options.log || ((...a) => console.error(...a));
  const userOut = (u) => publicUser(u, publishers);

  function cors(origin) {
    const h = { "Vary": "Origin" };
    if (origin && origins.has(origin)) {
      h["Access-Control-Allow-Origin"] = origin;
      h["Access-Control-Allow-Methods"] = "GET, POST, PUT, OPTIONS";
      h["Access-Control-Allow-Headers"] = "Authorization, Content-Type";
      h["Access-Control-Max-Age"] = "86400";
    }
    return h;
  }

  function json(status, data, origin, extra) {
    return {
      status,
      headers: Object.assign({ "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }, cors(origin), extra),
      body: JSON.stringify(data)
    };
  }

  function readJson(req) {
    const body = req.body || "";
    if (Buffer.byteLength(body, "utf8") > limits.maxBodyBytes) throw new HttpError(413, "body_too_large");
    if (!body) return {};
    try {
      const data = JSON.parse(body);
      if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error();
      return data;
    } catch (e) {
      throw badRequest("bad_json");
    }
  }

  function limit(key, max) {
    const wait = hit(key, max);
    if (wait) throw new HttpError(429, "rate_limited", String(wait));
  }

  function authUserId(req) {
    const h = req.headers.authorization || "";
    const m = /^Bearer\s+(\S+)$/.exec(h);
    if (!m) throw unauthorized("no_token");
    const sub = verifyToken(m[1], config.jwtSecret, { now: now() }).sub;
    limit("u:" + sub, rates.user);
    return sub;
  }

  async function activeState(id) {
    const state = await store.getAccountState(id);
    if (state.status !== "active") throw new HttpError(403, "account_blocked");
    return state;
  }

  async function activeId(req) {
    const id = authUserId(req);
    await activeState(id);
    await store.touchAccount(id,now());
    return id;
  }

  // Проверка доказательства входа → { provider, subject, name, photo }.
  async function identityFrom(method, body) {
    if (method === "telegram-miniapp") {
      const t = verifyMiniAppInitData(body.initData, config.botToken, { now: now() });
      return { provider: "telegram", subject: t.telegramId, name: t.name, photo: t.photo };
    }
    if (method === "telegram-widget") {
      const t = verifyLoginWidget(body.user, config.botToken, { now: now() });
      return { provider: "telegram", subject: t.telegramId, name: t.name, photo: t.photo };
    }
    if (method === "google") {
      const g = await verifyGoogleIdToken(body.credential, { clientId: config.googleClientId, getKey: options.getGoogleKey, now: now() });
      return { provider: "google", subject: g.googleSub, name: g.name, photo: g.photo };
    }
    throw new HttpError(404, "not_found");
  }

  function issue(user) {
    const t = signToken(user.id, config.jwtSecret, { now: now() });
    return { token: t.token, expiresAt: t.expiresAt, user: userOut(user) };
  }

  async function route(req) {
    const path = req.path.replace(/\/+$/, "") || "/";
    const m = req.method;

    if (path === "/version" && m === "GET") {
      if (!/^[a-f0-9]{40}$/.test(config.deployedSha || "")) throw new HttpError(503,"version_unavailable");
      return {sha:config.deployedSha};
    }
    if (path === "/internal/upload-result" && m === "POST") return require("./admin-files").scanResult(readJson(req),store,config,now());
    if (path === "/internal/release" && m === "POST") return require("./admin-releases").releaseJob(readJson(req),store,config);
    if (path === "/ai/ticket" && m === "POST") return ai.identityTicket(await activeId(req), config, now());
    if (path.startsWith("/internal/ai/") && m === "POST") return ai.internalAI(path, readJson(req), store, config, now());
    if (path === "/platform/settings" && m === "GET") {
      const current = await store.getConfig("platform", platform.defaults);
      const basicAnalytics = config.basicAnalytics === true;
      return {...platform.projection(current.value, now()),basicAnalytics,
        basicConsentRequired:!basicAnalytics, dailyBrowsers:basicAnalytics && config.dailyBrowsers === true};
    }
    if (m !== "GET" && ["/cards", "/chat", "/reports"].includes(path)) {
      const { value } = await store.getConfig("platform", platform.defaults);
      if (value.maintenance || (path === "/cards" && !value.submissions)) throw new HttpError(503, "maintenance");
    }
    if (path === "/privacy/withdraw" && m === "POST") {
      if (!origins.has(req.headers.origin) || req.headers.authorization) throw new HttpError(403,"origin_denied");
      const subject = audience.visitorSubject(readJson(req).visitor,config.jwtSecret);
      await store.eraseAudience(subject);
      return {erased:true};
    }
    if (path === "/activity" || path === "/activity/basic") {
      if (req.headers.dnt === "1" || req.headers["sec-gpc"] === "1" ||
          req.automated || automated(req.headers)) return {recorded:false};
      if (origins.size && !origins.has(req.headers.origin)) throw new HttpError(403,"origin_denied");
    }
    if (path === "/activity/basic" && m === "POST") {
      if (req.headers.authorization || req.headers.cookie ||
          !origins.has(req.headers.origin)) throw new HttpError(403,"basic_disabled");
      if (Object.keys(req.query || {}).length || Buffer.byteLength(req.body || "") > 128)
        throw badRequest("invalid_counter");
      const body = readJson(req);
      const conditional = config.basicAnalytics !== true;
      if (conditional && (body.consent !== true || body.consentVersion !== audience.consentVersion))
        throw new HttpError(403,"basic_disabled");
      const daily = Object.hasOwn(body,"firstToday");
      if (daily && ((!conditional && config.dailyBrowsers !== true) || typeof body.firstToday !== "boolean"))
        throw badRequest("invalid_counter");
      if (Object.keys(body).length !== (daily ? 3 : 2) + (conditional ? 2 : 0) || typeof body.section !== "string" ||
          !Object.hasOwn(audience.sections,body.section) || typeof body.opening !== "boolean") throw badRequest("invalid_counter");
      return store.incrementBasic(body.section, body.opening, now(), daily ? body.firstToday : null);
    }
    if (path === "/internal/activity/telegram" && m === "POST") {
      if (config.telegramAnalyticsApproved !== true) return {recorded:false};
      const body = readJson(req);
      const event = audience.botEvent(body,body.serviceKey,config.telegramAnalyticsKey,config.jwtSecret);
      return store.recordActivity(event.id,event.kind,event.subject,event.data);
    }
    if (path === "/activity" && m === "POST") {
      let entered = false;
      if (req.headers.authorization) {
        const id = authUserId(req);
        const state = await store.getAccountState(id);
        if (id === config.adminOwnerId || state.role !== "member" || state.status !== "active" || !await store.getUser(id))
          return {recorded:false};
        entered = true;
      }
      const body = readJson(req);
      if (body.kind === "delivery") throw badRequest("invalid_event");
      const event = audience.event(body,config.jwtSecret,entered,now());
      return store.recordActivity(event.id,event.kind,event.subject,event.data);
    }
    if (path.startsWith("/admin/v1/")) {
      const id = authUserId(req);
      const state = await activeState(id);
      const role = id === config.adminOwnerId ? "owner" : state.role;
      if (!config.adminOwnerId || !["owner", "editor", "moderator", "publisher", "administrator", "observer"].includes(role)) throw new HttpError(403, "admin_denied");
      if (!await store.getUser(id)) throw unauthorized("user_gone");
      if (path === "/admin/v1/confirm" && m === "POST")
        return confirmation.issue(id,role,readJson(req),config.jwtSecret,now());
      if (confirmation.rolesFor(m,path)) confirmation.check(id,role,{method:m,path},readJson(req),config.jwtSecret,now());
      if (path.startsWith("/admin/v1/ai/limits/") && ["owner","administrator"].includes(role)) {
        const user = path.split("/").pop();
        if (!/^[a-f0-9-]{36}$/.test(user) || !await store.getUser(user)) throw new HttpError(404,"user_not_found");
        const name = "ai_limit:" + user;
        if (m === "GET") return store.getConfig(name,null);
        if (m === "PUT") {
          const { value,revision,confirmed } = readJson(req);
          if (!Number.isSafeInteger(revision) || revision < 0 || !confirmed || (value !== null &&
            (!Number.isSafeInteger(value) || value < 0 || value > 1000000000))) throw badRequest("invalid_ai_limit");
          return store.saveConfig(name,value,revision,id);
        }
      }
      if (path === "/admin/v1/ai" && ["owner","administrator"].includes(role)) {
        if (m === "GET") return { ...await store.getConfig("ai", ai.defaults), ...await store.aiSummary(new Date(now()).toISOString().slice(0,7)) };
        if (m === "PUT") {
          const { value, revision, confirmed } = readJson(req);
          if (!Number.isSafeInteger(revision) || revision < 0 || !confirmed) throw badRequest("confirmation_required");
          return store.saveConfig("ai", ai.policy(value), revision, id);
        }
      }
      if (path === "/admin/v1/decks" && ["owner","moderator"].includes(role))
        return decks.deckRoute(req, store, id, limits, Array.from(publishers), readJson);
      if (path === "/admin/v1/releases" && ["owner","publisher"].includes(role))
        return require("./admin-releases").releases(req,id,store,config,readJson);
      if (path === "/admin/v1/upload-limits" && m === "PUT" && id === config.adminOwnerId)
        return uploadPolicy.save(store,id,readJson(req));
      if (path === "/admin/v1/settings" && m === "GET" && id === config.adminOwnerId)
        return {...await platform.settingsAdmin(req,store,id,readJson),uploadLimits:await uploadPolicy.current(store)};
      if (path === "/admin/v1/settings" && ["owner","administrator"].includes(role))
        return platform.settingsAdmin(req, store, id, readJson);
      if (path === "/admin/v1/health" && m === "GET") return insights.health({ fetcher:options.healthFetch, store, deployedSha:config.deployedSha });
      if (path === "/admin/v1/overview" && m === "GET") {
        const rows = inventory();
        const [actions,saved,registrations,release] = await Promise.all([
          ["owner","administrator"].includes(role) && store.recentAudit ? store.recentAudit().catch(() => []) : [],
          store.countOpenDrafts?.().catch(() => null),
          store.registrationCount?.(new Date(now() - 7 * 86400000)).catch(() => null),
          store.latestRelease?.().catch(() => null)
        ]);
        return { published:rows.filter(r => r.status === "published").length,
          drafts:rows.filter(r => r.status === "draft").length,saved,registrations,release,actions };
      }
      if (path === "/admin/v1/analytics/now" && m === "GET" && ["owner","observer","administrator"].includes(role))
        return { total:await store.audienceNow(now() - 300000) };
      if (path === "/admin/v1/analytics" && m === "GET" && ["owner","observer","administrator"].includes(role)) {
        const current = now();
        const report = await store.audienceReport(audience.period(req.query || {},current),current);
        const basic = await store.basicReport(report.range,current);
        basic.consentRequired = config.basicAnalytics !== true;
        return {...report,basic,telegramConfigured:Boolean(config.telegramAnalyticsApproved && config.telegramAnalyticsKey)};
      }
      if (path === "/admin/v1/library/intake" && m === "GET" && ["owner","editor"].includes(role))
        return {...require("./admin-intake").options(config),limits:(await uploadPolicy.current(store)).value,recent:store.recentUploads ? await store.recentUploads(id,now()) : []};
      if (path.startsWith("/admin/v1/uploads/") && m === "POST" && ["owner","editor"].includes(role)) {
        if (path === "/admin/v1/uploads/analyze") return require("./admin-intake").analyze(readJson(req),id,store,config,now());
        if (path === "/admin/v1/uploads/intake") return require("./admin-intake").saveIntake(readJson(req),id,role,store,now());
        if (path === "/admin/v1/uploads/scan") return require("./admin-files").scanUpload(readJson(req),id,store,config,now());
        if (path === "/admin/v1/uploads/attach") return require("./admin-files").attachFile(readJson(req),id,store);
        if (path === "/admin/v1/uploads/cover") return require("./admin-files").setCover(readJson(req),id,store);
        if (path === "/admin/v1/uploads/detach") return require("./admin-files").detachFile(readJson(req),id,store);
        const storage = require("./upload-storage").createUploadStorage(config.uploadCredentials);
        const action = path.split("/").pop();
        const limits = action === "start" ? (await uploadPolicy.current(store)).value : undefined;
        return require("./admin-uploads").uploads(action,readJson(req),id,store,storage,now(),limits);
      }
      if (path.startsWith("/admin/v1/storage") && ["owner","editor"].includes(role)) {
        if (path === "/admin/v1/storage/buckets" && m === "GET") return require("./admin-buckets").bucketPage(req.query || {},config.inventoryCredentials);
        if (path === "/admin/v1/storage" && m === "GET") return insights.storageInventory();
        if (path === "/admin/v1/storage/check" && m === "POST") {
          const { material,index } = readJson(req);
          if (!Number.isInteger(index) || index < 0) throw badRequest("invalid_index");
          return insights.inspectFile(material,index,config.library?.bindings);
        }
      }
      if (path.startsWith("/admin/v1/access") && ["owner", "administrator"].includes(role))
        return require("./admin-access").accessAdmin(req, store, id, config.library || {}, readJson);
      if (path.startsWith("/admin/v1/users") && ["owner", "administrator"].includes(role))
        return require("./admin-accounts").accountAdmin(req, store, id, config.adminOwnerId, readJson);
      if (path.startsWith("/admin/v1/library/") && ["owner", "editor"].includes(role))
        return libraryAdmin(req, store, id, readJson);
      if (path === "/admin/v1/session" && m === "GET") return { role };
      throw new HttpError(404, "not_found");
    }

    let auth = /^\/auth\/(link\/)?([a-z-]+)$/.exec(path);
    if (auth) {
      if (m !== "POST") throw new HttpError(405, "method_not_allowed");
      limit("ip-auth:" + req.ip, rates.ipAuth);
      const linking = !!auth[1];
      const userId = linking ? await activeId(req) : null;
      const identity = await identityFrom(auth[2], readJson(req));
      if (!linking) {
        const user = await store.login(identity, now());
        await activeState(user.id);
        return issue(user);
      }
      const res = await store.link(userId, identity, limits, now());
      return { user: userOut(res.user), merged: res.merged };
    }

    const file = /^\/library\/([a-z0-9-]+\/[a-z0-9-]+)$/.exec(path);
    if (file) {
      if (m !== "POST") throw new HttpError(405, "method_not_allowed");
      const user = await store.getUser(await activeId(req));
      if (!user) throw unauthorized("user_gone");
      const grant = await store.getFileGrant(file[1], user.id);
      const body = readJson(req);
      const signed = libraryFile(file[1],user.id,body.download === true,config.library || {},grant?.allowed);
      if (body.download !== true || body.relay !== true) return signed;
      const result = await libraryDelivery(file[1],signed,options.libraryFetch);
      if (result.data && req.headers.dnt !== "1" && req.headers["sec-gpc"] !== "1" && body.analytics && user.id !== config.adminOwnerId) {
        try {
          const state = await store.getAccountState(user.id);
          if (state.role === "member") {
            const event = audience.event({...body.analytics,kind:"delivery",material:file[1].split("/")[0]},config.jwtSecret,true,now());
            await store.recordActivity(event.id,event.kind,event.subject,event.data);
          }
        } catch { /* Analytics must not prevent delivery. */ }
      }
      return result;
    }

    if (path === "/me") {
      if (m !== "GET") throw new HttpError(405, "method_not_allowed");
      const user = await store.getUser(await activeId(req));
      if (!user) throw unauthorized("user_gone");
      return { user: userOut(user) };
    }

    if (path === "/chat") {
      return chatRoute(m, await activeId(req), m === "POST" ? readJson(req) : {}, store);
    }

    if (path === "/cards") {
      const userId = await activeId(req);
      if (m === "GET") {
        const q = req.query || {};
        const rev = q.rev ? Number(q.rev) : 0;
        const id = typeof q.id === "string" ? q.id.slice(0, 120) : "";
        if (!Number.isSafeInteger(rev) || rev < 0) throw badRequest("bad_cursor");
        return store.pull(userId, { rev, id }, limits);
      }
      if (m === "PUT") {
        const items = validateItems(readJson(req).items, limits, now());
        return store.push(userId, items, limits, now());
      }
      throw new HttpError(405, "method_not_allowed");
    }

    if (path === "/reports" && m === "POST") return decks.deckRoute(req, store, await activeId(req), limits, Array.from(publishers), readJson);
    if (path === "/public") {
      if (m !== "GET") throw new HttpError(405, "method_not_allowed");
      const hidden = await store.getConfig("deck_visibility", []);
      return decks.filterDecks(await store.publicCards(Array.from(publishers), { ...limits, moderationKeys: true }), hidden.value);
    }

    throw new HttpError(404, "not_found");
  }

  return async function handle(req) {
    const origin = req.headers.origin || "";
    if (req.method === "OPTIONS") return { status: 204, headers: cors(origin), body: "" };
    try {
      if (req.path === "/activity/basic") limit("basic-global",rates.ip * 10);
      else limit("ip:" + req.ip, rates.ip);
      const data = await route(req);
      return json(200, data, origin);
    } catch (err) {
      if (err instanceof HttpError) {
        const extra = err.status === 429 && /^\d+$/.test(err.message) ? { "Retry-After": err.message } : undefined;
        return json(err.status, { error: err.code }, origin, extra);
      }
      log("Unhandled API error", { name:err?.name || "Error" });
      return json(500, { error: "server_error" }, origin);
    }
  };
}

module.exports = { createApp, publicUser };
