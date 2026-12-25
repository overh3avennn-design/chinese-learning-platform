"use strict";

const statusLine = document.getElementById("status");
const sectionTitle = document.querySelector("h1");
const workspace = document.getElementById("workspace");
const nav = document.querySelector("nav");
let generation = 0;
const menu = document.getElementById("menu-toggle");
function closeMenu() {
  menu.setAttribute("aria-expanded","false");
  nav.classList.remove("open");
}
menu.onclick = () => {
  const open = nav.classList.toggle("open");
  menu.setAttribute("aria-expanded",String(open));
};
nav.onclick = closeMenu;
document.addEventListener("keydown",event => {
  if (event.key === "Escape" && nav.classList.contains("open")) { closeMenu(); menu.focus(); }
});

const roleNames = {owner:"Владелец", administrator:"Администратор", editor:"Редактор",
  publisher:"Издатель", moderator:"Модератор", observer:"Наблюдатель", member:"Пользователь"};
let adminRole = "";
async function refresh() {
  const request = ++generation;
  adminRole = "";
  Account.setRoleLabel("");
  workspace.replaceChildren();
  nav.hidden = menu.hidden = true;
  closeMenu();
  sectionTitle.textContent = "Управление платформой";
  statusLine.textContent = "Для входа выберите аккаунт Chineasy.";
  if (!Account.user()) return;
  try {
    const {role} = await adminApi("GET", "/admin/v1/session");
    if (request !== generation) return;
    adminRole = role;
    Account.setRoleLabel(roleNames[role] || role);
    nav.hidden = menu.hidden = false;
    const canEdit = ["owner","editor"].includes(role);
    const canAdminister = ["owner","administrator"].includes(role);
    const canPublish = ["owner","publisher"].includes(role);
    const openOverview = () => overview(role);
    const sections = [
      ["Обзор",openOverview,true],
      ["Библиотека",library,canEdit],
      ["Пользователи",() => accounts(role),canAdminister],
      ["Права доступа",accessPanel,canAdminister],
      ["Аналитика",analytics,["owner","observer","administrator"].includes(role)],
      ["AI-помощник",aiSettings,canAdminister],
      ["Карточки и колоды",deckPanel,["owner","moderator"].includes(role)],
      ["Хранилище",storage,canEdit],
      ["Публикации",releasesPanel,canPublish],
      ["Состояние системы",systemHealth,true],
      ["Настройки",platformSettings,canAdminister]
    ];
    nav.replaceChildren(...sections.filter(([, , visible]) => visible).map(([label,open]) => button(label,() => {
      nav.querySelector("[aria-current]")?.removeAttribute("aria-current");
      const active = [...nav.children].find(node => node.textContent === label);
      active.setAttribute("aria-current","page");
      sectionTitle.textContent = label;
      if (matchMedia("(max-width: 760px)").matches) sectionTitle.focus();
      open();
    })));
    nav.firstElementChild.click();
  } catch (error) {
    if (request === generation) statusLine.textContent = error.status === 403
      ? "У аккаунта нет административных прав." : "Не удалось проверить сессию. Обновите страницу для повторной попытки.";
  }
}

async function adminApi(method,path,body) {
  const protectedWrite = method === "PUT" && (path.startsWith("/admin/v1/access/") || path.startsWith("/admin/v1/users/") ||
    path.startsWith("/admin/v1/ai") || path === "/admin/v1/upload-limits" || path === "/admin/v1/settings" || path === "/admin/v1/decks") ||
    method === "POST" && ["/admin/v1/releases","/admin/v1/uploads/intake","/admin/v1/uploads/attach","/admin/v1/uploads/detach","/admin/v1/uploads/cover"].includes(path);
  if (!protectedWrite) return Account.api(method,path,body);
  const { token } = await Account.api("POST","/admin/v1/confirm",{method,target:path,payload:body});
  return Account.api(method,path,{...body,confirmation:token});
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
  input.setAttribute("aria-label",label);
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
async function library(search = "", filter = "", offset = 0, category = "") {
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
  const categorySelect = field(form,"Категория",choice([["","Все"]],""));
  form.append(element("button", "Найти"));
  form.onsubmit = event => { event.preventDefault(); library(query.value,state.value,0,categorySelect.value); };
  const actions = element("div");
  actions.className = "quick-actions";
  actions.append(button("Загрузить материалы",intakePanel),button("Новый материал",() => createContent("material")),
    button("Страницы, серии и официальные колоды",structurePanel));
  workspace.append(actions,form);
  try {
    const params = new URLSearchParams({ q: search, status: filter, offset, category });
    const data = await adminApi("GET", materialsUrl + "?" + params);
    if (generation !== current) return;
    registerCscaLabels(data.csca);
    for (const name of data.categories) {
      const option = element("option",name === "csca" ? "CSCA" : name); option.value = name; categorySelect.append(option);
    }
    categorySelect.value = category;
    statusLine.textContent = "Материалов по запросу — " + data.total;
    const table = element("table");
    const header = table.createTHead().insertRow();
    for (const title of ["Материал", "Категория", "Статус"]) header.append(element("th", title));
    const body = table.createTBody();
    for (const item of data.items) {
      const row = body.insertRow();
      row.insertCell().append(button(item.title, () => editMaterial(item.id)));
      row.insertCell().textContent = labelFor(item.category);
      const cell = row.insertCell();
      cell.append(element("span",({published:"Опубликован",draft:"Черновик",archived:"Архив"})[item.status]));
      if (item.managed && item.section) {
        if (item.status === "published") cell.append(materialLink(item));
        else if (item.unpublished && adminRole === "owner") {
          cell.append(element("p",sectionName(item.section) + (item.access === "public" ? " · открытый файл" : " · закрытый файл")));
          const start = button("Опубликовать",async () => {
            if (item.access === "public" && !confirm("Открыть файл всем посетителям?")) return;
            start.disabled = true;
            const done = await publishMaterials([item],progress);
            if (done) cell.firstChild.textContent = "Опубликован";
            start.disabled = done;
          });
          const progress = element("div");
          cell.append(start,progress);
        }
      }
    }
    workspace.append(table);
    if (offset) workspace.append(button("Назад", () => library(search, filter, Math.max(0, offset - 40), category)));
    if (data.next !== null) workspace.append(button("Далее", () => library(search, filter, data.next, category)));
  } catch (error) { if (generation === current) statusLine.textContent = failure(error); }
}

Account.onChange(refresh);
refresh();

async function accounts(operator, q = "", after = "", roleFilter = "", statusFilter = "") {
  const view = ++generation;
  workspace.replaceChildren();
  statusLine.textContent = "Загрузка аккаунтов…";
  const form = element("form");
  const search = field(form, "Имя или ID пользователя", element("input"));
  search.value = q;
  form.append(element("button", "Найти"));
  const roleFilterInput = field(form,"Отбор по роли",choice([["","Все"],["owner","Владелец"],["member","Участник"],["editor","Редактор"],
    ["observer","Наблюдатель"],["moderator","Модератор"],["publisher","Издатель"],["administrator","Администратор"]],roleFilter));
  const statusFilterInput = field(form,"Отбор по статусу",choice([["","Все"],["active","Активные"],["blocked","Заблокированные"]],statusFilter));
  form.onsubmit = e => { e.preventDefault(); accounts(operator, search.value,"",roleFilterInput.value,statusFilterInput.value); };
  workspace.append(form);
  try {
    const data = await adminApi("GET", "/admin/v1/users?" + new URLSearchParams({ q, after,role:roleFilter,status:statusFilter }));
    if (view !== generation) return;
    statusLine.textContent = "Аккаунты · " + data.items.length + " на странице";
    for (const user of data.items) {
      const row = element("article");
      row.append(element("h2", user.name || user.id), element("small", user.id),
        element("p", "Регистрация · " + user.created), element("p","Последняя активность · " + (user.seen || "нет наблюдений")));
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
          const saved = await adminApi("PUT", "/admin/v1/users/" + user.id, { role: role.value,
            status: active.checked ? "active" : "blocked", revision: user.revision, confirm: user.id });
          user.revision = saved.revision;
          if (view === generation) statusLine.textContent = "Права сохранены.";
        } catch (err) { if (view === generation) statusLine.textContent = failure(err); }
      }));
      workspace.append(row);
    }
    if (data.next) workspace.append(button("Далее", () => accounts(operator, q, data.next,roleFilter,statusFilter)));
  } catch (err) { if (generation === view) statusLine.textContent = failure(err); }
}

async function accessPanel() {
  const view = ++generation;
  workspace.replaceChildren();
  statusLine.textContent = "Права на закрытые документы";
  try {
    const { files, metadata } = await adminApi("GET", "/admin/v1/access");
    if (generation !== view) return;
    const form = element("form");
    const file = field(form, "Вложение", element("select"));
    for (const ref of files) file.append(element("option", ref));
    const user = field(form, "Внутренний ID аккаунта", element("input"));
    user.required = true;
    form.append(element("button", "Проверить право"));
    const result = element("div");
    workspace.append(form, result,accessPolicyControls(file,metadata));
    let version = 0;
    form.oninput = () => { version++; result.replaceChildren(); };
    form.onsubmit = async e => {
      e.preventDefault();
      const seq = ++version;
      result.replaceChildren();
      const url = "/admin/v1/access/" + file.value;
      const uid = user.value.trim();
      try {
        const grant = await adminApi("GET", url + "?user=" + encodeURIComponent(uid));
        if (generation !== view || version !== seq) return;
        result.append(element("p", grant.allowed ? "Скачивание разрешено." : "Скачивание закрыто."));
        const label = grant.allowed ? "Отозвать разрешение" : "Выдать разрешение";
        result.append(button(label, async () => {
          if (!confirm(label + " для выбранного аккаунта?")) return;
          try {
            await adminApi("PUT", url, { user: uid, revision: grant.revision, allowed: !grant.allowed });
            if (generation === view && version === seq) form.requestSubmit();
          } catch (error) { if (view === generation) statusLine.textContent = failure(error); }
        }));
      } catch (error) { if (view === generation) statusLine.textContent = error.status === 404 ? "Аккаунт не найден." : failure(error); }
    };
  } catch (error) { if (view === generation) statusLine.textContent = failure(error); }
}

async function panel(title, endpoint, render) {
  const view = ++generation;
  workspace.replaceChildren();
  statusLine.textContent = "Загрузка…";
  try {
    const data = await adminApi("GET", "/admin/v1/" + endpoint);
    if (generation !== view) return;
    statusLine.textContent = title;
    render(data);
  } catch (error) { if (view === generation) statusLine.textContent = failure(error); }
}

const releaseNames = {queued:"Ожидает сборки",build:"Сборка",review:"Готов к проверке",failed:"Сбой",deploying:"Выкладка",published:"Опубликован"};

function detailsBlock(title,...children) {
  const box = element("details");
  box.append(element("summary",title),...children);
  return box;
}

function overview(role) {
  return panel("Обзор платформы", "overview", data => {
    const metrics = element("div");
    metrics.className = "metric-grid";
    for (const [label,value] of [["Материалы на сайте",data.published],["Черновики",data.drafts],
      ["Новые аккаунты за неделю",data.registrations],["Правки к выпуску",data.saved]]) {
      const cell = element("div");
      cell.className = "metric";
      cell.append(element("span",label),element("strong",count(value)));
      metrics.append(cell);
    }
    workspace.append(metrics);
    if (data.release) workspace.append(element("p","Последний выпуск · " + (releaseNames[data.release.state] || "Обновление")));
    const actions = element("div");
    actions.className = "quick-actions";
    if (["owner","editor"].includes(role)) actions.append(button("Загрузить материалы",intakePanel),button("Новый материал",() => createContent("material")),button("Проверить файлы",storage));
    if (["owner","publisher"].includes(role)) actions.append(button("Открыть выпуски",() => releasesPanel()));
    if (actions.children.length) workspace.append(actions);
    if (data.actions.length) workspace.append(detailsBlock("Последние действия",
      ...data.actions.map(row => element("p",row.recorded + " · " + row.action + " · " + row.target))));

  });
}
function storage() {
  return panel("Файлы каталога", "storage", data => {
    workspace.append(button("Загрузить материалы",intakePanel));
    const details = element("details");
    details.append(element("summary","Служебные операции с вложениями и хранилищем"));
    uploadForm(details);
    scanControls(details);
    bucketInventoryControls(details);
    workspace.append(details);
    workspace.append(element("p", data.indexed + " вложений · " + data.bytes.toLocaleString("ru") + " учтённых байт"));
    const search = field(workspace, "Название или контрольная сумма", element("input"));
    const duplicates = field(workspace, "Только дубликаты", element("input"));
    duplicates.type = "checkbox";
    const list = element("div");
    workspace.append(list);
    function draw() {
      list.replaceChildren();
      for (const row of data.items.filter(r => (!duplicates.checked || r.duplicate) &&
        (r.title + " " + r.sum).toLowerCase().includes(search.value.toLowerCase()))) {
        const card = element("details");
        card.append(element("summary", row.title + " · " + row.file), element("p", row.sum || "Сумма неизвестна"));
        const output = element("p");
        card.append(button("Проверить ссылку", async () => {
          try {
            const result = await adminApi("POST", "/admin/v1/storage/check", { material: row.material, index: row.index });
            output.textContent = result.ok ? "Проверка пройдена" : "Требуется проверка · " + (result.http || "сеть");
          } catch (err) { output.textContent = failure(err); }
        }), output);
        list.append(card);
      }
    }
    search.oninput = duplicates.onchange = draw;
    draw();
  });
}
function systemHealth() {
  return panel("Состояние системы", "health", data => {
    workspace.append(element("p", "Проверено · " + data.checked));
    for (const r of data.results) workspace.append(element("p", r.name + " · " +
      (r.ok === null ? "нет наблюдений" : r.ok ? "доступен" : "проверка не прошла") + (r.ms != null ? " · " + r.ms + " мс" : "") + (r.observed ? " · " + r.observed : "")));
    workspace.append(button("Повторить проверку", systemHealth));
  });
}

function scheduleField(form, caption, original) {
  const box = element("fieldset");
  box.className = "schedule-field";
  box.append(element("legend", caption));
  const date = field(box, "Дата", element("input"));
  const time = field(box, "Время", element("input"));
  date.type = "date";
  time.type = "time";
  const pad = n => String(n).padStart(2, "0");
  if (original) {
    const local = new Date(original);
    date.value = [local.getFullYear(), pad(local.getMonth() + 1), pad(local.getDate())].join("-");
    time.value = pad(local.getHours()) + ":" + pad(local.getMinutes());
  }
  const initial = [date.value, time.value].join("T");
  date.oninput = () => {
    if (date.value && !time.value) time.value = "00:00";
    if (!date.value) time.value = "";
  };
  form.append(box);
  return () => {
    if (!date.value && !time.value) return "";
    const local = date.value + "T" + time.value;
    if (local === initial) return new Date(original).toISOString();
    const value = new Date(local);
    if (!date.value || !time.value || !Number.isFinite(value.getTime()) ||
      value.getHours() !== Number(time.value.slice(0, 2)) || value.getMinutes() !== Number(time.value.slice(3, 5))) {
      throw new Error("Выберите дату и время, которые существуют в вашем часовом поясе.");
    }
    return value.toISOString();
  };
}

function uploadSettings(limits) {
  const form = element("form");
  const inputs = {};
  form.append(element("h2","Загрузка материалов"),element("p","Для владельца разрешены метаданные C2PA в PDF. Проверка содержимого обязательна."));
  for (const [key,label] of [["documentMiB","Документ или изображение, МиБ"],["videoMiB","Видео, МиБ"],["files","Файлов за выпуск"]]) {
    const input = field(form,label + " (1–" + limits.maximum[key] + ")",element("input"));
    Object.assign(input,{type:"number",required:true,min:1,max:limits.maximum[key],step:1,value:limits.value[key]});
    inputs[key] = input;
  }
  const save = element("button","Сохранить лимиты загрузки");
  const message = element("p");
  message.setAttribute("role","status");
  form.append(save,message);
  form.onsubmit = async event => {
    event.preventDefault();
    save.disabled = true;
    const value = Object.fromEntries(Object.entries(inputs).map(([k,input]) => [k,input.valueAsNumber]));
    try {
      const result = await adminApi("PUT","/admin/v1/upload-limits",{value,revision:limits.revision});
      limits.revision = result.revision;
      message.textContent = "Лимиты сохранены.";
    } catch (error) { message.textContent = failure(error); }
    finally { save.disabled = false; }
  };
  workspace.append(form);
}

function platformSettings() {
  return panel("Настройки платформы", "settings", data => {
    if (data.uploadLimits && adminRole === "owner") uploadSettings(data.uploadLimits);
    const form = element("form");
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const announcement = field(form, "Текст объявления", element("textarea"));
    announcement.value = data.value.announcement;
    announcement.maxLength = 2000;
    form.append(element("p", "Объявление появится под шапкой сайта. Пустая дата начала означает показ сразу, пустая дата окончания — показ без срока."));
    form.append(element("p", "Время на этом устройстве · " + zone));
    const schedule = element("div");
    schedule.className = "settings-schedule";
    const from = scheduleField(schedule, "Начало показа", data.value.from);
    const until = scheduleField(schedule, "Окончание показа", data.value.until);
    form.append(schedule);
    const preview = element("section");
    preview.className = "settings-preview";
    preview.append(element("h2", "Предпросмотр объявления"));
    const previewText = element("p");
    const previewSchedule = element("p");
    preview.append(previewText, previewSchedule);
    form.append(preview);
    function refreshPreview() {
      previewText.textContent = announcement.value.trim() || "Объявление скрыто.";
      try {
        const dateFormat = new Intl.DateTimeFormat("ru", {dateStyle:"medium", timeStyle:"short"});
        const start = from(), end = until();
        if (start && end && Date.parse(start) >= Date.parse(end)) throw new Error("Окончание должно быть позже начала.");
        previewSchedule.textContent = announcement.value.trim()
          ? [start ? "С " + dateFormat.format(new Date(start)) : "Сразу после сохранения",
            end ? "до " + dateFormat.format(new Date(end)) : "без даты окончания"].join(" · ")
          : "";
        return {from:start, until:end};
      } catch (error) { previewSchedule.textContent = error.message; }
    }
    form.oninput = refreshPreview;
    refreshPreview();

    const switches = {};
    for (const [key, label, description] of [
      ["maintenance", "Режим обслуживания", "Приостанавливает запись изменений колод в аккаунт, сохранение истории чата, отправку жалоб и запросы к AI. Чтение и локальные колоды доступны."],
      ["submissions", "Запись изменений колод в облако", "Разрешает отправлять изменения колод и прогресса в аккаунт. При выключении загрузка колод из облака и работа на устройстве остаются доступны."],
      ["ai", "AI-помощник", "Разрешает запросы к нейросети. При выключении распознавание фото может продолжаться на устройстве."]
    ]) {
      const row = element("div");
      row.className = "settings-toggle";
      const input = field(row, label, element("input"));
      input.type = "checkbox";
      input.setAttribute("role", "switch");
      input.checked = data.value[key];
      const help = element("p", description);
      help.id = "setting-description-" + key;
      input.setAttribute("aria-describedby",help.id);
      row.append(help);
      form.append(row);
      switches[key] = input;
    }

    const save = element("button", "Сохранить настройки");
    form.append(save);
    workspace.append(form);
    const view = generation;
    let saving = false;
    async function apply(value) {
      if (saving || !confirm("Применить настройки ко всей платформе?")) return;
      saving = save.disabled = true;
      try {
        await adminApi("PUT", "/admin/v1/settings", { value, revision: data.revision, confirmed: true });
        if (generation === view) platformSettings();
      } catch (e) { if (view === generation) statusLine.textContent = failure(e); }
      finally { saving = save.disabled = false; }
    }
    form.onsubmit = e => {
      e.preventDefault();
      const dates = refreshPreview();
      if (!dates) return previewSchedule.scrollIntoView({block:"nearest"});
      apply({announcement:announcement.value, ...dates,
        ...Object.fromEntries(Object.entries(switches).map(([k,input]) => [k,input.checked]))});
    };
    if (data.history?.length) {
      const history = detailsBlock("История настроек");
      for (const prior of data.history) history.append(button("Вернуть версию " + prior.revision, () => apply(prior.value)));
      workspace.append(history);
    }
  });
}

function aiSettings() {
  return panel("AI-помощник", "ai", data => {
    workspace.append(element("p", "Подтверждённые расходы · " + data.cost / 100 + " ₽. С учётом резервов · " + data.used / 100 + " ₽."));
    const form = element("form");
    const inputs = {};
    for (const [k,name] of Object.entries({ model:"Текстовая модель",visionModel:"Модель для фото",prompt:"Дополнительный системный промпт",
      monthly:"Месячный бюджет (коп.)",perUser:"Предел на аккаунт за месяц (коп.)",maxCharge:"Верхняя оценка вызова (коп.)" })) {
      const input = field(form,name,element(k === "prompt" ? "textarea" : "input"));
      if (typeof data.value[k] === "number") { input.type = "number"; input.min = "0"; }
      input.value = data.value[k];
      inputs[k] = input;
    }
    const view = generation;
    form.append(element("button","Применить"));
    form.onsubmit = async e => {
      e.preventDefault();
      if (!confirm("Изменить конфигурацию и лимиты расходов ИИ?")) return;
      try {
        const value = Object.fromEntries(Object.entries(inputs).map(([k,input]) => [k,input.type === "number" ? input.valueAsNumber : input.value]));
        await adminApi("PUT", "/admin/v1/ai", { revision: data.revision, value, confirmed: true });
        if (generation === view) aiSettings();
      } catch (error) { if (view === generation) statusLine.textContent = failure(error); }
    };
    workspace.append(form);
    individualAILimit(workspace);
    for (const r of data.errors) workspace.append(element("p", r.error + " · " + r.total));
  });
}

function deckPanel() {
  return panel("Модерация публичных колод", "decks", data => {
    const view = generation;
    if (!data.decks.length) workspace.append(element("p","Публичных колод пока нет."));
    const openReports = new Map();
    for (const report of data.reports) {
      if (!openReports.has(report.deck)) openReports.set(report.deck,[]);
      openReports.get(report.deck).push(report);
    }
    function reportsFor(parent,key) {
      const reports = openReports.get(key) || [];
      if (!reports.length) return;
      const reasons = { incorrect:"Ошибка в карточках",spam:"Спам",inappropriate:"Недопустимое содержание" };
      for (const report of reports) parent.append(element("p","Жалобы · " + reasons[report.reason] + " · " + report.total));
      parent.append(button("Закрыть рассмотренные жалобы",async () => {
        if (!confirm("Закрыть жалобы на эту колоду?")) return;
        try {
          await adminApi("PUT","/admin/v1/decks",{key,resolve:true});
          if (generation === view) deckPanel();
        } catch (e) { if (view === generation) statusLine.textContent = failure(e); }
      }));
      openReports.delete(key);
    }
    for (const deck of data.decks) {
      const row = element("article");
      row.append(element("h2",deck.title), element("p", deck.count + " карточек"));
      reportsFor(row,deck.key);
      const label = deck.hidden ? "Вернуть в публичный каталог" : "Скрыть из публичного каталога";
      row.append(button(label,async () => {
        if (!confirm(label + "?")) return;
        try {
          await adminApi("PUT","/admin/v1/decks",{ key:deck.key,hidden:!deck.hidden,revision:data.revision });
          if (view === generation) deckPanel();
        } catch (e) { if (view === generation) statusLine.textContent = failure(e); }
      }));
      workspace.append(row);
    }
    for (const key of [...openReports.keys()]) {
      const row = element("article");
      row.append(element("h2","Колода отсутствует в текущей публичной выдаче"));
      reportsFor(row,key);
      workspace.append(row);
    }
  });
}

function releasesPanel(rollback) {
  const target = typeof rollback === "string" ? rollback : "";
  return panel("История выпусков", "releases" + (target ? "?rollback=" + encodeURIComponent(target) : ""), data => {
    workspace.append(element("h2","Изменения к выпуску"));
    const preview = data.preview;
    for (const change of preview.changes) {
      const row = element("article");
      row.append(element("h3",change.id));
      for (const key of Object.keys(change.after)) row.append(element("p",key + " · " +
        displayValue(change.before[key]) + " → " + displayValue(change.after[key])));
      workspace.append(row);
    }
    const view = generation;
    if (preview.changes.length) {
      const id = crypto.randomUUID();
      workspace.append(button("Подготовить выпуск в GitHub Actions",async () => {
        if (!confirm("Собрать проверенную ветку выпуска с показанными правками?")) return;
        try {
          await adminApi("POST","/admin/v1/releases",{ id,digest:preview.digest,rollback:target });
          if (view === generation) releasesPanel();
        } catch (e) { if (view === generation) statusLine.textContent = e.code === "release_not_configured" ?
          "Не настроено серверное подключение GitHub App." : failure(e); }
      }));
    } else workspace.append(element("p","Сохранённых правок для выпуска нет."));
    workspace.append(element("h2","История"));
    for (const item of data.history) {
      const row = element("article");
      row.append(element("p",fullDate(item.created) + " · " + (releaseNames[item.promotion && item.state === "review" ? "deploying" : item.state] || "Обновление")));
      const technical = detailsBlock("Сведения о сборке",element("p","Версия " + item.base.slice(0,7)));
      row.append(technical);
      if (/^\d+$/.test(item.run)) {
        const link = element("a","Запуск Actions");
        link.href = "https://github.com/overh3avennn-design/chinese-learning-platform/actions/runs/" + item.run;
        technical.append(link);
      }
      if (item.state === "review") {
        const progress = element("div");
        const resume = button(item.promotion ? "Проверить выкладку" : "Опубликовать",async () => {
          resume.disabled = true;
          try {
            const info = await adminApi("GET",releaseEndpoint + "?release=" + item.id);
            if (generation !== view) return;
            if (!info.promotion && !confirm("Опубликовать этот проверенный выпуск?\n" + info.summary.join("\n"))) return;
            const done = await publishMaterials(info.materials,progress,item.id);
            if (done) resume.hidden = true;
          } catch (error) { progress.textContent = releaseErrors[error.code] || failure(error); }
          finally { resume.disabled = false; }
        });
        row.append(resume,progress);
      }
      if (item.state === "published" || item.promotion) row.append(button("Предпросмотр отката",() => releasesPanel(item.id)));
      workspace.append(row);
    }
    workspace.append(button("Обновить историю",releasesPanel));
  });
}

function displayValue(v) { return v == null ? "—" : typeof v === "object" ? JSON.stringify(v) : String(v); }

function individualAILimit(parent) {
  const box = element("fieldset");
  box.append(element("legend","Индивидуальный месячный лимит"));
  const user = field(box,"ID аккаунта",element("input"));
  const output = element("div");
  box.append(button("Найти лимит",async () => {
    const id = user.value.trim();
    const url = "/admin/v1/ai/limits/" + encodeURIComponent(id);
    try {
      const current = await adminApi("GET",url);
      if (user.value.trim() !== id) return;
      output.replaceChildren();
      const limit = field(output,"Копейки · пустое поле возвращает общий лимит",element("input"));
      limit.type = "number"; limit.min = 0; limit.value = current.value ?? "";
      output.append(button("Сохранить лимит",async () => {
        if (user.value.trim() !== id || !confirm("Изменить лимит выбранного аккаунта?")) return;
        try {
          await adminApi("PUT",url,{ revision:current.revision,confirmed:true,value:limit.value === "" ? null : limit.valueAsNumber });
          output.textContent = "Лимит сохранён.";
        } catch (e) { output.textContent = failure(e); }
      }));
    } catch (e) { output.textContent = failure(e); }
  }),output);
  user.oninput = () => output.replaceChildren();
  parent.append(box);
}
