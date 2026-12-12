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
    await Account.api("GET", "/admin/v1/session");
    if (request !== generation) return;
    nav.hidden = false;
    nav.replaceChildren(button("Библиотека", () => library()));
    await library();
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
