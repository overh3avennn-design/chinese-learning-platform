"use strict";

const intakeLabels = {
  additional:"Дополнительные материалы", books:"Книги", culture:"Культура", grammar:"Грамматика", hsk:"HSK",
  characters:"Иероглифы", vocabulary:"Лексика", materials:"Материалы к занятиям", journals:"Журналы",
  textbooks:"Учебники", presentations:"Презентации", practice:"Практика", speaking:"Говорение",
  reading:"Чтение", phonetics:"Фонетика", films:"Фильмы", "gorelov-grammar":"Грамматика Горелова",
  "hanyu-jiaocheng":"Ханьюй цзяочэн", "koshkin-elementary-grammar":"Грамматика Кошкина",
  "kurdyumov-theoretical-grammar":"Грамматика Курдюмова", "practical-course":"Практический курс",
  rukodelnikova:"Учебники Рукодельниковой", "time-to-learn-chinese":"Время учить китайский",
  "spoken-chinese":"Разговорный китайский", "hsk-7-9":"HSK 7–9"
};
const coverLabels = ["Бамбук","Слива","Фонарь","Веер"];
const accessChoices = [
  ["private","Закрытый файл · по индивидуальному доступу"],["public","Открытый файл · для всех"]
];
const releaseEndpoint = "/admin/v1/releases";
const labelFor = key => intakeLabels[key] || key.replace(/^hsk-(\d)$/, "HSK $1");

function placementLabel(path, subcategory, index, count) {
  if (path.startsWith("hsk-")) return path.split("/").map(labelFor).join(" · ");
  return labelFor(subcategory) + (count > 1 ? " · раздел " + (index + 1) : "");
}

function intakePanel() {
  sectionTitle.textContent = "Загрузка материалов";
  return panel("Выберите файлы, проверьте карточки и подготовьте выпуск.", "library/intake", intakeQueue);
}

function intakeQueue(settings) {
  const account = Account.user()?.id;
  const owner = adminRole === "owner";
  const items = [];
  const container = element("section");
  const list = element("div");
  const feedback = element("p");
  feedback.setAttribute("role","status");
  const drop = element("section");
  drop.className = "intake-drop";
  drop.append(element("h2","Файлы для библиотеки"));
  const file = field(drop,"Перетащите файлы сюда или выберите их",element("input"));
  file.type = "file";
  file.multiple = true;
  file.accept = acceptedUploadTypes;
  drop.append(element("p","PDF, DOCX, PPTX, MP4, JPG и PNG. До 20 материалов за один выпуск."));
  const notice = element("p","Вложение по умолчанию закрыто. Название, описание и обложка опубликованной карточки видны в библиотеке.");
  const actions = element("div");
  actions.className = "quick-actions";
  const categoryChoices = Object.keys(settings.categories).map(key => [key,labelFor(key)]);
  const selected = () => items.filter(item => item.state === "ready" && item.selected.checked);
  const markAll = button("Выбрать готовые",() => {
    const available = items.filter(item => item.state === "ready");
    const checked = available.some(item => !item.selected.checked);
    available.forEach(item => { item.selected.checked = checked; });
    update();
  });
  const primary = button(owner ? "Проверить и подготовить выпуск" : "Сохранить черновики",saveSelected);
  const draft = owner ? button("Сохранить черновики",() => saveSelected(false)) : null;
  let external;
  let autoAnalyze;
  if (settings.externalAI) {
    autoAnalyze = field(drop,"Использовать AI для новых файлов с разрешённой передачей",element("input"));
    autoAnalyze.type = "checkbox";
    autoAnalyze.onchange = () => {
      if (autoAnalyze.checked && !confirm("Передавать короткие фрагменты новых документов действующему AI-сервису? Включайте только для файлов, которые разрешено передавать по политике обработки.")) autoAnalyze.checked = false;
    };
    external = button("Предложить поля с помощью AI",analyzeSelected);
    actions.append(external);
  }
  actions.append(markAll,primary);
  if (draft) actions.append(draft);

  const bulk = detailsBlock("Изменить поля выбранных готовых карточек");
  const bulkForm = element("div");
  bulkForm.className = "intake-fields";
  const bulkAccess = field(bulkForm,"Доступ",choice([["","Оставить как есть"],...accessChoices],""));
  const bulkCategory = field(bulkForm,"Категория",choice([["","Оставить как есть"],...categoryChoices],""));
  const bulkSub = field(bulkForm,"Подкатегория",element("select"));
  const bulkLanguage = field(bulkForm,"Язык",element("input"));
  const bulkTags = field(bulkForm,"Добавить теги через запятую",element("input"));
  function bulkOptions() {
    bulkSub.replaceChildren(...choice([["","Оставить как есть"],...(settings.categories[bulkCategory.value] || [])
      .map(value => [value,labelFor(value)])],"").options);
    bulkSub.disabled = !bulkCategory.value;
  }
  bulkCategory.onchange = bulkOptions;
  bulkOptions();
  const applyBulk = button("Применить к выбранным",() => {
    if (bulkCategory.value && !bulkSub.value) { feedback.textContent = "Выберите подкатегорию для массовой правки."; return; }
    if (bulkSub.value === "films" && selected().some(item => item.format !== "mp4")) {
      feedback.textContent = "Раздел фильмов доступен только для MP4.";
      return;
    }
    for (const item of selected()) {
      if (bulkAccess.value) item.inputs.access.value = bulkAccess.value;
      if (bulkCategory.value) {
        item.inputs.category.value = bulkCategory.value;
        setLocations(item,bulkSub.value);
        item.edited.add("category");
        item.edited.add("subcategory");
      }
      if (bulkLanguage.value.trim()) {
        item.inputs.language.value = bulkLanguage.value.trim().slice(0,80);
        item.edited.add("language");
      }
      if (bulkTags.value.trim()) {
        item.inputs.tags.value = [...new Set([...tags(item.inputs.tags.value),...tags(bulkTags.value)])].slice(0,50).join(", ");
        item.edited.add("tags");
      }
      preview(item);
    }
    feedback.textContent = "Обновлены выбранные карточки.";
  });
  bulk.append(bulkForm,applyBulk);
  const release = element("section");
  release.className = "intake-release";
  release.hidden = true;
  container.append(drop,notice,feedback,list,actions,bulk,release);
  workspace.append(container);

  let running = 0;
  let writing = false;
  let pending = null;
  let throttledUntil = 0;
  const active = () => container.isConnected && Account.user()?.id === account;
  const releaseCache = "admin-release-progress:" + account;

  function tags(value) {
    return value.split(",").map(tag => tag.trim()).filter(Boolean);
  }
  function update() {
    const any = selected().length > 0;
    file.disabled = writing;
    if (autoAnalyze) autoAnalyze.disabled = writing;
    primary.disabled = writing || !any || Boolean(pending);
    if (draft) draft.disabled = writing || !any;
    markAll.disabled = writing || !items.some(item => item.state === "ready");
    applyBulk.disabled = writing || !any;
    if (external) external.disabled = writing || !selected().some(item => item.hasText);
    for (const item of items) {
      item.selected.disabled = writing || item.state !== "ready";
      item.retry.hidden = !["error","scan-wait"].includes(item.state);
      item.retry.disabled = writing;
      item.remove.disabled = writing || item.state === "busy" || item.state === "saved";
      if (item.inputs) item.form.disabled = writing || item.state !== "ready";
    }
  }

  function setLocations(item, subcategory, placement) {
    const inputs = item.inputs;
    const subs = settings.categories[inputs.category.value].filter(sub => sub !== "films" || item.format === "mp4");
    inputs.subcategory.replaceChildren(...choice(subs.map(v => [v,labelFor(v)]),subs.includes(subcategory) ? subcategory : subs[0]).options);
    setPlacements(item,placement);
  }

  function setPlacements(item, placement) {
    const inputs = item.inputs;
    const sections = settings.sections[inputs.category.value + "/" + inputs.subcategory.value] || [];
    const levels = [...inputs.levels.selectedOptions].map(o => o.value);
    const standards = [...inputs.standards.selectedOptions].map(o => o.value);
    const matched = sections.find(path => levels.some(level => path.startsWith(level + "/")) &&
      standards.some(standard => path.includes("/" + standard + "/")));
    inputs.placement.replaceChildren(...choice(sections.map((path,index) => [
      path,placementLabel(path,inputs.subcategory.value,index,sections.length)
    ]),sections.includes(placement) ? placement : matched || sections[0]).options);
  }

  function preview(item) {
    const f = item.inputs;
    const box = item.preview;
    box.replaceChildren();
    if (f.cover.value) {
      const img = element("img");
      img.alt = "Обложка";
      img.src = "../" + f.cover.value;
      box.append(img);
    }
    const text = element("div");
    text.append(element("h3",f.title.value || "Без названия"));
    const details = [f.author.value,labelFor(f.category.value),labelFor(f.subcategory.value),f.language.value]
      .filter(Boolean).join(" · ");
    text.append(element("p",details));
    if (f.description.value) text.append(element("p",f.description.value));
    text.append(element("p",f.access.selectedOptions[0].textContent + " · " + item.format.toUpperCase()));
    box.append(text);
  }

  function fillSuggestions(item, suggestions, overwrite) {
    const f = item.inputs;
    let count = 0;
    for (const [key,value] of Object.entries(suggestions)) {
      if (!f[key] || item.edited.has(key)) continue;
      if (["levels","standards"].includes(key)) {
        const keys = new Set(value);
        for (const option of f[key].options) option.selected = keys.has(option.value);
      } else if (key !== "subcategory") f[key].value = Array.isArray(value) ? value.join(", ") : value;
      count++;
    }
    setLocations(item,suggestions.subcategory && !item.edited.has("subcategory")
      ? suggestions.subcategory : f.subcategory.value,item.edited.has("placement") ? f.placement.value : "");
    preview(item);
    item.help.textContent = count
      ? (overwrite ? "AI предложил поля. Сверьте сведения с документом перед публикацией." : "Найдены свойства документа. Проверьте предложенные поля.")
      : "Уверенных подсказок нет. Проверьте название и заполните нужные поля вручную.";
  }

  function editor(item, fields) {
    const form = element("fieldset");
    form.className = "intake-fields";
    form.append(element("legend","Карточка материала"));
    const title = field(form,"Название",element("input"));
    title.value = item.file.name.replace(/\.[^.]*$/, "").replaceAll("_"," ").replace(/[<>]/g," ").trim().slice(0,500);
    title.required = true;
    title.maxLength = 500;
    const category = field(form,"Категория",choice(categoryChoices,"additional"));
    const subcategory = field(form,"Подкатегория",element("select"));
    const placement = field(form,"Раздел библиотеки",element("select"));
    const inputs = {title,category,subcategory,placement};
    for (const [key,text,limit] of [
      ["author","Автор",500],["description","Описание",12000],["language","Язык",80],
      ["source","Источник",1000],["tags","Теги через запятую",5000]
    ]) {
      const input = field(form,text,element(key === "description" ? "textarea" : "input"));
      input.maxLength = limit;
      inputs[key] = input;
    }
    for (const [key,text] of [["levels","Уровни HSK"],["standards","Стандарт HSK"]]) {
      const input = choice(settings[key].map(value => [value,labelFor(value)]),"");
      input.multiple = true;
      inputs[key] = field(form,text,input);
    }
    inputs.cover = field(form,"Обложка",choice([["","Без обложки"],...settings.covers.map((path,index) => [path,coverLabels[index]])],""));
    inputs.access = field(form,"Доступ к вложению",choice(accessChoices,"private"));
    item.form = form;
    item.inputs = inputs;
    item.preview = element("div");
    item.preview.className = "intake-preview";
    item.help = element("p");
    item.help.className = "analysis-note";
    item.row.append(item.help,item.preview,form);
    setLocations(item,"books");
    fillSuggestions(item,fields,false);
    for (const [key,input] of Object.entries(inputs)) input.oninput = () => {
      item.edited.add(key);
      if (key === "category") {
        item.edited.add("subcategory");
        setLocations(item,"");
      }
      if (key === "subcategory") setPlacements(item);
      if (["levels","standards"].includes(key) && !item.edited.has("placement")) setPlacements(item);
      preview(item);
    };
  }

  async function call(action,data) {
    while (active()) {
      if (Date.now() < throttledUntil) {
        feedback.textContent = "Достигнут лимит запросов. Очередь продолжится автоматически.";
        await pauseUpload(throttledUntil - Date.now());
        continue;
      }
      try { return await adminApi("POST",uploadEndpoint + action,data); }
      catch (error) {
        if (error.status !== 429 || action === "analyze" && data.external) throw error;
        throttledUntil = Date.now() + 60000;
      }
    }
    throw new Error("interrupted");
  }

  async function process(item) {
    const {id} = item;
    if (!item.received) {
      const progress = (index,total) => { item.status.textContent = "Загрузка · " + index + " из " + total + " частей"; };
      try {
        await transferFile(item.file,id,call,progress);
      } catch (error) {
        if (error.message !== "file_changed" && error.code !== "upload_expired") throw error;
        item.id = crypto.randomUUID();
        sessionStorage.setItem(item.key,item.id);
        await transferFile(item.file,item.id,call,progress);
      }
      item.received = true;
    }
    item.status.textContent = "Проверка безопасности в закрытом хранилище…";
    const scan = (status = false) => call("scan",{id:item.id,analyze:true,status});
    let result = await scan(item.scanning);
    if (result.state === "quarantined" || result.state === "expired") result = await scan();
    item.scanning = true;
    for (let attempts = 0; result.state === "scanning" && attempts < 14 && active(); attempts++) {
      await pauseUpload(Math.min(8000,2000 * (attempts + 1)));
      result = await scan(true);
    }
    if (!active()) return;
    if (["scanning","expired"].includes(result.state)) {
      item.state = "scan-wait";
      item.status.textContent = "Проверка ещё не завершена. Продолжите проверку позже.";
      return;
    }
    if (result.state === "rejected") {
      item.state = "rejected";
      item.status.textContent = "Файл отклонён проверкой. Выберите исправленный файл.";
      return;
    }
    if (result.state !== "verified") throw new Error("scan_incomplete");
    const data = await call("analyze",{id:item.id});
    if (data.duplicate || items.some(other => other !== item && other.sha === result.sha256)) {
      item.state = "duplicate";
      item.status.textContent = data.duplicate ? "Дубликат материала «" + data.duplicate + "»." : "Дубликат файла из этой очереди.";
      return;
    }
    item.sha = result.sha256;
    item.hasText = data.hasText;
    editor(item,data.fields);
    update();
    if (item.useAI && item.hasText) await aiFor(item);
    if (!active()) return;
    if (item.state === "duplicate") return;
    item.state = "ready";
    item.selected.checked = true;
    item.status.textContent = "Проверено · проверьте карточку";
    item.retry.hidden = true;
  }

  function pump() {
    if (!active()) return;
    while (running < 2) {
      const item = items.find(row => row.state === "queued");
      if (!item) break;
      item.state = "busy";
      running++;
      process(item).catch(error => {
        if (!active()) return;
        item.state = "error";
        item.status.textContent = ({
          file_check_failed:"Содержимое не соответствует формату файла.",
          scanner_unconfigured:"Сканер пока не подключён.",
          scanner_dispatch_unconfirmed:"Не удалось подтвердить запуск сканера. Проверьте статус ещё раз."
        })[error.code] || "Обработка прервалась. Можно повторить с того же места.";
        if (error.code === "scanner_dispatch_unconfirmed") item.scanning = true;
      }).finally(() => { running--; update(); pump(); });
    }
    update();
  }

  function add(files) {
    if (writing) return;
    let accepted = 0;
    let rejected = 0;
    for (const upload of files) {
      const format = upload.name.split(".").pop().toLowerCase();
      const max = format === "mp4" ? 1024 ** 3 : 256 * 1024 ** 2;
      if (items.length >= 20 || !acceptedUploadTypes.split(",").includes("." + format) || !upload.size || upload.size > max) {
        rejected++;
        continue;
      }
      const key = uploadCache(account,upload);
      if (items.some(item => item.key === key && item.file === upload)) { rejected++; continue; }
      const id = items.some(item => item.key === key) ? crypto.randomUUID() : sessionStorage.getItem(key) || crypto.randomUUID();
      sessionStorage.setItem(key,id);
      const item = {id,key,file:upload,format,state:"queued",edited:new Set(),useAI:Boolean(autoAnalyze?.checked)};
      const row = element("article");
      row.className = "intake-item";
      row.append(element("h2",upload.name));
      const info = element("div");
      info.className = "quick-actions";
      item.selected = field(info,"Выбрать материал",element("input"));
      item.selected.type = "checkbox";
      item.selected.onchange = update;
      item.status = element("span","В очереди");
      item.status.setAttribute("role","status");
      item.retry = button("Повторить обработку",() => { item.state = "queued"; pump(); });
      item.remove = button("Убрать из очереди",() => {
        items.splice(items.indexOf(item),1);
        row.remove();
        update();
      });
      info.append(item.status,item.retry,item.remove);
      item.row = row;
      row.append(info);
      list.append(row);
      items.push(item);
      accepted++;
    }
    feedback.textContent = [
      accepted ? "Добавлено файлов · " + accepted : "",
      rejected ? "Пропущено · " + rejected + ". Проверьте формат, размер и предел очереди." : ""
    ].filter(Boolean).join(" ");
    pump();
  }

  file.onchange = () => { add(file.files); file.value = ""; };
  drop.ondragover = event => { event.preventDefault(); drop.classList.add("is-over"); };
  drop.ondragleave = event => { if (!drop.contains(event.relatedTarget)) drop.classList.remove("is-over"); };
  drop.ondrop = event => {
    event.preventDefault();
    drop.classList.remove("is-over");
    add(event.dataTransfer.files);
  };

  async function aiFor(item) {
    item.status.textContent = "AI анализирует фрагмент…";
    try {
      const response = await call("analyze",{id:item.id,external:true,requestId:crypto.randomUUID()});
      if (!active()) return;
      if (response.duplicate) {
        item.state = "duplicate";
        item.status.textContent = "Дубликат материала «" + response.duplicate + "».";
      } else {
        fillSuggestions(item,response.fields,response.providerUsed);
        item.status.textContent = "Проверено · проверьте карточку";
      }
    } catch (error) {
      item.help.textContent = error.status === 429 ? "Лимит AI исчерпан. Доступно ручное заполнение."
        : "AI не завершил анализ. Доступно ручное заполнение.";
    }
  }

  async function analyzeSelected() {
    const batch = selected().filter(item => item.hasText);
    if (!batch.length || !confirm("Передать короткие фрагменты " + batch.length +
      " выбранных документов в действующий AI-сервис? Подтвердите, что политика обработки разрешает передачу этих документов.")) return;
    writing = true;
    update();
    try {
      for (const item of batch) {
        if (!active()) return;
        await aiFor(item);
      }
    } finally { writing = false; update(); }
  }

  function readCard(item) {
    const fields = {};
    for (const [key,input] of Object.entries(item.inputs)) {
      if (["access","placement"].includes(key)) continue;
      if (["levels","standards"].includes(key)) fields[key] = [...input.selectedOptions].map(option => option.value);
      else if (key === "tags") fields[key] = tags(input.value);
      else fields[key] = input.value.trim();
    }
    return {id:item.id,fields,access:item.inputs.access.value,placement:item.inputs.placement.value};
  }

  async function saveSelected(mode) {
    const publish = owner && mode !== false;
    const batch = selected().map(item => ({item,data:readCard(item)}));
    if (!batch.length || writing) return;
    const invalid = batch.find(({item,data}) => !data.fields.title || !data.placement ||
      (data.placement === "films" && item.format !== "mp4") ||
      data.fields.tags.length > 50 || data.fields.tags.some(tag => tag.length > 100));
    if (invalid) {
      feedback.textContent = "Проверьте название, раздел библиотеки и теги в карточке «" + invalid.item.file.name + "».";
      invalid.item.inputs.title.focus();
      return;
    }
    const publicFiles = batch.filter(({data}) => data.access === "public").length;
    const message = (publish ? "Подготовить выпуск" : "Сохранить черновики") + " для " + batch.length +
      " материалов?" + (publicFiles ? " Открытых вложений в подборке · " + publicFiles + "." : " Все вложения закрыты.");
    if (!confirm(message)) return;
    writing = true;
    update();
    const saved = [];
    try {
      for (const {item,data} of batch) {
        if (!active()) return;
        try {
          await call("intake",{...data,publish});
          item.state = "saved";
          item.status.textContent = publish ? "Сохранено для выпуска" : "Черновик сохранён";
          saved.push(item.id);
        } catch (error) {
          item.status.textContent = ({
            duplicate_material:"В библиотеке уже есть такой файл.",
            invalid_intake:"Проверьте название, раздел и форматы полей карточки."
          })[error.code] || failure(error);
          if (error.code === "duplicate_material") item.state = "duplicate";
        }
      }
      feedback.textContent = "Сохранено материалов · " + saved.length + " из " + batch.length + ".";
      if (publish && saved.length) {
        pending = {id:crypto.randomUUID(),materials:saved};
        sessionStorage.setItem(releaseCache,JSON.stringify(pending));
        offerRelease();
      }
    } finally { writing = false; update(); }
  }

  function offerRelease(errorText) {
    release.hidden = false;
    release.replaceChildren(element("h2","Выпуск материалов"));
    const message = element("p",errorText || "Сохранённые карточки готовы к сборке. Проверьте состав выпуска перед запуском.");
    message.setAttribute("role","status");
    const controls = element("div");
    controls.className = "quick-actions";
    const start = button("Проверить состав выпуска",async () => {
      start.disabled = true;
      try {
        if (!pending.digest) {
          const params = new URLSearchParams({materials:pending.materials.join(",")});
          const {preview} = await adminApi("GET",releaseEndpoint + "?" + params);
          if (!active()) return;
          pending.digest = preview.digest;
          const rows = element("ul");
          for (const change of preview.changes) rows.append(element("li",change.after.title + " · " +
            (change.after.access === "private" ? "закрытый файл" : "открытый файл")));
          release.insertBefore(rows,controls);
          start.textContent = "Подтвердить подготовку выпуска";
          message.textContent = "Состав проверен. После сборки и резервного копирования появится действие публикации.";
          return;
        }
        sessionStorage.setItem(releaseCache,JSON.stringify(pending));
        await adminApi("POST",releaseEndpoint,{id:pending.id,digest:pending.digest,materials:pending.materials});
        if (active()) monitorRelease(pending.id);
      } catch (error) {
        message.textContent = error.code === "release_not_configured" ? "Подключение для сборки выпуска пока не настроено." : failure(error);
        if (error.status === 409) { delete pending.digest; offerRelease("Состав изменился. Откройте актуальный предпросмотр."); }
      } finally { start.disabled = false; }
    });
    controls.append(start,button("К истории выпусков",() => releasesPanel()));
    release.append(message,controls);
  }

  function monitorRelease(id) {
    release.hidden = false;
    release.replaceChildren(element("h2","Выпуск материалов"));
    const status = element("p","Ожидает сборки…");
    status.setAttribute("role","status");
    const sync = button("Проверить статус",read);
    const rebuild = button("Собрать выпуск заново",() => {
      clearTimeout(timer);
      pending = {id:crypto.randomUUID(),materials:pending.materials};
      sessionStorage.setItem(releaseCache,JSON.stringify(pending));
      offerRelease();
    });
    rebuild.hidden = true;
    const publish = button("Опубликовать проверенный выпуск",async () => {
      if (!confirm("Опубликовать проверенный выпуск на рабочем сайте?")) return;
      clearTimeout(timer);
      publish.disabled = true;
      sync.disabled = true;
      try {
        await adminApi("POST",releaseEndpoint,{id,promote:true});
        await read();
      } catch (error) {
        status.textContent = error.code === "production_approval_required" ? "Нужно согласование рабочего выпуска."
          : error.code === "release_checks_pending" ? "Ожидаются обязательные проверки выпуска." : failure(error);
      } finally { publish.disabled = false; sync.disabled = false; }
    });
    publish.hidden = true;
    release.append(status,sync,publish,rebuild,button("К истории выпусков",() => releasesPanel()));
    let timer;
    function later(ms) { if (active()) timer = setTimeout(read,ms); }
    async function read() {
      if (!active()) return;
      clearTimeout(timer);
      sync.disabled = true;
      try {
        const data = await adminApi("GET",releaseEndpoint + "?release=" + id);
        if (!active()) return;
        if (data.promotion) {
          try {
            await adminApi("GET",releaseEndpoint + "?verify=" + id);
            status.textContent = "Выпуск опубликован. Версии сайта и API совпадают.";
            sessionStorage.removeItem(releaseCache);
            pending = null;
            update();
          } catch {
            status.textContent = "Проверяем выпуск на сайте и в API…";
            later(12000);
          }
          return;
        }
        if (data.state === "review" && !data.backup?.ready) {
          status.textContent = data.backup ? "Резервная копия · " + data.backup.index + " из " + data.backup.total : "Создаём резервную копию…";
          const backup = await adminApi("POST",releaseEndpoint,{id,backup:true});
          if (backup.ready) status.textContent = "Резервная копия проверена.";
          later(100);
        } else if (data.state === "review") {
          status.textContent = data.promotionEnabled ? "Сборка и резервная копия готовы. Выпуск ожидает подтверждения."
            : "Сборка и резервная копия готовы. Ожидается разрешение на рабочий выпуск.";
          publish.hidden = !data.promotionEnabled;
          if (!data.promotionEnabled) later(15000);
        } else {
          status.textContent = releaseNames[data.state] || "Обновление";
          if (data.state === "failed") rebuild.hidden = false;
          else later(7000);
        }
      } catch (error) { status.textContent = failure(error); }
      finally { sync.disabled = false; }
    }
    read();
  }

  if (owner) {
    try { pending = JSON.parse(sessionStorage.getItem(releaseCache) || "null"); } catch { pending = null; }
    if (pending?.digest) adminApi("GET",releaseEndpoint + "?release=" + pending.id).then(() => {
      if (active()) monitorRelease(pending.id);
    },() => { if (active()) { delete pending.digest; offerRelease(); } });
    else if (pending) offerRelease();
  }
  update();
}
