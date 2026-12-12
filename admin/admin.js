"use strict";

const statusLine = document.getElementById("status");
const workspace = document.getElementById("workspace");
const nav = document.querySelector("nav");
let generation = 0;

async function refresh() {
  const request = ++generation;
  workspace.replaceChildren();
  nav.hidden = true;
  statusLine.textContent = "Для входа выберите аккаунт Chineasy.";
  if (!Account.user()) return;
  try {
    const {role} = await Account.api("GET", "/admin/v1/session");
    if (request !== generation) return;
    nav.hidden = false;
    nav.replaceChildren();
    if (["owner", "editor"].includes(role)) nav.append(button("Библиотека", () => library()));
    if (["owner", "administrator"].includes(role)) nav.append(button("Пользователи", () => accounts(role)));
    if (["owner", "administrator"].includes(role)) nav.append(button("Управление доступом", accessPanel));
    if (["owner", "editor"].includes(role)) await library();
    else if (role === "administrator") await accounts(role);
    else statusLine.textContent = "Сессия подтверждена.";
  } catch (error) {
    if (request === generation) statusLine.textContent = error.status === 403
      ? "У аккаунта нет административных прав." : "Не удалось проверить сессию. Обновите страницу для повторной попытки.";
  }
}

function element(tag, text) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
}
function button(label, action) {
  const node = element("button", label);
  node.type = "button";
  node.onclick = action;
  return node;
}
function field(parent, label, input) {
  const wrapper = element("label", label + " ");
  wrapper.append(input);
  parent.append(wrapper);
  return input;
}
function failure(err) {
  if (err.status === 409) return "Версия изменилась. Скопируйте свои правки и откройте актуальную версию.";
  if (err.status === 403) return "Недостаточно прав.";
  if (err.status === 400) return "Проверьте длину полей и обязательные значения.";
  return "Запрос не выполнен. Проверьте соединение и повторите.";
}
const materialsUrl = "/admin/v1/library/materials";
async function library(search = "", filter = "", offset = 0) {
  const current = ++generation;
  workspace.replaceChildren();
  statusLine.textContent = "Загрузка каталога…";
  const form = element("form");
  const query = field(form, "Поиск по библиотеке", element("input"));
  query.value = search;
  const state = field(form, "Статус", element("select"));
  for (const [value, label] of [["", "Все"], ["published", "Опубликованные"], ["draft", "Черновики"], ["archived", "Архив"]]) {
    const option = element("option", label);
    option.value = value;
    state.append(option);
  }
  state.value = filter;
  form.append(element("button", "Найти"));
  form.onsubmit = event => { event.preventDefault(); library(query.value, state.value); };
  workspace.append(form);
  try {
    const params = new URLSearchParams({ q: search, status: filter, offset });
    const data = await Account.api("GET", materialsUrl + "?" + params);
    if (generation !== current) return;
    statusLine.textContent = "Материалов по запросу — " + data.total;
    const table = element("table");
    const header = table.createTHead().insertRow();
    for (const title of ["Материал", "Категория"]) header.append(element("th", title));
    const body = table.createTBody();
    for (const item of data.items) {
      const row = body.insertRow();
      row.insertCell().append(button(item.title, () => editMaterial(item.id)));
      row.insertCell().textContent = item.category;
    }
    workspace.append(table);
    if (offset) workspace.append(button("Назад", () => library(search, filter, Math.max(0, offset - 40))));
    if (data.next !== null) workspace.append(button("Далее", () => library(search, filter, data.next)));
  } catch (error) { if (generation === current) statusLine.textContent = failure(error); }
}

async function editMaterial(id) {
  const current = ++generation;
  workspace.replaceChildren();
  statusLine.textContent = "Открываем материал…";
  try {
    const url = materialsUrl + "/" + encodeURIComponent(id);
    const item = await Account.api("GET", url);
    if (current !== generation) return;
    let revision = item.draft?.revision ?? 0;
    const values = { ...item.fields, ...item.draft?.patch };
    const form = element("form");
    const inputs = {};
    for (const [key, name] of Object.entries({ title: "Название", description: "Описание", author: "Автор", category: "Категория", subcategory: "Подкатегория" })) {
      const input = field(form, name, element(key === "description" ? "textarea" : "input"));
      input.value = values[key] || "";
      input.required = key === "title" || key === "category";
      inputs[key] = input;
    }
    const preview = element("article");
    function renderPreview() {
      preview.replaceChildren(element("h2", inputs.title.value), element("p", inputs.author.value),
        element("p", inputs.description.value), element("small", inputs.category.value + " / " + inputs.subcategory.value));
    }
    renderPreview();
    form.oninput = renderPreview;
    const save = element("button", "Сохранить черновик");
    form.append(save);
    workspace.append(form, element("h3", "Предпросмотр карточки"), preview);
    statusLine.textContent = revision ? "Черновик · версия " + revision : "Редактирование материала";
    form.onsubmit = async event => {
      event.preventDefault();
      save.disabled = true;
      try {
        const fields = Object.fromEntries(Object.entries(inputs).map(([k, input]) => [k, input.value]));
        const saved = await Account.api("PUT", url, { base: item.base, revision, fields });
        if (generation !== current) return;
        revision = saved.revision;
        statusLine.textContent = "Черновик сохранён · версия " + revision;
      } catch (err) { if (current === generation) statusLine.textContent = failure(err); }
      finally { save.disabled = false; }
    };
  } catch (err) { if (current === generation) statusLine.textContent = failure(err); }
}
Account.onChange(refresh);
refresh();

async function accounts(operator, q = "", after = "") {
  const view = ++generation;
  workspace.replaceChildren();
  statusLine.textContent = "Загрузка аккаунтов…";
  const form = element("form");
  const search = field(form, "Имя или ID пользователя", element("input"));
  search.value = q;
  form.append(element("button", "Найти"));
  form.onsubmit = e => { e.preventDefault(); accounts(operator, search.value); };
  workspace.append(form);
  try {
    const data = await Account.api("GET", "/admin/v1/users?" + new URLSearchParams({ q, after }));
    if (view !== generation) return;
    statusLine.textContent = "Аккаунты · " + data.items.length + " на странице";
    for (const user of data.items) {
      const row = element("article");
      row.append(element("h2", user.name || user.id), element("small", user.id),
        element("p", "Регистрация · " + user.created));
      const role = field(row, "Роль", element("select"));
      const roles = { owner: "Владелец", member: "Участник", observer: "Наблюдатель", editor: "Редактор",
        moderator: "Модератор", publisher: "Издатель", administrator: "Администратор" };
      for (const [value, label] of Object.entries(roles)) {
        if (value === "owner" && user.role !== value) continue;
        const option = element("option", label);
        option.value = value;
        role.append(option);
      }
      role.value = user.role;
      const active = field(row, "Активный аккаунт", element("input"));
      active.type = "checkbox";
      active.checked = user.status === "active";
      role.disabled = active.disabled = operator !== "owner" || user.role === "owner";
      if (!role.disabled) row.append(button("Применить", async () => {
        if (!confirm("Изменить права аккаунта " + (user.name || user.id) + "?")) return;
        try {
          const saved = await Account.api("PUT", "/admin/v1/users/" + user.id, { role: role.value,
            status: active.checked ? "active" : "blocked", revision: user.revision, confirm: user.id });
          user.revision = saved.revision;
          if (view === generation) statusLine.textContent = "Права сохранены.";
        } catch (err) { if (view === generation) statusLine.textContent = failure(err); }
      }));
      workspace.append(row);
    }
    if (data.next) workspace.append(button("Далее", () => accounts(operator, q, data.next)));
  } catch (err) { if (generation === view) statusLine.textContent = failure(err); }
}

async function accessPanel() {
  const view = ++generation;
  workspace.replaceChildren();
  statusLine.textContent = "Права на закрытые документы";
  try {
    const { files } = await Account.api("GET", "/admin/v1/access");
    if (generation !== view) return;
    const form = element("form");
    const file = field(form, "Вложение", element("select"));
    for (const ref of files) file.append(element("option", ref));
    const user = field(form, "Внутренний ID аккаунта", element("input"));
    user.required = true;
    form.append(element("button", "Проверить право"));
    const result = element("div");
    workspace.append(form, result);
    let version = 0;
    form.oninput = () => { version++; result.replaceChildren(); };
    form.onsubmit = async e => {
      e.preventDefault();
      const seq = ++version;
      result.replaceChildren();
      const url = "/admin/v1/access/" + file.value;
      const uid = user.value.trim();
      try {
        const grant = await Account.api("GET", url + "?user=" + encodeURIComponent(uid));
        if (generation !== view || version !== seq) return;
        result.append(element("p", grant.allowed ? "Скачивание разрешено." : "Скачивание закрыто."));
        const label = grant.allowed ? "Отозвать разрешение" : "Выдать разрешение";
        result.append(button(label, async () => {
          if (!confirm(label + " для выбранного аккаунта?")) return;
          try {
            await Account.api("PUT", url, { user: uid, revision: grant.revision, allowed: !grant.allowed });
            if (generation === view && version === seq) form.requestSubmit();
          } catch (error) { if (view === generation) statusLine.textContent = failure(error); }
        }));
      } catch (error) { if (view === generation) statusLine.textContent = error.status === 404 ? "Аккаунт не найден." : failure(error); }
    };
  } catch (error) { if (view === generation) statusLine.textContent = failure(error); }
}
