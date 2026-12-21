// Local Playwright integration with two independent browser profiles, no external traffic.
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const {createAdminStore} = require("../backend/src/admin-store");
const {summarizeBasic} = require("../backend/src/audience");

async function scenario(browser) {
  const events = [];
  let now = Date.parse("2026-12-21T20:59:00Z");
  const rows = new Map();
  const store = createAdminStore({
    tx:(_label,_mode,work)=>work({}),
    async run(_session,sql,params) {
      const key = params.$id.value.textValue;
      if (sql.includes("SELECT material")) return [rows.has(key) ? [rows.get(key)] : []];
      rows.set(key,{material:params.$data.value.textValue});
    }
  });
  const html = '<body><footer class="site-footer"></footer><script src="/js/activity.js"></script><script src="/js/platform-settings.js"></script></body>';
  async function profile(consentRequired = false) {
    const ctx = await browser.newContext();
    await ctx.route("**/*",route=>{
      const url = new URL(route.request().url());
      if (url.origin !== "https://local.test") return route.abort();
      if (["/js/activity.js","/js/platform-settings.js"].includes(url.pathname))
        return route.fulfill({contentType:"text/javascript",body:fs.readFileSync("."+url.pathname)});
      return route.fulfill({contentType:"text/html",body:html});
    });
    await ctx.addInitScript(conditional=>{
      window.Account = {
        user:()=>null,onChange:()=>{},isMiniApp:()=>false,
        api:async (method,path,body,options)=>{
          if (path==="/platform/settings") return {basicAnalytics:!conditional,dailyBrowsers:!conditional,basicConsentRequired:conditional};
          window.sent = [...(window.sent||[]),{method,path,body,options}];
        }
      };
    },consentRequired);
    return ctx;
  }
  async function open(p) {
    await p.addInitScript(ms=>{Date.now=()=>ms;},now);
    await p.goto("https://local.test/?private=query");
    await p.waitForFunction(()=>window.sent?.length,null,{timeout:3000});
    const {sent,keys}=await p.evaluate(()=>{
      dispatchEvent(new Event("pageshow"));
      return {sent:window.sent,keys:Object.keys(localStorage)};
    });
    assert.equal(sent.length,1);
    const [{method,path,body,options}] = sent;
    assert.equal(path,"/activity/basic");
    assert.equal(method,"POST");
    assert.equal(options.token,null);
    assert.deepEqual(Object.keys(body).sort(),["firstToday","opening","section"]);
    assert.deepEqual(keys,[]);
    assert.equal(body.opening,true);
    events.push(body);
  }
  const conditional = await profile(true);
  const page = await conditional.newPage();
  await page.goto("https://local.test/");
  assert(await page.evaluate(async()=>!window.sent && !(await indexedDB.databases()).length));
  await page.click("[data-allow]");
  const basic = async()=>{
    await page.waitForFunction(()=>window.sent?.some(x=>x.path==="/activity/basic"));
    return page.evaluate(()=>window.sent.filter(x=>x.path==="/activity/basic").map(x=>x.body));
  };
  const expected = {section:"home",opening:true,firstToday:true,consent:true,consentVersion:"2026-12-20"};
  assert.deepEqual(await basic(),[expected]);
  await page.reload();
  assert.deepEqual(await basic(),[{...expected,firstToday:false}]);
  await page.evaluate(()=>ChineasyAnalytics.setConsent(false));
  await page.reload();
  assert(await page.evaluate(()=>!window.sent));
  await conditional.close();
  const profiles = await Promise.all([profile(),profile()]);
  for (const ctx of profiles) {
    const tabs = await Promise.all([ctx.newPage(),ctx.newPage()]);
    await Promise.all(tabs.map(open));
    for (let i=2;i<20;i++) await open(tabs[i%2]);
  }
  for(const e of events) await store.incrementBasic(e.section,e.opening,now,e.firstToday);
  const day = summarizeBasic([...rows.values()]).series[0];
  assert.deepEqual(day,{day:"2026-12-21",openings:40,views:40,browsers:2});
  console.log(day);
  now += 60000;
  for (const ctx of profiles) {
    await open(await ctx.newPage());
    assert(events.at(-1).firstToday);
    await ctx.close();
  }
  console.log("Midnight Moscow OK");
}
(async()=>{
  const browser = await chromium.launch({executablePath:process.env.CHROME});
  try { await scenario(browser); } finally { await browser.close(); }
})().catch(err=>{console.error(err);process.exitCode=1;});
