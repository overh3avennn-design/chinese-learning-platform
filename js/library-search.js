(() => {
  "use strict";
  const form = document.getElementById("material-search");
  const fields = form.elements;
  const back = document.getElementById("search-back");
  const root = new URL("../", location.href);
  if (document.referrer.startsWith(root.href) && new URL(document.referrer).pathname !== location.pathname) {
    // Restore the original scroll position and fragment in the same tab.
    back.href = document.referrer;
    back.addEventListener("click", event => {
      if (history.length <= 1 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      history.back();
    });
  }

  document.querySelector(".site-header__search")?.addEventListener("click", event => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    fields.query.focus();
  });

  const status = document.getElementById("search-status");
  const list = document.getElementById("search-results");
  const more = document.getElementById("search-more");
  const categories = {
    hsk: "HSK", grammar: "Грамматика", textbooks: "Учебники", journals: "Журналы",
    practice: "Практика", culture: "Культура", additional: "Дополнительно"
  };
  const labels = {
    levels: value => value.toUpperCase().replace("-", " ").replace("-", "–"),
    standards: value => "HSK " + value,
    category: value => categories[value] || value,
    format: value => value === "web" ? "Сайт" : value.toUpperCase()
  };
  let index = [];
  let matches = [];

  function normalize(value) {
    return value.toLowerCase().normalize("NFKC").replace(/ё/g, "е")
      .replace(/ü|ǖ|ǘ|ǚ|ǜ|u:/g, "v")
      .normalize("NFD").replace(/[\u0300-\u0304\u030c]/g, "").normalize("NFC")
      .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  }

  function prepare(row) {
    const title = normalize(row.title);
    const text = normalize([row.title, row.description, row.author, row.terms,
      labels.category(row.category), ...row.levels.map(labels.levels)].join(" "));
    return { ...row, titleKey: title.replaceAll(" ", ""), text, compact: text.replaceAll(" ", ""),
      format: row.targets.map(target => target.format) };
  }

  function element(tag, style, text) {
    const node = document.createElement(tag);
    node.className = style;
    node.textContent = text;
    return node;
  }

  function result(row, number) {
    const item = element("li", "row", "");
    const body = element("div", "row__body", "");
    const tags = element("div", "row__tags", "");
    for (const target of row.targets) {
      if (fields.format.value && target.format !== fields.format.value) continue;
      const format = labels.format(target.format);
      const title = row.title + (row.targets.length > 1 ? " · " + format : "");
      const link = element(target.ref ? "button" : "a", "row__title", title);
      if (target.ref) {
        link.type = "button";
        link.dataset.libraryFile = target.ref;
      } else {
        link.href = target.url;
        link.target = "_blank";
        link.rel = "noopener";
      }
      body.append(link);
      tags.append(element("span", "tag", target.ref ? format + " · По доступу" : format));
    }
    const meta = [row.author, labels.category(row.category), ...row.levels.map(labels.levels),
      row.standards.join(" / ")].filter(Boolean).join(" · ");
    body.append(element("span", "row__text", meta));
    if (row.description) body.append(element("span", "row__text", row.description));
    item.append(element("span", "row__num", String(number).padStart(2, "0")), body, tags);
    return item;
  }

  function showNext() {
    const start = list.childElementCount;
    matches.slice(start, start + 25).forEach((row, i) => list.append(result(row, start + i + 1)));
    more.hidden = list.childElementCount >= matches.length;
  }

  function search() {
    const query = normalize(fields.query.value);
    const phrase = query.replaceAll(" ", "");
    // Tone numbers are optional in pinyin. Preserve digits in HSK levels and filenames.
    const phonetic = query.replace(/([a-z])[1-5](?=[a-z ]|$)/g, "$1");
    const toneFree = phonetic !== query && !query.startsWith("hsk") ? phonetic.replaceAll(" ", "") : "";
    const words = query.split(" ");
    const filters = Object.keys(labels).filter(key => fields[key].value);
    matches = index.filter(row => {
      if (!filters.every(key => key === "category" ? row.category === fields[key].value :
        row[key].includes(fields[key].value))) return false;
      return row.compact.includes(phrase) || words.every(word => row.text.includes(word)) ||
        (toneFree && row.compact.includes(toneFree));
    });
    if (phrase) {
      const score = row => row.titleKey === phrase ? 3 : row.titleKey.includes(phrase) ? 2 :
        row.compact.includes(phrase) ? 1 : 0;
      matches.sort((a, b) => score(b) - score(a));
    }
    status.textContent = matches.length ? "Найдено материалов: " + matches.length :
      "Ничего не найдено. Измените запрос или фильтры.";
    list.replaceChildren();
    list.hidden = !matches.length;
    showNext();
  }

  async function load() {
    try {
      const response = await fetch("../data/library-search.json", { cache: "no-cache" });
      if (!response.ok) throw new Error("Index unavailable");
      index = (await response.json()).map(prepare);
      for (const [key, label] of Object.entries(labels)) {
        const values = new Set(index.flatMap(row => row[key]));
        for (const value of [...values].sort()) fields[key].add(new Option(label(value), value));
      }
      form.addEventListener("input", event => { if (!event.isComposing) search(); });
      fields.query.addEventListener("compositionend", search);
      form.addEventListener("reset", () => {
        fields.query.focus();
        setTimeout(search, 0);
      });
      more.addEventListener("click", showNext);
      search();
    } catch {
      status.textContent = "Не удалось загрузить материалы. Обновите страницу.";
    }
  }

  form.addEventListener("submit", event => event.preventDefault());
  load();
})();
