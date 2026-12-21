"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const { createApp } = require("../src/app");
const { requestFromEvent } = require("../src/event");
const { createMemoryStore } = require("./memory-store");
const { signInitData, signWidget, makeGoogleSigner } = require("./sign");

const TOKEN = "1234567890:TEST_test-token_ABCDEFGHIJKLMNOPQRSTUV";
const CLIENT = "123-abc.apps.googleusercontent.com";
const ORIGIN = "https://overh3avennn-design.github.io";
const g = makeGoogleSigner();

function setup(opts) {
  let clock = 1_800_000_000_000;
  const store = createMemoryStore();
  const app = createApp(Object.assign({
    store,
    config: { botToken: TOKEN, googleClientId: CLIENT, jwtSecret: crypto.randomBytes(48).toString("base64"), allowedOrigins: [ORIGIN] },
    getGoogleKey: g.getKey,
    now: () => clock,
    log: () => {}
  }, opts));
  async function call(method, path, body, token, extra) {
    const [p, qs] = path.split("?");
    const res = await app(Object.assign({
      method, path: p, query: Object.fromEntries(new URLSearchParams(qs || "")),
      headers: Object.assign({ origin: ORIGIN }, token ? { authorization: "Bearer " + token } : {}),
      body: body === undefined ? "" : typeof body === "string" ? body : JSON.stringify(body),
      ip: "10.0.0.1"
    }, extra));
    return { status: res.status, headers: res.headers, data: res.body ? JSON.parse(res.body) : null };
  }
  const nowS = () => Math.floor(clock / 1000);
  const tg = (id) => call("POST", "/auth/telegram-miniapp", { initData: signInitData({ user: { id, first_name: "U" + id }, auth_date: String(nowS()) }, TOKEN) });
  const widget = (id) => signWidget({ id, first_name: "W" + id, auth_date: nowS() }, TOKEN);
  const google = (sub) => g.sign({ iss: "accounts.google.com", aud: CLIENT, sub, name: "G" + sub, iat: nowS(), exp: nowS() + 3600 });
  return { app, store, call, tg, widget, google, tick: (ms) => { clock += ms; }, now: () => clock };
}

const deck = (title) => ({ title, words: [{ hanzi: "你好", pinyin: "nǐ hǎo", translation: "привет" }] });

test("без пропуска и с плохим пропуском — 401", async () => {
  const { call } = setup();
  assert.equal((await call("GET", "/cards")).status, 401);
  assert.equal((await call("PUT", "/cards", { items: [] })).status, 401);
  assert.equal((await call("GET", "/me")).status, 401);
  assert.equal((await call("GET", "/cards", undefined, "abc.def.ghi")).status, 401);
  assert.equal((await call("POST", "/auth/link/google", { credential: "x" })).status, 401);
});

test("CORS: свой сайт — да, чужой — без разрешающих заголовков", async () => {
  const { call } = setup();
  const pre = await call("OPTIONS", "/cards");
  assert.equal(pre.status, 204);
  assert.equal(pre.headers["Access-Control-Allow-Origin"], ORIGIN);
  const evil = await call("OPTIONS", "/cards", undefined, null, { headers: { origin: "https://evil.example" } });
  assert.equal(evil.headers["Access-Control-Allow-Origin"], undefined);
});

test("вход через Mini App, виджет и Google; тот же человек — тот же аккаунт", async () => {
  const { call, tg, widget, google } = setup();
  const a = await tg(111);
  assert.equal(a.status, 200);
  assert.ok(a.data.token);
  assert.deepEqual([a.data.user.telegram, a.data.user.google], [true, false]);
  const b = await call("POST", "/auth/telegram-widget", { user: widget(111) });
  assert.equal(b.data.user.id, a.data.user.id);           // тот же Telegram — тот же аккаунт
  const c = await call("POST", "/auth/google", { credential: google("g-1") });
  assert.equal(c.status, 200);
  assert.notEqual(c.data.user.id, a.data.user.id);
  const me = await call("GET", "/me", undefined, a.data.token);
  assert.equal(me.data.user.name, "W111");
});

test("поддельный вход — 401, мусор — 400", async () => {
  const { call, widget } = setup();
  const w = widget(5);
  w.id = 6;
  assert.equal((await call("POST", "/auth/telegram-widget", { user: w })).status, 401);
  assert.equal((await call("POST", "/auth/telegram-miniapp", { initData: "user=%7B%22id%22%3A1%7D&auth_date=1&hash=" + "0".repeat(64) })).status, 401);
  assert.equal((await call("POST", "/auth/google", { credential: "a.b.c" })).status, 401);
  assert.equal((await call("POST", "/auth/google", "{not json")).status, 400);
  assert.equal((await call("POST", "/auth/unknown", {})).status, 404);
  assert.equal((await call("GET", "/auth/google")).status, 405);
});

test("карточки: свои видны, чужие — нет, user_id из тела не действует", async () => {
  const { call, tg, tick } = setup();
  const A = (await tg(1)).data;
  const B = (await tg(2)).data;
  const put = await call("PUT", "/cards", { items: [{ id: "deck:my-a", data: deck("A"), updatedAt: 1 }] }, A.token);
  assert.equal(put.status, 200);
  assert.equal(put.data.results[0].status, "ok");

  const bView = await call("GET", "/cards", undefined, B.token);
  assert.deepEqual(bView.data.items, []);

  // B пытается записать в аккаунт A, подставив его id
  tick(1000);
  await call("PUT", "/cards", { user_id: A.user.id, userId: A.user.id, items: [{ id: "deck:my-a", data: deck("взлом"), updatedAt: 999999 }] }, B.token);
  const aView = await call("GET", "/cards?user_id=" + A.user.id, undefined, A.token);
  assert.equal(aView.data.items.length, 1);
  assert.equal(aView.data.items[0].data.title, "A");
  const bView2 = await call("GET", "/cards", undefined, B.token);
  assert.equal(bView2.data.items[0].data.title, "взлом");  // попало в свой же аккаунт B
});

test("карточки: новее побеждает, удаление доходит, курсор отдаёт только новое", async () => {
  const { call, tg, tick } = setup();
  const A = (await tg(1)).data;
  await call("PUT", "/cards", { items: [{ id: "deck:x", data: deck("v2"), updatedAt: 200 }] }, A.token);
  tick(10);
  const stale = await call("PUT", "/cards", { items: [{ id: "deck:x", data: deck("v1"), updatedAt: 100 }] }, A.token);
  assert.equal(stale.data.results[0].status, "stale");
  const all = await call("GET", "/cards", undefined, A.token);
  assert.equal(all.data.items[0].data.title, "v2");
  const cur = all.data.cursor;
  const none = await call("GET", "/cards?rev=" + cur.rev + "&id=" + encodeURIComponent(cur.id), undefined, A.token);
  assert.deepEqual(none.data.items, []);
  tick(10);
  await call("PUT", "/cards", { items: [{ id: "deck:x", deleted: true, updatedAt: 300 }] }, A.token);
  const after = await call("GET", "/cards?rev=" + cur.rev + "&id=" + encodeURIComponent(cur.id), undefined, A.token);
  assert.equal(after.data.items.length, 1);
  assert.equal(after.data.items[0].deleted, true);
});

test("карточки: проверка строк — id, размер, повтор, число строк", async () => {
  const { call, tg } = setup();
  const A = (await tg(1)).data;
  const put = (items) => call("PUT", "/cards", { items }, A.token);
  assert.equal((await put([{ id: "../etc", data: {}, updatedAt: 1 }])).status, 400);
  assert.equal((await put([{ id: "deck:a", data: "str", updatedAt: 1 }])).status, 400);
  assert.equal((await put([{ id: "deck:a", data: {}, updatedAt: 1 }, { id: "deck:a", data: {}, updatedAt: 1 }])).status, 400);
  assert.equal((await put([{ id: "deck:a", data: { t: "x".repeat(140 * 1024) }, updatedAt: 1 }])).status, 413);
  const many = Array.from({ length: 101 }, (_, i) => ({ id: "deck:a" + i, data: {}, updatedAt: 1 }));
  assert.equal((await put(many)).status, 413);
  assert.equal((await call("PUT", "/cards", "x".repeat(1024 * 1024 + 1), A.token)).status, 413);
});

test("квоты: всего строк и байт на пользователя, суточный лимит записей", async () => {
  const { call, tg } = setup({ limits: { maxRows: 3, maxBytes: 4000, writesPerDay: 5 } });
  const A = (await tg(1)).data;
  const items = Array.from({ length: 4 }, (_, i) => ({ id: "deck:q" + i, data: { t: "x" }, updatedAt: 1 }));
  const r = await call("PUT", "/cards", { items }, A.token);
  assert.deepEqual(r.data.results.map((x) => x.status), ["ok", "ok", "ok", "quota"]);
  const big = await call("PUT", "/cards", { items: [{ id: "deck:q0", data: { t: "x".repeat(5000) }, updatedAt: 2 }] }, A.token);
  assert.equal(big.data.results[0].status, "quota");
  for (let i = 0; i < 3; i++) await call("PUT", "/cards", { items: [{ id: "deck:q1", data: { t: "y" }, updatedAt: 10 + i }] }, A.token);
  assert.equal((await call("PUT", "/cards", { items: [{ id: "deck:q1", data: { t: "z" }, updatedAt: 99 }] }, A.token)).status, 429);
});

test("частота: больше 60 запросов в минуту от пользователя — 429, через минуту снова можно", async () => {
  const { call, tg, tick } = setup({ rates: { ip: 1000, ipAuth: 1000, user: 60 } });
  const A = (await tg(1)).data;
  let last;
  for (let i = 0; i < 61; i++) last = await call("GET", "/cards", undefined, A.token);
  assert.equal(last.status, 429);
  assert.ok(Number(last.headers["Retry-After"]) > 0);
  tick(61000);
  assert.equal((await call("GET", "/cards", undefined, A.token)).status, 200);
});

test("частота: входы с одного IP ограничены", async () => {
  const { tg } = setup({ rates: { ip: 1000, ipAuth: 3, user: 1000 } });
  for (let i = 0; i < 3; i++) assert.equal((await tg(1)).status, 200);
  assert.equal((await tg(1)).status, 429);
});

test("пагинация: большой аккаунт отдаётся страницами без пропусков", async () => {
  const { call, tg, tick } = setup({ limits: { pullPageRows: 7 } });
  const A = (await tg(1)).data;
  for (let b = 0; b < 3; b++) {
    const items = Array.from({ length: 10 }, (_, i) => ({ id: "progress:d" + b + "-" + i, data: { words: {} }, updatedAt: 1 }));
    await call("PUT", "/cards", { items }, A.token);
    tick(5);
  }
  const got = new Set();
  let cursor = { rev: 0, id: "" };
  for (let guard = 0; guard < 20; guard++) {
    const r = await call("GET", "/cards?rev=" + cursor.rev + "&id=" + encodeURIComponent(cursor.id), undefined, A.token);
    r.data.items.forEach((it) => got.add(it.id));
    cursor = r.data.cursor;
    if (!r.data.more) break;
  }
  assert.equal(got.size, 30);
});

test("привязка: Google к Telegram-аккаунту, потом вход через Google — тот же аккаунт", async () => {
  const { call, tg, google } = setup();
  const A = (await tg(1)).data;
  const l = await call("POST", "/auth/link/google", { credential: google("g-9") }, A.token);
  assert.equal(l.status, 200);
  assert.deepEqual([l.data.user.telegram, l.data.user.google, l.data.merged], [true, true, false]);
  const viaGoogle = await call("POST", "/auth/google", { credential: google("g-9") });
  assert.equal(viaGoogle.data.user.id, A.user.id);
  // второй Google к тому же аккаунту — нельзя
  assert.equal((await call("POST", "/auth/link/google", { credential: google("g-10") }, A.token)).status, 409);
});

test("привязка со слиянием: карточки второго аккаунта переезжают, ничего не теряется", async () => {
  const { call, tg, google, widget, tick } = setup();
  const A = (await tg(1)).data;                              // телефон: Telegram
  const G = (await call("POST", "/auth/google", { credential: google("g-1") })).data;   // ноутбук: Google
  await call("PUT", "/cards", { items: [
    { id: "deck:my-phone", data: deck("с телефона"), updatedAt: 10 },
    { id: "progress:hsk1", data: { words: { "你|nǐ": "learning", "好|hǎo": "learned" } }, updatedAt: 10 },
    { id: "folders", data: [{ id: "f1", title: "Папка", decks: ["a"] }], updatedAt: 10 }
  ] }, A.token);
  await call("PUT", "/cards", { items: [
    { id: "deck:my-laptop", data: deck("с ноутбука"), updatedAt: 20 },
    { id: "progress:hsk1", data: { words: { "你|nǐ": "learned", "我|wǒ": "learning" } }, updatedAt: 20 },
    { id: "folders", data: [{ id: "f1", title: "Папка", decks: ["b"] }, { id: "f2", title: "Вторая", decks: [] }], updatedAt: 20 }
  ] }, G.token);
  tick(100);
  const l = await call("POST", "/auth/link/google", { credential: google("g-1") }, A.token);
  assert.equal(l.status, 200);
  assert.equal(l.data.merged, true);
  const all = (await call("GET", "/cards", undefined, A.token)).data.items;
  const byId = Object.fromEntries(all.map((i) => [i.id, i.data]));
  assert.ok(byId["deck:my-phone"] && byId["deck:my-laptop"]);
  assert.deepEqual(byId["progress:hsk1"].words, { "你|nǐ": "learned", "好|hǎo": "learned", "我|wǒ": "learning" });
  assert.deepEqual(byId.folders.map((f) => f.id), ["f1", "f2"]);
  assert.deepEqual(byId.folders[0].decks.sort(), ["a", "b"]);
  // старый пропуск слитого аккаунта больше не работает
  assert.equal((await call("GET", "/cards", undefined, G.token)).status, 401);
  // вход через Google теперь ведёт в общий аккаунт
  assert.equal((await call("POST", "/auth/google", { credential: google("g-1") })).data.user.id, A.user.id);
  // аккаунт с двумя входами в третий не сливается
  const T2 = (await call("POST", "/auth/telegram-widget", { user: widget(2) })).data;
  assert.equal((await call("POST", "/auth/link/google", { credential: google("g-1") }, T2.token)).status, 409);
});

// ------------------------------------------------------- общие папки
const PUB = 777;                     // Telegram id издателя (преподавателя) в тестах
const W = (h, t) => ({ hanzi: h, pinyin: "", translation: t });

test("общие папки: у любого пользователя видна папка с отметкой и только её колоды", async () => {
  const { call, tg, tick, store } = setupPublisher();
  const P = (await tg(PUB)).data;
  const U = (await tg(5)).data;
  assert.equal(P.user.publisher, true);
  assert.equal(U.user.publisher, false);
  await call("PUT", "/cards", { items: [
    { id: "deck:conf-1", data: { title: "01.10-conf", words: [{ hanzi: "石头", pinyin: "shítou", translation: "камень", secret: "x" }] }, updatedAt: 10 },
    { id: "deck:conf-2", data: { title: "21.10-conf", words: [W("碎", "разбить")] }, updatedAt: 10 },
    { id: "deck:private", data: { title: "Личная", words: [W("秘密", "секрет")] }, updatedAt: 10 },
    { id: "progress:conf-1", data: { words: { "石头|shítou": "learned" } }, updatedAt: 10 },
    { id: "folders", data: [
      { id: "folder-conf", title: "конфуций", decks: ["conf-1", "conf-2", "26-09-conf"], public: true },
      { id: "folder-mine", title: "Мои", decks: ["private", "conf-1"] }
    ], updatedAt: 10 }
  ] }, P.token);
  tick(100);
  // Ученик публикует свою папку и пытается подложить в неё колоду учителя
  // своей колодой с тем же id.
  await call("PUT", "/cards", { items: [
    { id: "deck:u-deck", data: { title: "Мои слова", words: [W("书", "книга")] }, updatedAt: 10 },
    { id: "deck:conf-1", data: { title: "ПОДМЕНА", words: [W("假", "подделка")] }, updatedAt: 10 },
    { id: "deck:u-private", data: { title: "Только мне", words: [W("我", "я")] }, updatedAt: 10 },
    { id: "folders", data: [
      { id: "f-u", title: "Для всех", decks: ["u-deck", "conf-1", "u-gone"], public: true },
      { id: "f-u-me", title: "Себе", decks: ["u-private"] }
    ], updatedAt: 10 }
  ] }, U.token);
  // без входа
  const r = await call("GET", "/public");
  assert.equal(r.status, 200);
  assert.equal(r.headers["Cache-Control"], "no-store");
  assert.deepEqual(r.data.folders, [
    { id: "folder-conf", title: "конфуций", decks: ["conf-1", "conf-2"] },     // учитель — первым; 26-09-conf нет
    { id: "f-u", title: "Для всех", decks: ["u-deck"] }                         // conf-1 ученика не подкладывается
  ]);
  assert.deepEqual(r.data.decks.map((d) => d.id), ["conf-1", "conf-2", "u-deck"]);
  assert.deepEqual(r.data.decks[0].words, [{ hanzi: "石头", pinyin: "shítou", translation: "камень" }]);
  const text = JSON.stringify(r.data);
  assert.ok(!/秘密|Личная|folder-mine|progress|secret|learned|ПОДМЕНА|Только мне|f-u-me/.test(text), text);
  assert.deepEqual(Array.from(store.publicOwners.keys()).sort(), [P.user.id, U.user.id].sort());
  // свои карточки по-прежнему видит только владелец
  const theirs = (await call("GET", "/cards", undefined, U.token)).data.items.map((i) => i.id).sort();
  assert.deepEqual(theirs, ["deck:conf-1", "deck:u-deck", "deck:u-private", "folders"]);
  assert.equal((await call("PUT", "/public", {})).status, 405);
});

test("общие папки: без издателей в настройках видны папки учеников", async () => {
  const { call, tg, tick } = setup();
  const A = (await tg(41)).data;
  assert.deepEqual((await call("GET", "/public")).data, { folders: [], decks: [] });
  await call("PUT", "/cards", { items: [
    { id: "deck:a", data: { title: "A", words: [W("一", "один")] }, updatedAt: 10 },
    { id: "folders", data: [{ id: "f", title: "Общая", decks: ["a"], public: true }], updatedAt: 10 }
  ] }, A.token);
  tick(61000);                       // ответ помнится минуту
  const r = await call("GET", "/public");
  assert.deepEqual(r.data.folders, [{ id: "f", title: "Общая", decks: ["a"] }]);
  assert.deepEqual(r.data.decks.map((d) => d.id), ["a"]);
});

test("общие папки: снятая отметка или удалённая колода пропадают из общего доступа", async () => {
  const { call, tg, tick, store } = setup();
  const A = (await tg(42)).data;
  await call("PUT", "/cards", { items: [
    { id: "deck:a", data: { title: "A", words: [W("一", "один")] }, updatedAt: 10 },
    { id: "deck:b", data: { title: "B", words: [W("二", "два")] }, updatedAt: 10 },
    { id: "folders", data: [{ id: "f", title: "conf", decks: ["a", "b"], public: true }], updatedAt: 10 }
  ] }, A.token);
  assert.deepEqual((await call("GET", "/public")).data.decks.map((d) => d.id), ["a", "b"]);
  tick(61000);                       // ответ помнится минуту
  await call("PUT", "/cards", { items: [{ id: "deck:b", deleted: true, updatedAt: 20 }] }, A.token);
  assert.deepEqual((await call("GET", "/public")).data.decks.map((d) => d.id), ["a"]);
  tick(61000);
  await call("PUT", "/cards", { items: [{ id: "folders", data: [{ id: "f", title: "conf", decks: ["a"] }], updatedAt: 30 }] }, A.token);
  assert.deepEqual((await call("GET", "/public")).data, { folders: [], decks: [] });
  assert.equal(store.publicOwners.has(A.user.id), false);
});

test("общие папки: при слиянии аккаунтов общая папка остаётся общей", async () => {
  const { call, tg, google, tick, store } = setup();
  const A = (await tg(43)).data;
  const G = (await call("POST", "/auth/google", { credential: google("g-43") })).data;
  await call("PUT", "/cards", { items: [
    { id: "deck:g", data: { title: "Из Google", words: [W("好", "хорошо")] }, updatedAt: 10 },
    { id: "folders", data: [{ id: "fg", title: "Общая из Google", decks: ["g"], public: true }], updatedAt: 10 }
  ] }, G.token);
  assert.ok(store.publicOwners.has(G.user.id));
  tick(100);
  const l = await call("POST", "/auth/link/google", { credential: google("g-43") }, A.token);
  assert.equal(l.data.merged, true);
  assert.equal(store.publicOwners.has(G.user.id), false);
  assert.equal(store.publicOwners.has(A.user.id), true);
  tick(61000);
  const r = await call("GET", "/public");
  assert.deepEqual(r.data.folders.map((f) => f.id), ["fg"]);
  assert.deepEqual(r.data.decks.map((d) => d.id), ["g"]);
});

function setupPublisher() {
  const base = setup();
  const app = createApp({
    store: base.store,
    config: { botToken: TOKEN, googleClientId: CLIENT, jwtSecret: crypto.randomBytes(48).toString("base64"), allowedOrigins: [ORIGIN], publisherTelegramIds: [String(PUB)] },
    getGoogleKey: g.getKey,
    now: base.now,
    log: () => {}
  });
  async function call(method, path, body, token) {
    const [p, qs] = path.split("?");
    const res = await app({
      method, path: p, query: Object.fromEntries(new URLSearchParams(qs || "")),
      headers: Object.assign({ origin: ORIGIN }, token ? { authorization: "Bearer " + token } : {}),
      body: body === undefined ? "" : JSON.stringify(body), ip: "10.0.0.2"
    });
    return { status: res.status, headers: res.headers, data: res.body ? JSON.parse(res.body) : null };
  }
  const tg = (id) => call("POST", "/auth/telegram-miniapp", { initData: signInitData({ user: { id, first_name: "U" + id }, auth_date: String(Math.floor(base.now() / 1000)) }, TOKEN) });
  return { call, tg, tick: base.tick, store: base.store };
}

test("закрытый файл: JWT и явное разрешение на опубликованный файл", async () => {
  const ref = Object.keys(require("../src/library-files.json"))[0];
  const library = {
    grants: {}, bindings: { [ref]: { bucket: "chineasy-private", key: "fixture.pdf" } },
    credentials: { accessKeyId: "fixture", secretAccessKey: "fixture" }
  };
  const { app, call, tg } = setup({ config: { botToken: TOKEN, jwtSecret: "a".repeat(48), library } });
  const reader = (await tg(1)).data;
  const path = "/library/" + ref;
  assert.equal((await call("POST", path)).status, 401);
  assert.equal((await call("POST", path, { key: "fixture.pdf" }, reader.token)).status, 403);
  library.grants[ref] = [reader.user.id];
  // Тот же формат вызова Cloud Functions, который использует браузер.
  const allowed = await app(requestFromEvent({
    httpMethod: "POST",
    queryStringParameters: { r: path },
    body: JSON.stringify({ download: true, _token: reader.token })
  }));
  assert.equal(allowed.status, 200);
  const url = new URL(JSON.parse(allowed.body).url);
  assert.equal(url.searchParams.get("X-Amz-Expires"), "60");
  assert.equal(url.searchParams.get("response-content-disposition"), "attachment");
  assert.ok(url.searchParams.get("X-Amz-Signature"));
  assert.equal(allowed.headers["Cache-Control"], "no-store");
  assert.equal((await call("POST", "/library/missing/main", {}, reader.token)).status, 403);
});

test("admin session requires configured owner, signed session and existing account", async () => {
  const config = { botToken: TOKEN, jwtSecret: crypto.randomBytes(48).toString("base64") };
  const { call, tg } = setup({ config });
  const a = (await tg(100)).data;
  const b = (await tg(101)).data;
  const route = "/admin/v1/session";
  assert.equal((await call("GET", route)).status, 401);
  assert.equal((await call("GET", route, {}, a.token)).status, 403);
  config.adminOwnerId = a.user.id;
  assert.equal((await call("GET", route, { role: "owner" }, b.token)).status, 403);
  assert.equal((await call("GET", route, {}, a.token)).data.role, "owner");
});

test("blocked account loses access on an existing token", async () => {
  const { call, tg, store } = setup();
  const session = (await tg(110)).data;
  store.getAccountState = async () => ({ status: "blocked", role: "editor" });
  for (const route of ["/cards", "/me", "/chat", "/admin/v1/session"])
    assert.equal((await call("GET", route, {}, session.token)).status, 403);
});

test("owner grants and revokes an indexed document for an existing reader", async () => {
  const ref = Object.keys(require("../src/library-files.json"))[0];
  const config = { botToken: TOKEN, jwtSecret: "a".repeat(48), library: { bindings: {
    [ref]: { bucket: "chineasy-private", key: "test.docx" } }, credentials: { accessKeyId: "test", secretAccessKey: "test" } } };
  const { call, tg } = setup({ config });
  const owner = (await tg(10)).data;
  const reader = (await tg(11)).data;
  config.adminOwnerId = owner.user.id;
  const url = "/admin/v1/access/" + ref;
  const input = { user: reader.user.id, revision: 0, allowed: true };
  assert.equal((await call("PUT", url, input, reader.token)).status, 403);
  async function confirmed(payload) {
    const permit = await call("POST","/admin/v1/confirm",{method:"PUT",target:url,payload},owner.token);
    return call("PUT",url,{...payload,confirmation:permit.data.token},owner.token);
  }
  assert.equal((await call("PUT",url,input,owner.token)).status,409);
  assert.equal((await confirmed(input)).status, 200);
  assert.equal((await call("POST", "/library/" + ref, { download: true }, reader.token)).status, 200);
  config.library.grants = { [ref]: [reader.user.id] };
  assert.equal((await confirmed({ ...input, revision: 1, allowed: false })).status, 200);
  assert.equal((await call("POST", "/library/" + ref, {}, reader.token)).status, 403);
});

test("document relay authenticates before fetching and rejects bytes with a mismatched checksum", async () => {
  const fileIndex = require("../src/library-files.json");
  const ref = Object.keys(fileIndex)[0];
  const config = {botToken:TOKEN,jwtSecret:"a".repeat(48),library:{bindings:{[ref]:{bucket:"chineasy-private",key:"test.docx"}},
    credentials:{accessKeyId:"test",secretAccessKey:"test"},grants:{}}};
  let calls = 0;
  const {call,tg} = setup({config,libraryFetch:async () => {
    calls++;
    return new Response(Buffer.alloc(fileIndex[ref].size),{headers:{"content-length":fileIndex[ref].size}});
  }});
  const reader = (await tg(71)).data;
  const path = "/library/" + ref;
  const input = {download:true,relay:true};
  assert.equal((await call("POST",path,input,reader.token)).status,403);
  assert.equal(calls,0);
  config.library.grants[ref] = [reader.user.id];
  assert.equal((await call("POST",path,input,reader.token)).data.error,"library_checksum_mismatch");
  assert.equal(calls,1);
});

test("analytics rejects delivery claims, excludes admin sessions and accepts only authorized bot updates",async () => {
  const config = {botToken:TOKEN,jwtSecret:"a".repeat(48),basicAnalytics:true,telegramAnalyticsKey:"b".repeat(48)};
  const {call,tg,store} = setup({config});
  const owner = (await tg(31)).data;
  const reader = (await tg(32)).data;
  config.adminOwnerId = owner.user.id;
  const saved = new Map();
  store.recordActivity = async (id,kind,subject,data) => {
    if (!saved.has(id)) saved.set(id,{kind,subject,data});
    return {recorded:true};
  };
  const draft = {event:crypto.randomUUID(),visitor:crypto.randomUUID(),visit:crypto.randomUUID(),kind:"page",page:"/",consent:true,consentAt:1800000000000,consentVersion:"2026-12-20"};
  assert.equal((await call("POST","/activity",draft,owner.token)).data.recorded,false);
  assert.equal((await call("POST","/activity",{...draft,consent:false},reader.token)).status,400);
  assert.equal((await call("POST","/activity",{...draft,kind:"delivery"},reader.token)).status,400);
  assert.equal((await call("POST","/activity",draft,reader.token)).status,200);
  assert.equal(JSON.parse(saved.get(draft.event).data).entered,true);
  const bot = {update:100,serviceKey:config.telegramAnalyticsKey};
  assert.equal((await call("POST","/internal/activity/telegram",bot)).data.recorded,false);
  assert.equal(saved.size,1);
  config.telegramAnalyticsApproved = true;
  assert.equal((await call("POST","/internal/activity/telegram",{...bot,serviceKey:"bad"})).status,403);
  await call("POST","/internal/activity/telegram",bot);
  await call("POST","/internal/activity/telegram",bot);
  assert.equal(saved.size,2);
});

test("platform settings pause deck writes and maintenance also pauses chat and reports", async () => {
  const { call,tg,store } = setup();
  const token = (await tg(91)).data.token;
  const getConfig = store.getConfig;
  let settings = {maintenance:false,submissions:false,ai:true};
  store.getConfig = (name,value) => name === "platform" ? {value:settings,revision:1} : getConfig(name,value);
  assert.equal((await call("PUT","/cards",{items:[{id:"deck:maint",data:deck("Test"),updatedAt:1}]},token)).status,503);
  assert.equal((await call("GET","/cards",undefined,token)).status,200);
  assert.equal((await call("GET","/platform/settings")).data.submissions,false);
  settings = {...settings,submissions:true};
  assert.equal((await call("PUT","/cards",{items:[{id:"deck:maint",data:deck("Test"),updatedAt:1}]},token)).status,200);
  settings = {...settings,maintenance:true};
  for (const [method,path] of [["PUT","/cards"],["POST","/chat"],["POST","/reports"]]) {
    const response = await call(method,path,{},token);
    assert.deepEqual([response.status,response.data.error],[503,"maintenance"]);
  }
  assert.equal((await call("GET","/cards",undefined,token)).status,200);
});

test("upload limits require a confirmed owner session and reach intake",async()=>{
  const config = {botToken:TOKEN,jwtSecret:crypto.randomBytes(48).toString("base64")};
  const {call,tg,store} = setup({config});
  const owner = (await tg(10)).data, other = (await tg(11)).data;
  config.adminOwnerId = owner.user.id;
  const target="/admin/v1/upload-limits",value={documentMiB:30,videoMiB:100,files:4};
  const payload={revision:0,value};
  store.getAccountState=async()=>({status:"active",role:"administrator"});
  assert.equal((await call("PUT",target,payload)).status,401);
  assert.equal((await call("PUT",target,payload,other.token)).status,403);
  assert.equal((await call("PUT",target,payload,owner.token)).status,409);
  const {data}=await call("POST","/admin/v1/confirm",{method:"PUT",target,payload},owner.token);
  const values=new Map();
  store.saveConfig=(key,v)=>{values.set(key,v);return {revision:1};};
  store.getConfig=(key,v)=>({value:values.get(key)||v,revision:values.has(key)?1:0});
  assert.equal((await call("PUT",target,{...payload,confirmation:data.token},owner.token)).status,200);
  assert.deepEqual((await call("GET","/admin/v1/library/intake",{},owner.token)).data.limits,value);
  assert.equal((await call("GET","/admin/v1/settings",{},other.token)).data.uploadLimits,undefined);
});

test("basic counters default off, accept only bounded aggregates without account or signals",async()=>{
  const body = {section:"home",opening:true};
  const {call,store} = setup({config:{allowedOrigins:[ORIGIN],basicAnalytics:true}});
  const path = "/activity/basic";
  const saved = [];
  store.incrementBasic = (...args)=>saved.push(args);
  assert.equal((await setup().call("POST",path,body)).status,403);
  for (const field of [{visitor:"x"},{section:"other"},{opening:1}])
    assert.equal((await call("POST",path,{...body,...field})).status,400);
  assert.equal((await call("POST",path,body,"token")).status,403);
  assert.equal((await call("POST",path+"?visitor=extra",body)).status,400);
  assert.equal((await call("POST",path," ".repeat(128)+JSON.stringify(body))).status,400);
  for (const headers of [{dnt:"1"},{"sec-gpc":"1"},{cookie:"x=y"},{origin:"https://other.example"}])
    await call("POST",path,body,null,{headers:{origin:ORIGIN,...headers}});
  assert.equal((await call("POST",path,body)).status,200);
  assert.deepEqual(saved,[["home",true,1800000000000,null]]);
  assert.equal((await call("POST",path,{...body,firstToday:true})).status,400);
  const daily = setup({config:{allowedOrigins:[ORIGIN],basicAnalytics:true,dailyBrowsers:true}});
  daily.store.incrementBasic = (...args)=>saved.push(args);
  for (const field of [{firstToday:"id"},{firstToday:1},{firstToday:true,visitor:"x"}])
    assert.equal((await daily.call("POST",path,{...body,...field})).status,400);
  assert.equal((await daily.call("POST",path,{...body,firstToday:true})).status,200);
  assert.deepEqual(saved.at(-1),["home",true,1800000000000,true]);
});

test("withdrawal removes only the requesting browser pseudonym without account credentials",async()=>{
  const {call,store} = setup();
  const visitor = crypto.randomUUID();
  let active, erased;
  store.recordActivity = async (_id,_kind,subject)=>{ active=subject; return {recorded:true}; };
  store.eraseAudience = async subject=>{ erased=subject; };
  const draft = {event:crypto.randomUUID(),visitor,visit:crypto.randomUUID(),kind:"page",page:"/",
    consent:true,consentAt:1800000000000,consentVersion:"2026-12-20"};
  await call("POST","/activity",draft);
  assert(active && active!==visitor);
  const path = "/privacy/withdraw";
  assert.equal((await call("POST",path,{visitor:""})).status,400);
  assert.equal((await call("POST",path,{visitor},null,{headers:{origin:"https://other.example"}})).status,403);
  assert.equal(erased,undefined);
  assert.equal((await call("POST",path,{visitor})).status,200);
  assert.equal(erased,active);
});

test("basic counters require current consent when collection before consent is disabled",async()=>{
  const {call,store} = setup();
  const saved = [];
  store.incrementBasic = (...args)=>{ saved.push(args); return {recorded:true}; };
  const path = "/activity/basic";
  const body = {section:"home",opening:true,firstToday:true,consent:true,consentVersion:"2026-12-20"};
  for (const change of [{consent:false},{consentVersion:"old"},{consent:undefined}])
    assert.equal((await call("POST",path,{...body,...change})).status,403);
  assert.equal((await call("POST",path,{...body,visitor:"x"})).status,400);
  for (const headers of [{dnt:"1"},{"sec-gpc":"1"}])
    assert.equal((await call("POST",path,body,null,{headers:{origin:ORIGIN,...headers}})).data.recorded,false);
  assert.equal((await call("POST",path,body)).data.recorded,true);
  assert.deepEqual(saved,[["home",true,1800000000000,true]]);
});
