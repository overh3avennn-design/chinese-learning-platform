// Run from the repository root with the same Playwright setup as test_privacy.cjs.
const {chromium} = require("playwright");
const assert = require("node:assert/strict");
const path = require("node:path");
const base = new URL("https://local.test/chinese-learning-platform/");

async function check(browser) {
  const page = await browser.newPage({viewport:{width:320,height:800}});
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.setDefaultTimeout(5000);
  let holdFonts = true;
  let catalog = "normal";
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    if (holdFonts && url.hostname === "fonts.googleapis.com") return;
    if (url.hostname === "functions.yandexcloud.net") {
      const endpoint = url.searchParams.get("r");
      if (endpoint === "/public") return route.abort();
      const json = endpoint === "/admin/v1/session" ? {role:"administrator"} :
        endpoint === "/admin/v1/settings" ? {value:{announcement:"你好"}} : {};
      return route.fulfill({headers:{"access-control-allow-origin":"*"},json});
    }
    if (!url.href.startsWith(base.href)) return route.abort();
    const file = decodeURIComponent(url.pathname.slice(base.pathname.length));
    assert(path.resolve(file).startsWith(process.cwd()+path.sep));
    if (file === "data/library-search.json" || file === "data/films.json") {
      if (catalog === "pending") return;
      if (catalog === "empty") return route.fulfill({json:[]});
    }
    return route.fulfill({path:file});
  });
  const visit = file => page.goto(base.href + file, {waitUntil:"domcontentloaded"});
  const fits = async () => assert(await page.evaluate(() =>
    document.documentElement.scrollWidth <= innerWidth &&
    [...document.querySelectorAll("h1,.levels__text,.row__tags")].every(e => e.scrollWidth <= e.clientWidth+1)
  ), page.url());
  await visit("index.html");
  await page.locator("main").waitFor();
  holdFonts = false;
  for (const file of ["library/index.html","library/additional/resources.html",
    "library/textbooks/practical-course.html","library/textbooks/koshkin-elementary-grammar.html",
    "dictionary/index.html","library/search.html","admin/index.html"]) {
    await visit(file);
    for (const width of [320,390,768,1024,1440,1920]) {
      await page.setViewportSize({width,height:800});
      await fits();
    }
  }
  await page.setViewportSize({width:320,height:800});
  await visit("flashcards/index.html");
  await page.locator("[data-deck-status]",{hasText:"Не удалось"}).waitFor();
  await visit("flashcards/index.html#new-deck");
  await page.reload();
  await page.locator('[data-view="deck-edit"]').waitFor();
  await visit("dictionary/index.html");
  await page.evaluate(() => DictionaryCardDialog.open(document.querySelector("#dict-q"),
    {hanzi:"水",pinyin:"shuǐ",translation:"вода"}));
  await page.locator("dialog[open]").waitFor();
  await fits();
  await visit("assistant/index.html");
  await page.locator("[data-history-toggle]").click();
  await page.locator("[data-history-guest]").waitFor();
  await fits();

  for (catalog of ["empty","pending"]) {
    for (const [file, selector, empty] of [
      ["library/search.html","#search-status","Ничего не найдено"],
      ["library/culture/films.html",".film-status","пока нет видео"]
    ]) {
      await visit(file);
      await page.locator(selector,{hasText:catalog === "empty" ? empty : "Не удалось"}).waitFor({timeout:20000});
    }
  }

  await page.evaluate(() => localStorage.setItem("account", JSON.stringify({
    token:"local-test",expiresAt:Date.now()+600000,user:{id:"local",name:"Тест",publisher:false}
  })));
  await visit("admin/index.html");
  await page.locator("#menu-toggle").click();
  await page.getByRole("button",{name:"Настройки",exact:true}).click();
  await page.locator("#workspace textarea").waitFor();
  await fits();
  await page.locator(".account__button").click();
  await page.locator(".account__panel").waitFor();
  await fits();
  assert.deepEqual(errors,[]);
}

(async () => {
  const browser = await chromium.launch({executablePath:process.env.CHROME});
  try { await check(browser); console.log("Frontend layout OK"); }
  finally { await browser.close(); }
})();
