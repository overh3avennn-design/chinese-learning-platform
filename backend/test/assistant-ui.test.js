"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const vm = require("node:vm");
const { webcrypto } = require("node:crypto");
const { emptyHistory, apply } = require("../src/chat");

const clientSource = readFileSync(resolve(__dirname, "../../js/assistant.js"), "utf8");
const settle = () => new Promise(resolve => setImmediate(resolve));

class Node {
  constructor() {
    this.children = [];
    this.controls = new Map();
    this.handlers = {};
    this.attributes = new Map();
    this.value = "";
    this.style = {};
    this.scrollHeight = 20;
  }
  set textContent(value) { this.children = []; this.text = value; }
  get textContent() { return this.text; }
  addEventListener(name, fn) { this.handlers[name] = fn; }
  fire(name, e = {}) { return this.handlers[name](e); }
  appendChild(node) { node.parentNode = this; this.children.push(node); }
  removeChild(node) { this.children = this.children.filter(c => c !== node); node.parentNode = null; }
  add(node) { this.appendChild(node); }
  querySelector(s) {
    if (!this.controls.has(s)) this.controls.set(s, new Node());
    return this.controls.get(s);
  }
  querySelectorAll() { return []; }
  setAttribute(name, value) { this.attributes.set(name, value); }
  getAttribute(name) { return this.attributes.get(name); }
  closest(selector) { return this.attributes.has(selector.slice(1, -1)) ? this : null; }
  focus() {}
}

function storage() {
  const data = new Map();
  return { setItem: (k, v) => data.set(k, v), getItem: k => data.get(k) || null,
    removeItem: k => data.delete(k), key: i => Array.from(data.keys())[i], get length() { return data.size; } };
}

function client(initialUser, histories, disk = storage()) {
  const root = new Node();
  const hooks = [];
  let user = initialUser;
  let failWriteOnce = false;
  const account = {
    user: () => user && { id: user },
    onChange: fn => hooks.push(fn),
    api: async (method, path, op) => {
      assert.equal(path, "/chat");
      const h = histories.get(user) || emptyHistory();
      if (method === "GET") return JSON.parse(JSON.stringify(h));
      const next = apply(h, op);
      histories.set(user, next);
      if (failWriteOnce) {
        failWriteOnce = false;
        throw new Error("connection lost after commit");
      }
      return { epoch: next.epoch };
    }
  };
  const window = new Node();
  Object.assign(window, { ChineasyPermissions: { request: () => true }, Account: account, sessionStorage: storage(), crypto: webcrypto, confirm: () => true,
    scrollTo() {}, AI: { text: s => s, markdown: s => s, ask: async () => ({ text: "Ответ" }) } });
  vm.runInNewContext(clientSource, { window, localStorage: disk, document: { addEventListener() {}, querySelector: () => root,
    createElement: () => new Node(), documentElement: {} }, Option: class {} });
  const control = name => root.querySelector("[data-" + name + "]");
  return {
    control, root, disk, window, ask(text) {
      control("input").value = text;
      control("form").fire("submit", { preventDefault() {} });
    },
    login(value) { user = value; hooks.forEach(fn => fn()); },
    loseAck() { failWriteOnce = true; }
  };
}

test("помощник: сервер подтвердил запись, ответ потерян, повтор после перезагрузки без дублей", async () => {
  const histories = new Map();
  const a = client("alice", histories);
  await settle();
  a.loseAck();
  a.ask("你好?");
  await settle();
  // Первая попытка успевает закоммитить вопрос, ответ также сохраняется в очереди.
  const b = client("alice", histories, a.disk);
  await settle();
  assert.deepEqual(histories.get("alice").messages.map(m => m.content), ["你好?", "Ответ"]);
  assert.equal(a.disk.length, 0);
  const otherDevice = client("alice", histories);
  await settle();
  assert.equal(otherDevice.control("log").children.length, 0);
  assert.equal(otherDevice.control("history-list").children.length, 1);
  assert.equal(b.control("intro").hidden, false);
});

test("помощник: смена пользователя, гостевой диалог, удаление только своей истории", async () => {
  const histories = new Map();
  const tab = client(null, histories);
  tab.ask("Вопрос гостя");
  await settle();
  tab.login("alice");
  await settle();
  assert.equal(tab.control("log").children.length, 0);
  tab.ask("Мой вопрос");
  await settle();
  tab.login("bob");
  await settle();
  assert.equal(tab.control("log").children.length, 0);
  tab.ask("Другой вопрос");
  await settle();
  await tab.control("history-clear").fire("click");
  assert.equal(histories.get("bob").messages.length, 0);
  assert.equal(histories.get("alice").messages.length, 2);
  tab.login(null);
  assert.equal(tab.control("history").hidden, true);
  assert.equal(tab.control("log").children.length, 2);
});

test("помощник: история загружается отдельно, выбранный чат сохраняется при синхронизации", async () => {
  const histories = new Map();
  const first = client("alice", histories);
  await settle();
  first.ask("Первый сохранённый вопрос");
  await settle();
  const tab = client("alice", histories, first.disk);
  await settle();
  const historyList = tab.control("history-list");
  assert.equal(tab.control("intro").hidden, false);
  assert.equal(tab.control("log").children.length, 0);
  assert.equal(historyList.children.length, 1);
  assert.equal(historyList.children[0].getAttribute("aria-current"), "false");

  const oldThread = historyList.children[0].getAttribute("data-thread");
  historyList.fire("click", { target: historyList.children[0] });
  assert.equal(tab.control("log").children[0].children[0].innerHTML, "Первый сохранённый вопрос");

  const remote = client("alice", histories);
  await settle();
  remote.ask("Другой диалог с другого устройства");
  await settle();
  tab.window.fire("online");
  await settle();
  assert.equal(tab.control("log").children[0].children[0].innerHTML, "Первый сохранённый вопрос");
  assert.equal(historyList.children.length, 2);
  assert.equal(historyList.children.find(item => item.getAttribute("aria-current") === "true").getAttribute("data-thread"), oldThread);

  tab.window.fire("pageshow", { persisted: true });
  await settle();
  assert.equal(tab.control("intro").hidden, false);
  assert.equal(tab.control("log").children.length, 0);
  assert.equal(historyList.children.length, 2);
  assert.equal(histories.get("alice").messages.length, 4);
  tab.ask("Вопрос в новом диалоге");
  await settle();
  assert.equal(historyList.children.length, 3);
  assert.notEqual(histories.get("alice").messages.find(m => m.content === "Вопрос в новом диалоге").chat, oldThread);
});

test("помощник: при переключении на аккаунт с историей открывается пустой чат", async () => {
  const histories = new Map();
  const tab = client("alice", histories);
  await settle();
  tab.ask("Вопрос Алисы");
  await settle();
  tab.login("bob");
  await settle();
  tab.ask("Вопрос Боба");
  await settle();
  tab.login("alice");
  await settle();
  assert.equal(tab.control("intro").hidden, false);
  assert.equal(tab.control("log").children.length, 0);
  const list = tab.control("history-list");
  assert.deepEqual(list.children.map(row => row.textContent), ["Вопрос Алисы"]);
  assert.equal(histories.get("alice").messages.length, 2);
  assert.equal(histories.get("bob").messages.length, 2);
});

test("помощник не записывает вопрос при отказе от передачи", async () => {
  const histories = new Map();
  const tab = client("alice", histories);
  await settle();
  tab.window.ChineasyPermissions.request = () => false;
  tab.ask("Только черновик");
  await settle();
  assert.equal(tab.control("input").value, "Только черновик");
  assert.equal(histories.size, 0);
});

test("обрыв сохраняет ровно один частичный ответ в аккаунте и на втором устройстве", async () => {
  const histories = new Map();
  const tab = client("alice", histories);
  await settle();
  let calls = 0;
  tab.window.requestAnimationFrame = () => 1;
  tab.window.AI.ask = async (_, data, opts) => {
    calls++;
    opts.onDelta("好 hǎo");
    throw Error("offline");
  };
  tab.ask("Вопрос");
  tab.ask("Дубль");
  await settle();
  assert.equal(calls,1);
  const rows = histories.get("alice").messages;
  assert.equal(rows.length,2);
  assert.equal(rows[1].content,"好 hǎo");
  assert.equal(rows[1].truncated,true);
  const other = client("alice",histories);
  await settle();
  assert.equal(other.control("log").children.length,0);
  assert.equal(other.control("history-list").children.length,1);
});
