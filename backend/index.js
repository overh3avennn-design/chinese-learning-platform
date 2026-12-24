"use strict";

// Точка входа Yandex Cloud Function (среда nodejs22, entrypoint index.handler).
// Сайт вызывает функцию напрямую (https://functions.yandexcloud.net/<id>),
// можно и через API Gateway — как событие превращается в запрос, см.
// src/event.js.
//
// Переменные окружения (их ставит .github/workflows/backend.yml):
//   TELEGRAM_BOT_TOKEN, GOOGLE_CLIENT_ID, JWT_SECRET — секреты;
//   YDB_CONNECTION — grpcs://…/?database=… из `yc ydb database get`;
//   ALLOWED_ORIGINS — сайты, которым можно обращаться к API (через запятую);
//   PUBLISHER_TELEGRAM_IDS — Telegram id издателей (преподавателя): их общие
//     папки идут в GET /public первыми; через запятую или «|».
//
// К YDB функция ходит с IAM-токеном своего сервисного аккаунта: платформа
// кладёт его в context.token при каждом вызове.

const { Driver, TokenAuthService } = require("ydb-sdk");
const { createApp } = require("./src/app");
const { createYdbStore } = require("./src/store-ydb");
const { parseYdbEndpoint } = require("./src/ydb-endpoint");
const { requestFromEvent } = require("./src/event");
const { loadSnapshot } = require("./src/runtime-config");
const { HttpError } = require("./src/errors");

class ContextTokenAuth extends TokenAuthService {
  setToken(token) {
    this.token = token;
  }
}

const auth = new ContextTokenAuth("");
let driver = null;

async function getDriver() {
  if (!auth.token) throw new Error("No IAM token in context: the function version has no service account");
  if (!driver) {
    const target = parseYdbEndpoint(process.env.YDB_CONNECTION);
    const started = Date.now();
    const d = new Driver(Object.assign({}, target, { authService: auth }));
    if (!(await d.ready(8000))) {
      console.error("ydb: driver not ready after " + (Date.now() - started) + " ms (" + target.endpoint + ")");
      await d.destroy().catch(() => {});
      throw new Error("YDB driver is not ready");
    }
    console.log("ydb: driver ready in " + (Date.now() - started) + " ms");
    driver = d;
  }
  return driver;
}

const store = createYdbStore(getDriver,process.env.ADMIN_OWNER_ID);
async function enqueueScan(task, nonce) {
  const url = `https://storage.yandexcloud.net/chineasy-private/admin-scan-jobs/${task.id}/${nonce}.json`;
  const result = await fetch(url, {
    method: "PUT", redirect: "error", signal: AbortSignal.timeout(6000),
    headers: { Authorization: "Bearer " + auth.token, "Content-Type": "application/json", "If-None-Match": "*" },
    body: JSON.stringify(task)
  });
  if (!result.ok && result.status !== 412) throw new Error("scan enqueue failed");
}
const config = {
    aiTrial: process.env.AI_TRIAL === "pr17",
    invokeScanner: process.env.SCANNER_TRIGGER_READY === "true" ? enqueueScan :
      /^[a-z0-9]{12,32}$/.test(process.env.SCANNER_FUNCTION_ID || "") ? async task => {
      const result = await fetch("https://functions.yandexcloud.net/" + process.env.SCANNER_FUNCTION_ID + "?integration=async", {
        method:"POST",headers:{ Authorization:"Bearer " + auth.token,"Content-Type":"application/json" },
        body:JSON.stringify(task),redirect:"error",signal:AbortSignal.timeout(6000)
      });
      if (result.status !== 202) throw new Error("scan dispatch failed");
    } : null,
    basicAnalytics: process.env.BASIC_ANALYTICS_APPROVED === "true",
    dailyBrowsers: process.env.DAILY_BROWSERS_APPROVED === "true",
    telegramAnalyticsApproved: process.env.TELEGRAM_ANALYTICS_APPROVED === "true",
    deployedSha: process.env.DEPLOYED_SHA,
    enablePromotion: process.env.APPROVED_PAGES_RELEASES === "true",
    adminOwnerId: process.env.ADMIN_OWNER_ID,
    botToken: process.env.TELEGRAM_BOT_TOKEN,
    googleClientId: process.env.GOOGLE_CLIENT_ID,
    jwtSecret: process.env.JWT_SECRET,
    allowedOrigins: (process.env.ALLOWED_ORIGINS || "").split(/[|,\s]+/).filter(Boolean),
    publisherTelegramIds: (process.env.PUBLISHER_TELEGRAM_IDS || "").split(/[|,\s]+/).filter(Boolean)
};
let app;
let retryAt = 0;
async function configuredApp() {
  let values;
  try {
    values = await loadSnapshot(process.env.SERVICE_CONFIG,"service","chineasy-private",auth.token);
  } catch {
    retryAt = Date.now() + 15000;
  }
  const loadReleaseConfig = async () => {
    try {
      if (!values) throw Error("service_configuration_unavailable");
      const [,release] = await Promise.all([
        loadSnapshot(process.env.SERVICE_CONFIG,"service","chineasy-private",auth.token),
        loadSnapshot(process.env.RELEASE_CONFIG,"release","chineasy-private",auth.token)
      ]);
      return release;
    } catch {
      throw new HttpError(503,"release_not_configured");
    }
  };
  return createApp({ store, config:{...config,...values,loadReleaseConfig} });
}

module.exports.handler = async function (event, context) {
  if (context && context.token && context.token.access_token) auth.setToken(context.token.access_token);
  if (!app || (retryAt && Date.now() >= retryAt)) {
    retryAt = 0;
    app = configuredApp().catch(err => { app = null; throw err; });
  }
  let handle;
  try { handle = await app; }
  catch { return {statusCode:503,headers:{"Cache-Control":"no-store"},body:JSON.stringify({error:"configuration_unavailable"})}; }
  const res = await handle(requestFromEvent(event));
  return { statusCode: res.status, headers: res.headers, body: res.body, isBase64Encoded: false };
};
