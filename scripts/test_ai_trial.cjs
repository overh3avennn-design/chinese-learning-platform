// Run from the repository root. Real HTTP, isolated browser and stubbed provider/budget.
const assert=require("node:assert/strict");
const {chromium}=require("playwright");
const {randomUUID}=require("node:crypto");

(async()=>{
  const {gateway}=await import("../ai-worker/gateway.mjs");
  const code=randomUUID();
  const origin="https://trial.test";
  const config={AI_TRIAL:"pr17",YC_CONTAINER:"true",ALLOWED_ORIGINS:origin,AI_SERVICE_KEY:"s".repeat(32),
    BUDGET_API:"https://budget.test",QWEN_API_KEY:"fake",QWEN_BASE_URL:"https://model.test",
    TRIAL_ACCESS:code,TRIAL_EXPIRES:new Date(Date.now()+600000).toISOString()};
  const server=gateway(config);
  const local=global.fetch;
  let finish,paid=0;
  const settled=[];
  global.fetch=async (url,options)=>{
    const target=new URL(url), body=JSON.parse(options.body);
    if(target.hostname==="budget.test"){
      assert.equal(body.trial,true);
      if(target.searchParams.get("r").endsWith("/settle")) settled.push(body.cost);
      return Response.json({trial:true,model:"qwen/qwen3.8-flash",items:[]});
    }
    assert.equal(target.hostname,"model.test");
    assert.equal(body.model,"qwen/qwen3.8-flash");
    assert.equal(body.stream,true);
    paid++;
    return new Response(new ReadableStream({start(c){
      const send=data=>c.enqueue(new TextEncoder().encode("data: "+data+"\n\n"));
      options.signal.addEventListener("abort",()=>c.error(Error("cancelled")));
      send(JSON.stringify({choices:[{delta:{content:"你好 · nǐ hǎo"}}]}));
      finish=()=>{
        send(JSON.stringify({choices:[{delta:{content:" — привет"},finish_reason:"stop"}],usage:{cost_rub:0.012}}));
        send("[DONE]");
        c.close();
      };
    }}),{headers:{"content-type":"text/event-stream"}});
  };
  let base;
  // Simulate origin and forwarded IP of the trusted HTTPS terminator for this loopback test.
  server.prependListener("request",req=>{
    req.headers["x-forwarded-for"]="192.0.2.1";
    if(req.headers.origin===base)req.headers.origin=origin;
  });
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  base="http://127.0.0.1:"+server.address().port;
  const browser=await chromium.launch({executablePath:process.env.CHROME});
  try {
    for(const width of [390,1440]){
      const page=await browser.newPage({viewport:{width,height:844}});
      const errors=[],external=[];
      page.setDefaultTimeout(5000);
      page.on("pageerror",err=>errors.push(err.message));
      await page.route("**/*",route=>{
        if(new URL(route.request().url()).origin===base)return route.continue();
        external.push(new URL(route.request().url()).hostname);
        return route.abort();
      });
      const login=async value=>{
        await page.fill("#access",value);
        await page.check("#consent");
        await page.click("#unlock button");
      };
      await page.goto(base+"/trial");
      await login("invalid");
      await page.locator("#status",{hasText:"Вход недоступен"}).waitFor();
      await login(code);
      await page.waitForSelector("[data-input]");
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      await page.fill("[data-input]","Переведи 你好");
      await page.click("[data-send]");
      await page.locator(".ai-md",{hasText:"nǐ hǎo"}).waitFor();
      assert(await page.isVisible("[data-stop]"));
      finish();
      await page.locator("#status",{hasText:"До первого текста"}).waitFor();
      await page.reload();
      assert(!await page.isVisible("[data-input]"));
      await login(code);
      await page.locator(".ai-md",{hasText:"привет"}).waitFor();
      await page.fill("[data-input]","Объясни 了");
      await page.click("[data-send]");
      await page.locator(".ai-md").nth(1).waitFor();
      await page.click("[data-stop]");
      await page.waitForSelector(".ai-truncated");
      assert(!await page.evaluate(token=>JSON.stringify([localStorage,sessionStorage]).includes(token),code));
      await page.click("#leave");
      await page.waitForSelector("#unlock");
      assert.equal(await page.evaluate(()=>sessionStorage.getItem("assistant:chat")),null);
      assert.deepEqual(errors,[]);
      assert.deepEqual(external,[]);
      console.log("Trial UI, no external browser calls",width,"OK");
      await page.close();
    }
    assert.equal(paid,4);
    assert.deepEqual(settled,[2,null,2,null]);
  } finally {global.fetch=local;await browser.close();server.closeAllConnections();server.close();}
})().catch(err=>{console.error(err);process.exit(1)});
