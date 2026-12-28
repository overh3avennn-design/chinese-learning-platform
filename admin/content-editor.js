"use strict";

const captions = { bookType:"Тип издания", title:"Название",description:"Описание",author:"Автор",category:"Категория",subcategory:"Подкатегория",
  language:"Язык",source:"Источник",badge:"Метка материала",cover:"Обложка",status:"Статус",url:"Ссылка на страницу",lead:"Введение",intro:"Описание группы",crumb:"Подпись навигации",
  tag:"Метка",meta:"Дополнительная подпись",note:"Примечание" };

function choice(options,current) {
  const select = element("select");
  for (const [value,text] of options) {
    const option = element("option",text);
    option.value = value;
    select.append(option);
  }
  select.value = current;
  return select;
}
function listEditor(form, label, rows, columns) {
  const box = element("fieldset");
  box.append(element("legend",label));
  const body = element("div");
  box.append(body);
  function add(row) {
    const line = element("div");
    for (const [key,label,options] of columns) {
      const input = options ? choice(options.map(v => [v,key === "section" && /^(csca|additional)\//.test(v) ? sectionName(v) : v]),row[key] ?? options[0]) : element("input");
      if (!options) input.value = row[key] ?? "";
      input.dataset.key = key;
      if (key === "order") { input.type = "number"; input.min = "0"; }
      field(line,label,input);
    }
    line.append(button("Убрать строку",() => { line.remove(); form.dispatchEvent(new Event("input")); }));
    body.append(line);
  }
  rows.forEach(add);
  box.append(button("Добавить строку",() => { add({order:0}); form.dispatchEvent(new Event("input")); }));
  form.append(box);
  return () => Array.from(body.children,line => Object.fromEntries(Array.from(line.querySelectorAll("[data-key]"),input =>
    [input.dataset.key,input.type === "number" ? input.valueAsNumber : input.value])));
}
async function createContent(kind) {
  const view = generation;
  try {
    const {id} = await adminApi("POST",materialsUrl,{ id:crypto.randomUUID(),kind });
    if (view === generation) editMaterial(id);
  } catch (e) { if (view === generation) statusLine.textContent = failure(e); }
}
async function structurePanel() {
  return panel("Страницы, серии и официальные колоды","library/structure",data => {
    workspace.append(element("h2","Страницы учебников и серии"));
    for (const page of data.pages) workspace.append(button(page.title,() => editMaterial(page.id)));
    workspace.append(element("h2","Официальные колоды"),button("Новая колода",() => createContent("deck")));
    for (const deck of data.decks) workspace.append(button(deck.title,() => editMaterial(deck.id)));
  });
}

async function editMaterial(id) {
  const view = ++generation;
  workspace.replaceChildren();
  statusLine.textContent = "Открываем редактор…";
  try {
    const url = materialsUrl + "/" + encodeURIComponent(id);
    const item = await adminApi("GET",url);
    if (generation !== view) return;
    let revision = item.draft?.revision ?? 0;
    registerCscaLabels(item.csca);
    const values = { ...item.fields,...item.draft?.patch };
    const form = element("form");
    const readers = {};
    for (const [key,value] of Object.entries(values)) {
      if (key === "subcategory" && values.category === "additional") {
        const choices = new Set([value, ...item.sections.filter(s => s.startsWith("additional/")).map(s => s.slice(11))]);
        const input = choice([...choices].map(v => [v,labelFor(v)]),value);
        field(form,captions[key],input);
        let previous = value;
        input.onchange = () => {
          for (const select of form.querySelectorAll('select[data-key="section"]')) {
            if (select.value === "additional/" + previous) select.value = "additional/" + input.value;
          }
          previous = input.value;
        };
        readers.subcategory = () => input.value;
        continue;
      }
      if (values.category === "csca" && item.csca && key === "subcategory") {
        const input = choice(Object.keys(item.csca.subjects).map(v => [v,labelFor(v)]),value);
        field(form,"Предмет",input);
        input.onchange = () => {
          for (const select of form.querySelectorAll('select[data-key="section"]')) {
            if (select.value.startsWith("csca/"))
              select.value = "csca/" + input.value + "#" + select.value.split("#")[1];
          }
        };
        readers.subcategory = () => input.value;
        continue;
      }
      if (key === "words") {
        readers.words = listEditor(form,"Карточки",value,[["hanzi","Иероглифы"],["pinyin","Пиньинь"],["translation","Перевод"]]);
        continue;
      }
      if (key === "placements") {
        readers.placements = listEditor(form,"Размещения",value,[["section","Раздел",item.sections],["order","Порядок"]]);
        continue;
      }
      if (["levels","standards"].includes(key)) {
        const input = choice(item.lists[key].map(v=>[v,v]),"");
        input.multiple = true;
        for (const option of input.options) option.selected = value.includes(option.value);
        field(form,key === "levels" ? "Уровни" : "Стандарты HSK",input);
        readers[key] = () => [...input.selectedOptions].map(option=>option.value);
        continue;
      }
      if (key === "tags") {
        const input = field(form,"Теги через запятую",element("input"));
        input.value = value.join(", ");
        readers.tags = () => input.value.split(",").map(tag=>tag.trim()).filter(Boolean);
        continue;
      }
      const parts = key.split(".");
      const name = (parts.length > 1 ? parts.slice(0,-1).join(" / ") + " · " : "") + (captions[parts.at(-1)] || key);
      let input;
      if (key === "status") input = choice([["draft","Черновик"],["published","Опубликовать при выпуске"],["archived","Архив"]],value);
      else if (key === "bookType") input = choice(bookTypes,value);
      else if (key === "cover") input = choice([["","Без обложки"],...item.covers.map(c => [c,c])],value);
      else {
        input = element(["description","lead","intro"].includes(parts.at(-1)) ? "textarea" : "input");
        input.value = value ?? "";
        input.required = ["title","category","subcategory"].includes(key);
      }
      field(form,name,input);
      readers[key] = () => input.value;
    }
    const fields = () => Object.fromEntries(Object.entries(readers).map(([k,read]) => [k,read()]));
    const preview = element("article");
    function render() {
      const v = fields();
      preview.replaceChildren(element("h2",v.title),element("p",v.author || ""),element("p",v.description || v.lead || ""));
      if (v.cover && item.covers.includes(v.cover)) {
        const img = element("img"); img.alt = "Обложка"; img.src = "../" + v.cover; img.width = 120; preview.prepend(img);
      }
      for (const word of v.words || []) preview.append(element("p",[word.hanzi,word.pinyin,word.translation].join(" · ")));
      for (const [k,text] of Object.entries(v).filter(([k]) => k.startsWith("groups."))) preview.append(element("p",text));
    }
    form.oninput = render;
    render();
    const save = element("button","Сохранить черновик");
    form.append(save);
    workspace.append(form,element("h3","Предпросмотр"),preview);
    statusLine.textContent = revision ? "Черновик · версия " + revision : "Редактирование";
    if (!item.id.includes(":")) {
      const box = element("fieldset");
      box.append(element("legend","Вложения"));
      if (item.attachments?.length) {
        const list = element("ul");
        for (const file of item.attachments) {
          const line = element("li",[
          file.id,file.format,file.size == null ? "размер неизвестен" : file.size.toLocaleString("ru")+" байт",
          file.checksum?.value
          ].filter(Boolean).join(" · "));
          line.append(button("Убрать вложение из материала",async () => {
            if (!confirm("Убрать вложение из следующего выпуска? Если это последний опубликованный файл, материал уйдёт в архив.")) return;
            try {
              await adminApi("POST","/admin/v1/uploads/detach",{material:id,file:file.id,revision});
              if (generation === view) editMaterial(id);
            } catch (e) { if (view === generation) statusLine.textContent = failure(e); }
          }));
          list.append(line);
        }
        box.append(list);
      }
      const upload = field(box,"ID загрузки",element("input"));
      const visibility = field(box,"Доступ к материалу",choice([["private","Закрытый"],["public","Публичный"]],item.fileCount ? item.access : "private"));
      visibility.disabled = Boolean(item.fileCount);
      box.append(button("Добавить к черновику",async () => {
        if (!confirm("Прикрепить проверенный файл с выбранным доступом? Сохраните изменения формы перед добавлением.")) return;
        try {
          await adminApi("POST","/admin/v1/uploads/attach",{ material:id,id:upload.value.trim(),access:visibility.value,revision });
          if (generation === view) editMaterial(id);
        } catch (e) { if (view === generation) statusLine.textContent = failure(e); }
      }));
      workspace.append(box);
      const coverBox = element("fieldset");
      coverBox.append(element("legend","Обложка из проверенной загрузки"));
      if (item.coverAsset) coverBox.append(element("p","Подготовлено изображение · SHA-256 " + item.coverAsset.sha256));
      const coverUpload = field(coverBox,"ID загрузки PNG или JPEG до 2 МиБ",element("input"));
      coverBox.append(button("Выбрать обложку",() => changeCover(coverUpload.value.trim())));
      if (item.coverAsset) coverBox.append(button("Убрать загруженную обложку",() => changeCover("")));
      async function changeCover(uploadId) {
        if (!uploadId && !item.coverAsset) return;
        if (!confirm(uploadId ? "Добавить изображение как публичную обложку следующего выпуска?" : "Убрать обложку из следующего выпуска?")) return;
        try {
          await adminApi("POST","/admin/v1/uploads/cover",{material:id,id:uploadId,revision});
          if (generation === view) editMaterial(id);
        } catch (e) { if (view === generation) statusLine.textContent = failure(e); }
      }
      workspace.append(coverBox);
    }
    if (item.requiresRebase) {
      workspace.prepend(element("p","Каталог обновился после начала редактирования. Сверьте текущие значения с черновиком."));
      for (const [k,v] of Object.entries(item.draft.patch)) workspace.append(element("p",k + " · опубликовано: " + displayValue(item.fields[k]) + " · черновик: " + displayValue(v)));
    }
    form.onsubmit = async e => {
      e.preventDefault();
      if (readers.status?.() === "archived" && item.status !== "archived" && !confirm("Архивировать материал в следующем выпуске?")) return;
      if (item.requiresRebase && !confirm("Применить проверенные различия к текущей версии каталога?")) return;
      save.disabled = true;
      try {
        const result = await adminApi("PUT",url,{ base:item.base,revision,fields:fields(),rebaseFrom:item.requiresRebase ? item.draft.base : undefined });
        if (generation === view) {
          revision = result.revision;
          item.requiresRebase = false;
          statusLine.textContent = "Черновик сохранён · версия " + revision;
        }
      } catch (err) { if (generation === view) statusLine.textContent = failure(err); }
      finally { save.disabled = false; }
    };
  } catch (err) { if (generation === view) statusLine.textContent = failure(err); }
}

function accessPolicyControls(file, metadata) {
  const box = element("section");
  async function render() {
    const ref = file.value;
    box.replaceChildren();
    if (!ref) return;
    const url = "/admin/v1/access/" + ref;
    try {
      const policy = await adminApi("GET", url + "?policy=true");
      if (ref !== file.value || !box.isConnected) return;
      const options = [["individual","По индивидуальным разрешениям"],["registered","Всем активным аккаунтам"]];
      const mode = field(box,"Режим в следующем выпуске",choice(options,policy.proposed));
      box.append(element("p","Опубликованный доступ · " + options.find(v => v[0] === policy.current)[1]));
      box.append(button("Сохранить политику в черновик",async () => {
        if (!confirm("Изменить доступ ко всем вложениям материала в следующем выпуске?")) return;
        try {
          await adminApi("PUT",url,{ policy:true,audience:mode.value,revision:policy.revision,confirmed:true });
          await render();
        } catch (e) { box.append(element("p",failure(e))); }
      }));
      const entry = metadata[ref];
      if (entry?.checksum.algorithm === "sha256") {
        const original = field(box,"Сверить файл, скачанный через карточку материала",element("input"));
        original.type = "file";
        const message = element("p");
        box.append(message);
        original.onchange = async () => {
          const selected = original.files[0];
          if (!selected || selected.size !== entry.size) { message.textContent = "Размер отличается."; return; }
          const hash = new Uint8Array(await crypto.subtle.digest("SHA-256",await selected.arrayBuffer()));
          message.textContent = Array.from(hash,b => b.toString(16).padStart(2,"0")).join("") === entry.checksum.value ?
            "Размер и SHA-256 скачанного файла совпадают с опубликованным индексом." : "Контрольная сумма отличается.";
        };
      }
    } catch (e) { box.textContent = failure(e); }
  }
  file.addEventListener("change",render);
  queueMicrotask(render);
  return box;
}
