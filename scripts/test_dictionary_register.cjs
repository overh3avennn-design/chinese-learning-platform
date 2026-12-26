// Run from the site root with Playwright and ../chinese-dictionary-data.
// Real search and AI client, offline frames only. Never send text to a provider.
const {chromium} = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const samples = [
  ["卧槽","wò cáo","ни хрена себе","грубое"],
  ["我靠","wǒ kào","блин","разговорное"],
  ["他妈的","tā mā de","блядь","нецензурное"],
  ["傻逼","shǎbī","долбоёб","нецензурное"],
  ["牛逼","niúbī","охуенно","сленг"],
  ["滚蛋","gǔndàn","проваливай","грубое"],
  ["放屁","fàngpì","пукать","разговорное"],
  ["破防","pòfáng","задело за живое","сленг"]
];
const phrases = [
  ["你有病吧？","有病"], ["你他妈在干什么？","他妈"], ["这也太牛逼了吧！","牛逼"],
  ["别他妈烦我了。","他妈"], ["我靠窗坐。","靠窗"], ["我靠自己赚钱。","靠"],
  ["他妈的手机坏了。","他妈"], ["我操作电脑。","操作"], ["我在操场上。","操场"],
  ["他逼我走。","逼"], ["他有病，得去医院。","有病"], ["他在放屁。","放屁"]
];

async function run(browser,width) {
  const page = await browser.newPage({viewport:{width,height:900}});
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on("pageerror",err=>errors.push(err.message));
  await page.route("**/*",route=>{
    const url = new URL(route.request().url());
    if (url.hostname !== "localhost") return route.abort();
    const root = url.pathname.startsWith("/chinese-dictionary-data/") ? ".." : ".";
    const file = path.join(root,url.pathname,url.pathname.endsWith("/") ? "index.html" : "");
    return fs.existsSync(file) ? route.fulfill({path:file}) : route.fulfill({status:404});
  });
  await page.goto("http://localhost/dictionary/");
  await page.evaluate(()=>{
    window.ChineasyPermissions = {request:()=>true,granted:()=>true};
    window.calls = [];
    window.WebSocket = class {
      constructor(){window.ws=this;queueMicrotask(()=>this.onopen?.())}
      send(){window.frame({channel:"fixture"})}
      close(){}
    };
    window.frame = f=>ws.onmessage?.({data:JSON.stringify(f)});
    const fetchSite = window.fetch;
    window.fetch = async (url,options)=>{
      if (options?.method!=="POST" || !String(url).includes("apigw.")) return fetchSite(url,options);
      calls.push(JSON.parse(options.body));
      return new Response(null,{status:204});
    };
  });
  async function search(text) {
    await page.fill("#dict-q",text);
    await page.press("#dict-q","Enter");
    await page.locator(".dict-main,.dict-parse").first().waitFor();
  }
  for (const [i,[text,pinyin,translation,register]] of samples.entries()) {
    await search(text);
    const article = await page.locator(".dict-main .dict-text").first().innerText();
    assert.ok(article.includes(translation) && article.includes(register),text);
    assert.equal(await page.evaluate(()=>calls.length),i);
    await page.getByRole("button",{name:"перевести слово",exact:true}).click();
    await page.waitForFunction(n=>calls.length===n,i+1);
    const request = await page.evaluate(()=>calls.at(-1));
    assert.deepEqual(request.data,{text,words:[{id:0,text}]});
    assert.equal(request.task,"translate-sentence");
    assert.equal(request.stream,true);
    await page.evaluate(translation=>frame({explanation:{translation}}),translation);
    await page.locator(".dict-parse__translation:not(:empty)").waitFor();
    await page.evaluate(explanation=>{
      frame({explanation});
      frame({done:true});
    },{translation,pinyin,register,words:[{id:0,text,pinyin,meaning:translation}],grammar:[]});
    await page.locator(".dict-parse__foot").waitFor({state:"hidden"});
    assert.equal(await page.locator("[data-register]").innerText(),register);
    assert.equal(await page.locator(".dict-tile__py").innerText(),pinyin);
    await page.locator("button.dict-tile").click();
    await page.locator(".dict-parse__entry .dict-explain-btn").waitFor();
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  }
  for (const [text,word] of phrases) {
    await search(text);
    const tiles = await page.locator(".dict-tile__zh").allTextContents();
    assert.ok(tiles.includes(word),text+" → "+tiles.join("|"));
    assert.equal(tiles.join(""),text.replace(/[^\p{Script=Han}]/gu,""));
    if (text.startsWith("我") || text.includes("手机") || text.includes("医院"))
      assert.doesNotMatch(await page.locator(".dict-parse__tiles").innerText(),/блядь|охуеть|херню/);
  }
  await search("水");
  await page.getByRole("button",{name:"перевести слово",exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>calls.length),samples.length);
  assert.deepEqual(errors,[]);
  await page.close();
  console.log("Dictionary register OK",width);
}

(async()=>{
  const browser = await chromium.launch({executablePath:process.env.CHROME});
  try { for(const width of [390,1440]) await run(browser,width); }
  finally { await browser.close(); }
})().catch(err=>{console.error(err);process.exitCode=1});
