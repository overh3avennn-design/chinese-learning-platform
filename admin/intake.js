"use strict";

const intakeLabels = {
  csca:"CSCA",
  additional:"Дополнительные материалы", books:"Книги", "business-chinese":"Бизнес-китайский", culture:"Культура", grammar:"Грамматика", hsk:"HSK",
  characters:"Иероглифы", vocabulary:"Лексика", materials:"Материалы к занятиям", journals:"Журналы",
  textbooks:"Учебники", presentations:"Презентации", practice:"Практика", speaking:"Говорение",
  dialogues:"Диалоги и разговоры", listening:"Аудирование", writing:"Письменные упражнения",
  "advanced-phonetics":"Продвинутая фонетика", "grammar-reference":"Справочник по грамматике",
  "advanced-characters":"Продвинутая иероглифика", pinyin:"Пиньинь", calligraphy:"Каллиграфия",
  reading:"Чтение", phonetics:"Фонетика", films:"Фильмы", "gorelov-grammar":"Грамматика Горелова",
  "hanyu-jiaocheng":"Ханьюй цзяочэн", "koshkin-elementary-grammar":"Грамматика Кошкина",
  "kurdyumov-theoretical-grammar":"Грамматика Курдюмова", "practical-course":"Практический курс",
  rukodelnikova:"Учебники Рукодельниковой", "time-to-learn-chinese":"Время учить китайский",
  "spoken-chinese":"Разговорный китайский", "hsk-7-9":"HSK 7–9"
};
const bookTypes = [["","Определить автоматически"],["textbook","Учебник"],["workbook","Рабочая тетрадь"],["other","Другой материал"]];
const coverLabels = ["Бамбук","Слива","Фонарь","Веер"];
const accessChoices = [
  ["private","Закрытый файл · по индивидуальному доступу"],["public","Открытый файл · для всех"]
];
const releaseEndpoint = "/admin/v1/releases";
const labelFor = key => intakeLabels[key] || key.replace(/^hsk-(\d)$/, "HSK $1");

function replaceChoices(select,options,value) {
  select.replaceChildren(...options.map(([key,label]) => new Option(label,key)));
  select.value = value;
}

function intakePanel() {
  sectionTitle.textContent = "Загрузка материалов";
  return panel("Выберите файлы, проверьте карточки и подготовьте выпуск.", "library/intake", intakeQueue);
}

function registerCscaLabels(csca) {
  if (csca) {
    for (const [key,[title]] of Object.entries(csca.subjects)) {
      intakeLabels[key] = title;
      for (const [group,label] of Object.entries(csca.groups))
        intakeLabels["csca/" + key + "#" + group] = "CSCA → " + title + " → " + label;
    }
  }
}

function intakeQueue(settings) {
  const account = Account.user()?.id;
  const owner = adminRole === "owner";
  const limits = settings.limits || {documentMiB:256,videoMiB:1024,files:20};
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
  drop.append(element("p","PDF, DOCX, PPTX, JPG и PNG до " + limits.documentMiB + " МиБ. MP4 до " + limits.videoMiB +
    " МиБ. Файлов за выпуск — до " + limits.files + "."));
  if (owner) drop.append(element("p","Режим владельца · PDF с метаданными C2PA поддерживаются."));
  const notice = element("p","Вложение по умолчанию закрыто. Название, описание и обложка опубликованной карточки видны в библиотеке.");
  const actions = element("div");
  actions.className = "quick-actions";
  registerCscaLabels(settings.csca);
  const categoryChoices = Object.keys(settings.categories).map(key => [key,labelFor(key)]);
  const selected = () => items.filter(item => item.state === "ready" && item.selected.checked);
  const markAll = button("Выбрать готовые",() => {
    const available = items.filter(item => item.state === "ready");
    const checked = available.some(item => !item.selected.checked);
    available.forEach(item => { item.selected.checked = checked; });
    update();
  });
  const primary = button(owner ? "Опубликовать" : "Сохранить черновики",saveSelected);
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
    replaceChoices(bulkSub,[["","Оставить как есть"],...(settings.categories[bulkCategory.value] || [])
      .map(value => [value,labelFor(value)])],"");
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
  let throttledUntil = 0;
  const active = () => container.isConnected && Account.user()?.id === account;

  function tags(value) {
    return value.split(",").map(tag => tag.trim()).filter(Boolean);
  }
  function update() {
    const any = selected().length > 0;
    file.disabled = writing;
    if (autoAnalyze) autoAnalyze.disabled = writing;
    primary.disabled = writing || !any;
    if (draft) draft.disabled = writing || !any;
    markAll.disabled = writing || !items.some(item => item.state === "ready");
    applyBulk.disabled = writing || !any;
    if (external) external.disabled = writing || !selected().some(item => item.hasText);
    for (const item of items) {
      item.selected.disabled = writing || item.state !== "ready";
      item.retry.hidden = !["error","scan-wait"].includes(item.state);
      item.retry.disabled = writing;
      item.remove.disabled = writing || item.state === "busy";
      if (item.inputs) item.form.disabled = writing || item.state !== "ready";
    }
  }

  function setLocations(item, subcategory, placement) {
    const inputs = item.inputs;
    const csca = inputs.category.value === "csca";
    for (const [input,label] of [[inputs.category,csca ? "Раздел" : "Категория"],
      [inputs.subcategory,csca ? "Предмет" : "Подкатегория"],
      [inputs.placement,csca ? "Категория" : "Раздел библиотеки"]]) {
      input.parentElement.firstChild.textContent = label + " ";
      input.setAttribute("aria-label",label);
    }
    const subs = settings.categories[inputs.category.value].filter(sub => sub !== "films" || item.format === "mp4");
    replaceChoices(inputs.subcategory,subs.map(v => [v,labelFor(v)]),subs.includes(subcategory) ? subcategory : subs[0]);
    setPlacements(item,placement);
  }

  function setPlacements(item, placement) {
    const inputs = item.inputs;
    const sections = settings.sections[inputs.category.value + "/" + inputs.subcategory.value] || [];
    const levels = [...inputs.levels.selectedOptions].map(o => o.value);
    const standards = [...inputs.standards.selectedOptions].map(o => o.value);
    const matched = sections.find(path => levels.some(level => path.startsWith(level + "/")) &&
      standards.some(standard => path.includes("/" + standard + "/")));
    replaceChoices(inputs.placement,sections.map(path => [path,inputs.category.value === "csca"
      ? settings.csca.groups[path.split("#")[1]] : sectionName(path)]),
      sections.includes(placement) ? placement : matched || sections[0]);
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
    if (f.placement.value) text.append(element("p","Библиотека → " + sectionName(f.placement.value)));
    if (f.category.value === "journals" && item.format === "pdf") {
      text.append(element("p","Для оформления журнала сохраните черновик и добавьте обложку JPG или PNG в редакторе материала."));
    }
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
    if (item.format === "pdf") inputs.bookType = field(form,"Тип издания",choice(bookTypes,""));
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
      if (inputs.category.value !== "csca" && ["levels","standards"].includes(key) && !item.edited.has("placement")) setPlacements(item);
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
    if (["rejected","scan_error"].includes(result.state)) {
      item.state = "error";
      item.scanning = false;
      item.status.textContent = ({
        scanner_unavailable:"Хранилище временно недоступно. Повторите проверку.",
        source_missing:"Срок хранения файла истёк. Загрузите файл заново.",
        pdf_attachment:"В PDF есть вложенные файлы. Экспортируйте копию без вложений и загрузите её заново.",
        pdf_active:"PDF содержит сценарии или активные действия. Загрузите копию без них.",
        pdf_structure:"Не удалось разобрать структуру PDF. Экспортируйте документ в новый PDF и загрузите его заново.",
        pdf_pages:"PDF защищён паролем, пуст или содержит более 4000 страниц.",
        office_active:"Документ содержит макросы или встроенные объекты.",
        office_external:"В документе есть внешние подключения.",
        office_expansion:"Превышен предел распаковки документа.",
        part_changed:"Файл изменился при загрузке. Загрузите его заново."
      })[result.reason] || "Файл не прошёл проверку формата и безопасности. Проверьте, что он открывается без пароля.";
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
          upload_size_limit:"Размер превышает текущий лимит загрузки.",
          file_check_failed:"Содержимое не соответствует формату файла.",
          scanner_unconfigured:"Сканер пока не подключён.",
          scanner_dispatch_unconfirmed:"Не удалось подтвердить запуск сканера. Проверьте статус ещё раз."
        })[error.code] || "Обработка прервалась. Можно повторить с того же места.";
        if (error.code === "scanner_dispatch_unconfirmed") item.scanning = true;
      }).finally(() => { running--; update(); pump(); });
    }
    update();
  }

  function add(files,recovered) {
    if (writing) return;
    let accepted = 0;
    let rejected = 0;
    for (const upload of files) {
      const format = upload.name.split(".").pop().toLowerCase();
      const max = (format === "mp4" ? limits.videoMiB : limits.documentMiB) * 1024 ** 2;
      if (items.length >= limits.files || !acceptedUploadTypes.split(",").includes("." + format) || !upload.size || upload.size > max) {
        rejected++;
        continue;
      }
      const key = uploadCache(account,upload);
      if (items.some(item => item.key === key && item.file === upload)) { rejected++; continue; }
      const id = recovered?.id || (items.some(item => item.key === key) ? crypto.randomUUID() : sessionStorage.getItem(key) || crypto.randomUUID());
      sessionStorage.setItem(key,id);
      const item = {id,key,file:upload,format,state:"queued",received:Boolean(recovered),edited:new Set(),useAI:!recovered && Boolean(autoAnalyze?.checked)};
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
    const message = (publish ? "Опубликовать" : "Сохранить черновики") + " для " + batch.length +
      " материалов?" + (publicFiles ? " Открытых вложений в подборке · " + publicFiles + "." : " Все вложения закрыты.");
    if (publicFiles && publish && !confirm(message)) return;
    feedback.textContent = "Сохраняем карточки…";
    writing = true;
    update();
    const saved = [];
    try {
      for (const {item,data} of batch) {
        if (!active()) return;
        try {
          const {revision} = await call("intake",{...data,publish});
          item.state = "saved";
          item.status.textContent = publish ? "Сохранено для выпуска" : "Черновик сохранён";
          saved.push({id:item.id,revision,title:data.fields.title,section:data.placement,access:data.access});
        } catch (error) {
          item.status.textContent = ({
            duplicate_material:"В библиотеке уже есть такой файл.",
            invalid_intake:"Проверьте название, раздел и форматы полей карточки."
          })[error.code] || failure(error);
          if (error.code === "duplicate_material") item.state = "duplicate";
        }
      }
      feedback.textContent = "Сохранено материалов · " + saved.length + " из " + batch.length + ".";
      if (publish && saved.length === batch.length) {
        release.hidden = false;
        const done = await publishMaterials(saved,release);
        for (const {item} of batch) {
          item.status.textContent = done ? "Опубликовано" : "Черновик в библиотеке · ход выпуска ниже";
        }
      } else if (publish && saved.length) {
        feedback.textContent += " Выпуск не запущен. Сохранённые карточки доступны в библиотеке.";
      }
    } finally { writing = false; update(); }
  }

  if (settings.recent?.length) {
    const recent = detailsBlock("Ранее загруженные файлы без карточек");
    const states = {verified:"Проверен",rejected:"Отклонён",scanning:"Проверяется",quarantined:"Ожидает проверки",scan_error:"Ошибка проверки"};
    for (const row of settings.recent) {
      const name = row.id.slice(0,8) + "." + row.format;
      const resume = button(["rejected","scan_error"].includes(row.state) ? "Проверить заново" : "Продолжить",() => {
        if (writing) return;
        if (items.length >= limits.files || row.size > (row.format === "mp4" ? limits.videoMiB : limits.documentMiB)*1024**2) {
          feedback.textContent = "Проверьте размер файла и число материалов в очереди. Лимиты доступны в настройках.";
          return;
        }
        resume.disabled = true;
        add([{name,size:row.size}],row);
      });
      const line = element("p",name + " · " + row.size.toLocaleString("ru") + " байт · " + states[row.state] + " ");
      line.append(resume);
      recent.append(line);
    }
    drop.after(recent);
  }
  update();
}

function sectionName(section) {
  if (intakeLabels[section] && section.startsWith("csca/")) return intakeLabels[section];
  if (section === "films") return "Культура → Фильмы";
  return section.replace(/^library\//,"").replace(/\/index\.html|\.html/,"")
    .replace("#","/раздел ").split("/").map(labelFor).join(" → ");
}

function materialLink(item) {
  const section = item.section;
  const path = section === "films" ? "library/culture/films.html" :
    section.startsWith("library/") ? section.split("#")[0] : "library/" + section.split("#")[0] + ".html";
  const link = element("a",item.title + " · " + sectionName(section));
  link.href = "../" + path + "#material-" + encodeURIComponent(item.id);
  link.target = "_blank";
  link.rel = "noopener";
  return link;
}

const releaseErrors = {
  upload_count_limit:"Слишком много новых файлов для одного выпуска. Уменьшите подборку или измените лимит.",
  upload_size_limit:"Размер файла превышает установленный лимит.",
  invalid_intake:"Проверьте файл и раздел карточки в библиотеке.",
  release_selection_changed:"Карточка изменилась. Откройте её в библиотеке, проверьте и сохраните заново.",
  release_changed:"Версия выпуска устарела. Обновите библиотеку и повторите публикацию.",
  catalog_changed:"Каталог изменился. Сохраните карточку заново.",
  release_not_configured:"Не настроен GitHub App для выпуска.",
  github_permission_denied:"GitHub запретил операцию. Проверьте права приложения и защиту ветки.",
  github_auth_failed:"GitHub отклонил авторизацию приложения.",
  github_resource_missing:"GitHub не нашёл репозиторий или workflow выпуска.",
  github_request_invalid:"GitHub отклонил параметры запуска или обновление ветки.",
  github_unavailable:"GitHub не ответил вовремя. Сверьте историю выпусков.",
  release_failed:"Сборка не завершена. Проверьте журнал Actions и повторите публикацию из библиотеки.",
  live_base_unverified:"Версии сайта, API и main пока не совпадают.",
  production_approval_required:"Публикация отключена в настройках production.",
  backup_manifest_failed:"Не удалось записать резервную копию выпуска в закрытое хранилище.",
  backup_unconfigured:"Не настроен доступ к резервному хранилищу.",
  release_timeout:"Истекло время ожидания. Откройте «Публикации», чтобы продолжить проверку.",
  public_copy_failed:"Не удалось скопировать проверенный файл в публичное хранилище."
};

async function publishMaterials(items,box,resumeId) {
  const account = Account.user()?.id;
  const active = () => box.isConnected && account === Account.user()?.id;
  const id = resumeId || crypto.randomUUID();
  const materials = items.map(item => item.id);
  const status = element("p","Проверяем карточки и разделы…");
  status.setAttribute("role","status");
  box.replaceChildren(status);
  box.scrollIntoView({block:"nearest"});
  const post = data => adminApi("POST",releaseEndpoint,{id,...data});
  try {
    if (!resumeId) {
      const {preview} = await adminApi("GET",releaseEndpoint + "?" + new URLSearchParams({materials:materials.join(",")}));
      if (!active()) return false;
      if (preview.changes.length !== items.length || !items.every(item => preview.changes.some(c =>
        c.id === item.id && c.revision === item.revision && c.after.access === item.access &&
        c.after.placements[0]?.section === item.section && c.after.title === item.title)))
        throw {code:"release_selection_changed"};
      status.textContent = "Запускаем сборку GitHub Actions…";
      await post({digest:preview.digest,materials});
    }
    const deadline = Date.now() + 15 * 60000;
    let linked = false;
    while (active() && Date.now() < deadline) {
      const data = await adminApi("GET",releaseEndpoint + "?release=" + id);
      if (!active()) return false;
      if (!linked && /^\d+$/.test(data.run)) {
        const link = element("a","Журнал сборки");
        link.href = "https://github.com/overh3avennn-design/chinese-learning-platform/actions/runs/" + data.run;
        link.target = "_blank";
        link.rel = "noopener";
        box.append(link);
        linked = true;
      }
      if (data.state === "failed") throw {code:"release_failed"};
      if (data.promotion || data.state === "published") {
        status.textContent = "Выкладка API и Pages. Подтвердите запуск chineasy-production в GitHub Actions, если он ожидает согласования.";
        try {
          await adminApi("GET",releaseEndpoint + "?verify=" + id);
          status.textContent = "Опубликовано в библиотеке";
          for (const item of items) {
            const row = element("p");
            row.append(materialLink(item));
            box.append(row);
          }
          return true;
        } catch (error) {
          if (error.code !== "live_base_unverified") throw error;
        }
      } else if (data.state === "review") {
        if (!data.promotionEnabled) throw {code:"production_approval_required"};
        if (!data.backup?.ready) {
          status.textContent = "Резервная копия · " + (data.backup ? data.backup.index + " из " + data.backup.total : "создание");
          await post({backup:true});
          continue;
        }
        status.textContent = "Проверяем сборку и передаём выпуск на выкладку…";
        try { await post({promote:true}); }
        catch (error) { if (error.code !== "release_checks_pending") throw error; }
      } else status.textContent = releaseNames[data.state] || "Ожидаем GitHub Actions…";
      await pauseUpload(data.promotion ? 10000 : 4000);
    }
    throw {code:"release_timeout"};
  } catch (error) {
    status.textContent = releaseErrors[error.code] || failure(error) + (error.code ? " · " + error.code : "");
    box.append(button("История выпусков",() => releasesPanel()));
    return false;
  }
}
