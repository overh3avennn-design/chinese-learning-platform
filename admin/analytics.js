"use strict";

const reportPeriods = [["today","Сегодня"],["yesterday","Вчера"],["7","7 дней"],["30","30 дней"],["90","90 дней"],["all","Всё время"],["custom","Свой период"]];
const reportMetrics = [["visitors","Уникальные с согласием"],["visits","Посещения"],["views","Просмотры"]];
const sourceNames = {direct:"Прямые переходы",miniapp:"Telegram Mini App",telegram:"Ссылки из Telegram",
  search:"Поисковые системы",social:"Социальные сети",other:"Другие сайты",unknown:"Неизвестный источник"};
const count = n => n == null ? "—" : new Intl.NumberFormat("ru-RU").format(n);
const shortDate = date => { const [,month,day] = date.split("-"); return day + "." + month; };
const fullDate = date => new Intl.DateTimeFormat("ru-RU",{dateStyle:"medium",timeZone:"Europe/Moscow"}).format(new Date(date));

function analysisBlock(target,title) {
  const block = element("section");
  block.className = "analysis-section";
  block.append(element("h2",title));
  target.append(block);
  return block;
}
function analysisNote(target,text) {
  const note = element("p",text);
  note.className = "analysis-note";
  target.append(note);
}
function analysisStats(block,rows) {
  const list = element("div");
  list.className = "analysis-stats";
  for (const [label,value] of rows) {
    const row = element("div");
    row.append(element("span",label),element("strong",value));
    list.append(row);
  }
  block.append(list);
}
function analysisTable(block,label,rows) {
  block.append(element("h3",label));
  if (!rows.length) { analysisNote(block,"За этот период данных нет."); return; }
  const table = element("table");
  const header = table.createTHead().insertRow();
  header.append(element("th","Название"),element("th","Количество"));
  const body = table.createTBody();
  for (const item of rows) {
    const row = body.insertRow();
    row.insertCell().textContent = item.label;
    row.insertCell().textContent = count(item.total);
  }
  block.append(table);
}
function metricGrid(report) {
  const grid = element("div");
  grid.className = "metric-grid";
  for (const [key,label] of [["openings",report.basic && !report.basic.consentRequired ? "Всего открытий" : "Всего открытий с согласием"],["visitors","Уникальные с согласием"],["visits","Посещения сайта"],["views","Просмотры страниц"],["registrations","Новые аккаунты"]]) {
    const cell = element("div");
    cell.className = "metric";
    let value = report.available || key==="registrations" ? report.totals[key] : null;
    if (key==="openings") value = report.basic?.openings ?? (report.available ? report.openings : null);
    cell.append(element("span",label),element("strong",count(value)));
    const prev = report.previous?.[key];
    if (value != null && prev != null) {
      const delta = value-prev;
      const change = prev ? Math.round((delta/prev)*100) : null;
      cell.append(element("small",change==null ? "Ранее: " + count(prev) :
        (change>0 ? "+" : "") + count(change) + "% к пред. периоду"));
    }
    grid.append(cell);
  }
  return grid;
}
function visitsChart(block,series,selection,onChange) {
  const switcher = element("div");
  switcher.className = "chart-switch";
  const plot = element("div");
  for (const [key,label] of reportMetrics) {
    const trigger = button(label,() => show(key));
    trigger.dataset.metric = key;
    switcher.append(trigger);
  }
  function show(key) {
    onChange(key);
    for (const trigger of switcher.children) trigger.setAttribute("aria-pressed",String(trigger.dataset.metric===key));
    const max = Math.max(1,...series.map(row=>row[key]));
    const step = Math.max(1,Math.ceil(max/4));
    const ceiling = step*4;
    const axis = element("div");
    axis.className = "chart-scale";
    for (let i=4;i>=0;i--) axis.append(element("span",count(i*step)));
    const bars = element("div");
    bars.className = "chart-plot";
    bars.setAttribute("aria-label",reportMetrics.find(([id])=>id===key)[1] + " по дням");
    const display = element("p");
    display.className = "analysis-note";
    display.setAttribute("aria-live","polite");
    display.textContent = "Выберите столбец, чтобы посмотреть значение.";
    for (const row of series) {
      const label = shortDate(row.day) + " · " + count(row[key]);
      const bar = button("",() => { display.textContent=label; });
      bar.className = "chart-bar";
      bar.style.height = (row[key]*100/ceiling) + "%";
      bar.title = label;
      bar.setAttribute("aria-label",label);
      bars.append(bar);
    }
    const dates = element("div");
    dates.className = "chart-dates";
    const marks = [...new Set([0,Math.floor((series.length-1)/2),series.length-1])];
    for (const index of marks) dates.append(element("span",shortDate(series[index].day)));
    const plotFrame = element("div");
    plotFrame.className = "chart-wrap";
    plotFrame.append(axis,bars,dates);
    plot.replaceChildren(plotFrame,display);
  }
  block.append(switcher,plot);
  show(selection);
}

function showAnalytics(target,data,selection,onMetric) {
  target.append(metricGrid(data));
  analysisNote(target,"Открытие — загрузка без внутреннего источника перехода. Повторный вход и скрытый источник могут увеличить счётчик. Просмотр — загрузка страницы, включая переходы и обновления.");
  analysisNote(target,data.basic?.consentRequired ?
    "Открытия и браузеры за сутки учитываются с согласия. Расширенные показатели не прибавляются к общему счётчику." : data.basic ? "Открытия по общему счётчику. Расширенные показатели включают только согласившихся. Группы не суммируются." :
    "Общий счётчик выключен. Открытия и просмотры учитываются только с согласием. Новые аккаунты считаются отдельно по дате создания сохранившихся учётных записей.");
  if (data.basic) {
    const basic = analysisBlock(target,"Общая статистика · до 90 дней");
    analysisStats(basic,[["Просмотры страниц",count(data.basic.views)]]);
    const daily = element("table");
    const header = daily.createTHead().insertRow();
    header.append(element("th","День · МСК"),element("th","Открытия"),element("th","Уникальные браузеры"));
    const body = daily.createTBody();
    for (const day of data.basic.series) {
      const row = body.insertRow();
      row.insertCell().textContent = day.day;
      row.insertCell().textContent = count(day.openings);
      row.insertCell().textContent = count(day.browsers);
    }
    basic.append(daily);
    analysisNote(basic,"Уникальные браузеры — оценка за календарный день по Москве. Повторные открытия в одном профиле учитываются один раз. Разные устройства, очистка хранилища и блокировки влияют на точность. Прочерк означает отсутствие измерения. По дням браузеры не суммируются.");
    analysisTable(basic,"Просмотры по дням",data.basic.series.map(r=>({label:r.day,total:r.views})));
    analysisTable(basic,"Просмотры по разделам",data.basic.sections);
  }
  if (data.tooMany) { analysisNote(target,"Для этого периода слишком много событий. Выберите более короткий период."); return; }
  const traffic = analysisBlock(target,"Посещаемость с согласием");
  if (data.available && data.series.length) visitsChart(traffic,data.series,selection,onMetric);
  else analysisNote(traffic,"За этот период статистики посещений пока нет.");
  if (data.started) analysisNote(traffic,"Доступные данные с " + fullDate(data.started) + (data.partial ? ". Выбранный период покрыт частично." : "."));
  else analysisNote(traffic,"Дата начала появится после первого просмотра с согласием на сбор статистики.");
  if (data.range.start===0) analysisNote(traffic,"Период включает всю доступную историю. События посещений хранятся до 90 дней.");

  const a = data.audience;
  const audience = analysisBlock(target,"Аудитория");
  if (data.available) {
    const average = a.average==null ? "—" : Math.floor(a.average/60) + " мин " + a.average%60 + " с";
    analysisStats(audience,[["Гости без входа",count(a.guests)],["Зарегистрированные · с входом",count(a.entered)],
      ["Новые посетители",count(a.fresh)],["Вернувшиеся посетители",count(a.returning)],
      ["Активные за день",count(a.day)],["Активные за неделю",count(a.week)],["Активные за месяц",count(a.month)],
      ["Средняя продолжительность",average]]);
  } else analysisNote(audience,"Данные об аудитории появятся после первых посещений с согласием на сбор статистики.");
  analysisNote(audience,"Оценка по браузерам с согласием. Вошедший хотя бы один раз за период считается только во второй группе. Активность за день, неделю и месяц считается внутри выбранного периода.");

  analysisNote(audience,"Новый браузер впервые получил код за период, вернувшийся уже имел его. Очистка данных и разные устройства влияют на точность. У гостя может быть аккаунт. Служебные сеансы, известные роботы и сигналы DNT/GPC исключаются.");
  analysisNote(audience,"Посещение разделяется после 30 минут без событий. Длительность — между первым и последним событием в периоде, одиночный просмотр даёт 0 секунд. Онлайн — браузеры с событиями за последние 5 минут.");
  const sources = analysisBlock(target,"Откуда приходят посетители");
  const sum = data.sources.reduce((n,source)=>n+source.total,0);
  if (!data.available || !sum) analysisNote(sources,"В выбранном периоде источники переходов пока не определены.");
  else for (const source of data.sources) {
    const row = element("div");
    row.className = "source-row";
    const name = sourceNames[source.key];
    const bar = element("progress");
    bar.max = sum;
    bar.value = source.total;
    bar.setAttribute("aria-label",name);
    row.append(element("span",name),bar,element("span",count(source.total)+" · "+count(Math.round(100*source.total/sum))+"%"));
    sources.append(row);
  }

  analysisTable(sources,"Измеряемые ссылки",data.links.map(row=>({...row,label:row.label==="telegram-bot"?"Кнопка бота Telegram":row.label})));

  const telegram = analysisBlock(target,"Telegram");
  const t = data.telegram;
  analysisStats(telegram,[["Запуски бота",data.telegramConfigured ? count(t.starts) : "—"],
    ["Открытия приложения",count(data.available ? t.opens : null)],["Переходы по ссылкам",count(data.available ? t.links : null)],
    ["Уникальные посетители Mini App",count(data.available ? t.visitors : null)]]);
  analysisNote(telegram,data.telegramConfigured ? "Открытия, переходы и посетители учитываются при согласии на сбор статистики." :
    "Сбор запусков бота пока не подключён. Другие показатели учитываются при согласии на сбор статистики.");

  const usage = analysisBlock(target,"Популярность платформы");
  analysisTable(usage,"Действия",data.available ? [["open_file","Открытия файлов"],["download_click","Нажатия на скачивание"],
    ["delivery","Подтверждённая выдача закрытых файлов"],["dictionary","Поиски в словаре"],
    ["cards","Ответы в карточках"],["ai","Ответы AI-помощника"]].map(([key,label])=>({label,total:data.actions[key] || 0})) : []);
  analysisNote(usage,"Подтверждённая выдача учитывается для закрытых файлов через сервер. Для публичных файлов считаются нажатия.");
  analysisTable(usage,"Просмотры по разделам",data.sections || []);
  analysisTable(usage,"Популярные страницы",data.pages);
  analysisTable(usage,"Популярные учебные материалы",data.materials);
}

function analytics() {
  const view = ++generation;
  workspace.replaceChildren();
  statusLine.textContent = "";
  const toolbar = element("div");
  toolbar.className = "analytics-toolbar";
  const live = element("div");
  live.className = "analytics-live";
  const active = element("strong","—");
  live.append(active,element("span","Сейчас онлайн · 5 минут"));
  live.title = "Оценка по недавним событиям браузеров, разрешивших сбор статистики.";
  const form = element("form");
  const period = field(form,"Период",choice(reportPeriods,"7"));
  const from = field(form,"С",element("input"));
  const to = field(form,"По",element("input"));
  from.type = to.type = "date";
  const submit = element("button","Применить");
  form.append(submit);
  toolbar.append(live,form);
  const target = element("div");
  workspace.append(toolbar,target);
  let request = 0, selection = "visitors", observed = false;
  const timer = setInterval(async () => {
    if (view!==generation) { clearInterval(timer); return; }
    if (document.hidden) return;
    try {
      const data = await adminApi("GET","/admin/v1/analytics/now");
      if (view===generation) active.textContent = count(observed || data.total>0 ? data.total : null);
    } catch { if (view===generation) active.textContent = "—"; }
  },60000);
  async function load() {
    const seq = ++request;
    target.replaceChildren();
    statusLine.textContent = "Загружаем статистику…";
    try {
      const params = new URLSearchParams({period:period.value});
      if (period.value==="custom") { params.set("from",from.value); params.set("to",to.value); }
      const data = await adminApi("GET","/admin/v1/analytics?" + params);
      if (view!==generation || seq!==request) return;
      statusLine.textContent = "";
      observed = Boolean(data.started);
      active.textContent = count(observed || data.now>0 ? data.now : null);
      showAnalytics(target,data,selection,key => { selection=key; });
    } catch (e) {
      if (view===generation && seq===request) statusLine.textContent = e.code==="invalid_range" ?
        "Проверьте даты начала и окончания." : failure(e);
    }
  }
  function changePeriod() {
    const custom = period.value==="custom";
    for (const input of [from,to]) { input.parentNode.hidden = !custom; input.required=custom; }
    submit.hidden = !custom;
    if (!custom) load();
    else {
      ++request;
      target.replaceChildren();
      statusLine.textContent = "Выберите даты начала и окончания периода.";
    }
  }
  form.onsubmit = e => { e.preventDefault(); load(); };
  period.onchange = changePeriod;
  changePeriod();
}
