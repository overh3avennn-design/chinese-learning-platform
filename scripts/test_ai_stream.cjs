// From repository root, with Playwright available. No live requests.
const {chromium} = require("playwright");
const fs = require("node:fs");
const assert = require("node:assert/strict");
const html = fs.readFileSync("assistant/index.html","utf8").replace(/<script[^>]+(?:header|main)\.js"><\/script>/g,"");
function fixture() {
  window.ChineasyPermissions = {request:()=>true,granted:()=>true};
  window.calls = 0;
  window.WebSocket = class {
    constructor() { window.socket=this; queueMicrotask(()=>this.onopen?.()); }
    send() { this.onmessage({data:JSON.stringify({channel:"fixture"})}); }
    close() {}
  };
  window.fetch = async (_, options) => {
    if (!JSON.parse(options.body).stream) throw Error("missing stream");
    window.calls++;
    const ws=window.socket;
    window.pushFrame = data => ws.onmessage?.({data:JSON.stringify(data)});
    window.cut = () => ws.onclose?.();
    window.pushFrame({delta:"你好 nǐ hǎo — привет"});
    return new Response(null,{status:204});
  };
}
async function check(browser,width) {
  const page = await browser.newPage({viewport:{width,height:800}});
  const errors = [];
  page.on("pageerror",e=>errors.push(e.message));
  await page.route("**/*",route=>{
    const url = new URL(route.request().url());
    const path = url.pathname.slice(1);
    if(url.hostname!=="local.test")return route.abort();
    if(path==="assistant/")return route.fulfill({contentType:"text/html",body:html});
    if(["js/ai.js","js/assistant.js","css/assistant.css","css/style.css"].includes(path))return route.fulfill({path});
    return route.abort();
  });
  await page.addInitScript(fixture);
  await page.goto("https://local.test/assistant/");
  page.setDefaultTimeout(4000);
  const send=async()=>{
    await page.fill("[data-input]","示例");
    await page.click("[data-send]");
    await page.waitForFunction(()=>document.querySelector(".ai-md:last-of-type") &&
      document.querySelector("[data-stop]")?.previousElementSibling?.textContent.includes("你好"));
  };
  await send();
  await page.evaluate(()=>pushFrame({delta:"\n\n- Один\n- **Два**\n\n|词|拼音|\n|---|---|\n|好|hǎo|\n\n$x^2$ <script>bad</script>\n\n"+"很长的句子。\n".repeat(220)}));
  await page.waitForSelector(".ai-md table");
  await page.evaluate(()=>{window.scrollTo(0,0);pushFrame({delta:" конец"});});
  await page.waitForFunction(()=>document.querySelector(".ai-md").textContent.includes("конец"));
  await page.evaluate(()=>pushFrame({done:true}));
  await page.waitForSelector("[data-send]:enabled");
  assert.equal(await page.evaluate(()=>window.scrollY),0);
  assert.equal(await page.locator(".ai-md li").count(),2);
  assert.equal(await page.locator(".ai-md sup").textContent(),"2");
  assert.equal(await page.locator(".ai-md script").count(),0);
  await send();
  await page.click("[data-stop]");
  await send();
  await page.evaluate(()=>cut());
  await page.waitForSelector("[data-send]:enabled");
  assert.equal(await page.evaluate(()=>calls),3);
  await page.reload();
  assert.equal(await page.locator(".ai-truncated").count(),2);
  assert.equal(await page.locator(".ai-md").count(),3);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  assert.deepEqual(errors,[]);
  console.log("OK",width);
  await page.close();
}
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME});
  try {for(const width of [390,1440])await check(browser,width);}
  finally {await browser.close();}
})().catch(err=>{console.error(err);process.exitCode=1;});
