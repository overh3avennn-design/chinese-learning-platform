// Run from the repository root with Playwright available. All network requests are intercepted.
const {chromium} = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const audience = require("../backend/src/audience");
const base = "https://local.test/chinese-learning-platform/";
const key = "chineasy-analytics-consent";
const wait = p => p.waitForSelector(".privacy-banner",{state:"attached"});
async function test(browser,width) {
  const context = await browser.newContext({viewport:{width,height:width===390?844:900},serviceWorkers:"block"});
  const errors = [], events = [], external = [], withdrawals = [];
  let basic = false;
  const now = Date.now();
  const report = audience.aggregate([{kind:"aud_page",subject:"test",recorded:new Date(now-2000).toISOString(),
    material:JSON.stringify({visit:"v",first:true,opening:true,path:"/",source:"direct"})}],
    audience.period({period:"7"},now),{registrations:2,previous:1},now,new Date(now-2000).toISOString());
  report.basic = {openings:40,views:45,sections:[],series:[{day:"2026-12-21",openings:40,browsers:2,views:45}]};
  context.on("page",p=>p.on("pageerror",err=>errors.push(err.message)));
  await context.route("**/*",route=>{
    const req = route.request(), url = new URL(req.url());
    if (req.url().startsWith(base)) {
      let file = decodeURIComponent(url.pathname.slice(new URL(base).pathname.length));
      if (!file || file.endsWith("/")) file += "index.html";
      if (!path.resolve(file).startsWith(process.cwd()+path.sep) || !fs.existsSync(file)) return route.abort();
      return route.fulfill({path:file});
    }
    if (url.hostname === "functions.yandexcloud.net") {
      const r = url.searchParams.get("r");
      if (r==="/privacy/withdraw") withdrawals.push(req.postDataJSON());
      if (r?.startsWith("/activity")) events.push({r,body:req.postDataJSON(),headers:req.headers()});
      return route.fulfill({headers:{"access-control-allow-origin":"*"},json:
        r==="/platform/settings" ? {basicAnalytics:basic} : r==="/admin/v1/analytics" ? report :
        r==="/admin/v1/session" ? {role:"observer"} : {items:[],folders:[],decks:[]}});
    }
    external.push(url.hostname);
    return route.abort();
  });
  const p = await context.newPage();
  p.setDefaultTimeout(4500);
  const checkWidth = async()=>assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),p.url());
  const go = async file=>{await p.goto(base+file);await wait(p);await checkWidth();};
  // Roadmap has only its own toolbar, with no platform scripts even during load.
  await p.goto(base+"library/roadmap.html");
  assert.equal(await p.locator("script,.site-header,.site-footer,.site-tabbar,.privacy-banner").count(),0);
  assert(await p.evaluate(()=>document.querySelector("#roadmap").offsetHeight===innerHeight &&
    document.documentElement.scrollHeight===innerHeight && document.querySelector("#roadmap").offsetWidth===innerWidth));
  assert.equal(await p.locator("#roadmap header a").getAttribute("href"),"index.html");
  assert.equal(await p.locator(".source a").getAttribute("href"),"https://www.chinesetest.cn/syllabus");
  for (const card of await p.locator(".card").all()) {
    await card.locator(".more").click();
    const details = p.locator(".panel:visible");
    assert.equal(await details.count(),1);
    await details.locator(".close").click();
    assert.equal(await details.count(),0);
  }
  for (const href of await p.locator(".panel a").evaluateAll(links=>links.map(a=>a.getAttribute("href")))) {
    if (!href.startsWith("https:")) assert(fs.existsSync(path.resolve("library",href.split("#")[0])),href);
  }
  for (const scale of [75,100,125,150,200]) {
    await p.locator('.tools .size:visible label[for="z'+scale+'"]').click();
    assert(await p.isChecked("#z"+scale));
  }
  assert(await p.locator(".view").evaluate(view=>{
    view.scrollTo(80,90);
    return view.scrollLeft>0 && view.scrollTop>0;
  }));
  await p.click(".fit");
  assert(await p.isChecked("#z100"));
  console.log("Roadmap",width,await p.locator(".card").count(),"stages",await p.locator(".panel a").count(),"links");
  await go("?utm_campaign=private&cl_link=private#secret");
  const banner = p.locator(".privacy-banner");
  assert(await banner.isVisible());
  if (width===390) assert(await p.evaluate(()=>document.querySelector(".privacy-banner").getBoundingClientRect().bottom<=document.querySelector(".site-tabbar").getBoundingClientRect().top+1));
  assert.equal(events.length,0);
  assert.equal(await p.evaluate(()=>Object.keys(localStorage).some(k=>k.startsWith("chineasy-analytics"))),false);
  await p.click(".account__button");
  assert.equal(await p.locator(".account__legal a").count(),4);
  assert(!external.some(h=>["accounts.google.com","telegram.org"].includes(h)));
  await p.click(".account__button");
  await p.click(".privacy-actions button:last-child");
  await p.reload();await wait(p);
  assert(!(await banner.isVisible()));
  assert.equal(events.length,0);
  const paths = await p.locator(".privacy-links a").evaluateAll(links=>links.map(a=>a.href));
  assert.equal(paths.length,4);
  for (const url of paths) {
    assert(url.startsWith(base+"support/"));
    await go(url.slice(base.length));
    assert(!(await banner.isVisible()));
    assert.equal(await p.locator(".legal").count(),1);
  }
  await go("library/index.html?utm_campaign=private&cl_link=private#secret");
  await p.click(".privacy-links button");
  await p.click("[data-allow]");
  await p.waitForTimeout(150);
  assert.equal(events.length,1);
  assert.equal(events[0].body.page,"/library/");
  assert(!JSON.stringify(events).includes("private"));
  assert(!events[0].headers.referer && !events[0].headers.cookie && !events[0].body._token);
  assert(events[0].body.newVisitor);
  await p.reload();await wait(p);
  await p.waitForTimeout(150);
  assert.equal(events.length,2);
  assert.equal(events[0].body.visit,events[1].body.visit);
  assert(!events[1].body.newVisitor);
  await p.evaluate(()=>{
    for (const mode of ["open","download"]) {
      const a = document.createElement("a");
      a.href = "https://storage.yandexcloud.net/chineasy-public/test.pdf?secret=private";
      if (mode==="download") a.download = "test.pdf";
      a.onclick = e=>e.preventDefault();
      document.body.append(a);
      a.click();
      a.remove();
    }
  });
  await p.waitForTimeout(150);
  assert.deepEqual(events.slice(2).map(e=>e.body.kind).sort(),["download_click","open_file"]);
  assert(!JSON.stringify(events).includes("private"));
  const second = await context.newPage();
  await second.goto(base);await wait(second);
  await second.click(".account__button");
  assert(await second.isChecked("[data-analytics-choice]"));
  await second.uncheck("[data-analytics-choice]");
  await p.waitForFunction(()=>!ChineasyAnalytics.enabled());
  assert.equal(await p.evaluate(()=>localStorage.getItem("chineasy-analytics-visitor") || localStorage.getItem("chineasy-analytics-visit")),null);
  await second.waitForTimeout(100);
  assert.deepEqual(withdrawals,[{visitor:events[0].body.visitor}]);
  await second.close();
  const n = events.length;
  await p.evaluate(()=>ChineasyAnalytics.record("cards"));
  await p.evaluate(k=>localStorage.setItem(k,JSON.stringify({version:"2026-12-20",allowed:true,at:Date.now()-367*86400000})),key);
  await go("");
  assert(await banner.isVisible());
  assert.equal(events.length,n);
  await p.evaluate(k=>localStorage.setItem(k,JSON.stringify({version:"old",allowed:true,at:Date.now()})),key);
  await go("assistant/index.html");
  assert(await banner.isVisible());
  assert.equal(events.length,n);
  p.once("dialog",dialog=>dialog.dismiss());
  assert.equal(await p.evaluate(()=>AI.ask("chat",{}).catch(err=>err.code)),"permission");
  assert(!external.some(h=>h.endsWith("workers.dev")));
  p.once("dialog",dialog=>dialog.accept());
  assert(await p.evaluate(()=>ChineasyPermissions.request("ai")));
  assert(!await p.evaluate(()=>ChineasyPermissions.granted("ink")));
  await p.locator("[data-revoke=ai]").scrollIntoViewIfNeeded();
  await p.click("[data-revoke=ai]");
  assert(!await p.evaluate(()=>ChineasyPermissions.granted("ai")));
  basic = true;
  await go("support/privacy.html");
  await p.waitForTimeout(150);
  assert.deepEqual(events.at(-1).body,{section:"support",opening:true});
  assert.equal(events.length,n+1);
  assert((await banner.textContent()).includes("без идентификаторов"));
  assert.equal(await p.evaluate(()=>localStorage.getItem("chineasy-analytics-visitor")),null);
  await p.evaluate(()=>dispatchEvent(new Event("pageshow")));
  assert.equal(events.length,n+1);
  await p.click("[data-allow]");
  await p.waitForTimeout(150);
  assert.equal(events.length,n+2);
  for (const signal of ["doNotTrack","globalPrivacyControl"]) {
    await p.evaluate(s=>{
      Object.defineProperty(navigator,s,{value:s==="doNotTrack"?"1":true,configurable:true});
      dispatchEvent(new Event("pageshow"));
      ChineasyAnalytics.record("cards");
      delete navigator[s];
    },signal);
    assert.equal(await p.evaluate(()=>localStorage.getItem("chineasy-analytics-visitor")),null);
  }
  assert.equal(events.length,n+2);
  await p.evaluate(()=>localStorage.setItem("account",JSON.stringify({user:{id:"test",name:"Test",publisher:false},token:"mock",expiresAt:Date.now()+60000})));
  await go("support/cookies.html");
  await p.waitForTimeout(150);
  assert(!(await banner.isVisible()));
  assert.equal(events.filter(e=>e.r==="/activity/basic").length,2);
  assert(events.filter(e=>e.r==="/activity/basic").every(e=>!e.body._token && !e.headers.referer && !e.headers.cookie));
  assert.equal(events.at(-1).r==="/activity" ? events.at(-1).body._token : events.at(-2).body._token,"mock");
  await p.goto(base+"admin/");
  await p.waitForSelector("#sections button",{state:"attached"});
  if (width===390) await p.click("#menu-toggle");
  await p.getByText("Аналитика",{exact:true}).click();
  await p.waitForSelector(".chart-plot");
  assert.deepEqual(await p.locator("table").filter({hasText:"Уникальные браузеры"}).locator("tbody td").allTextContents(),["2026-12-21","40","2"]);
  await checkWidth();
  assert.equal(await p.locator(".privacy-banner").count(),0);
  assert.deepEqual(errors,[]);
  console.log(width,"OK",Array.from(new Set(external)));
  await context.close();
}
(async()=>{
  const browser = await chromium.launch({executablePath:process.env.CHROME});
  try { for (const width of [1440,390]) await test(browser,width); }
  finally {await browser.close();}
})().catch(err=>{console.error(err);process.exitCode=1;});
