// Offline UI regression. Playwright and an optional CHROME executable are required.
const {chromium}=require("playwright");
const assert=require("node:assert/strict");
async function run(browser,width){
  const page=await browser.newPage({viewport:{width,height:820}});
  const errors=[];
  page.on("pageerror",err=>errors.push(err.message));
  await page.route("**/*",route=>route.fulfill({contentType:"text/html",body:"<!doctype html><body></body>"}));
  await page.goto("https://offline.test/");
  await page.evaluate(()=>{
    window.ChineasyPermissions={request:()=>true,granted:()=>true};
    window.calls=0;
    window.WebSocket=class {
      constructor(){window.ws=this;queueMicrotask(()=>this.onopen())}
      send(){this.onmessage({data:JSON.stringify({channel:"fixture"})})}
      close(){}
    };
    window.fetch=async (url,options)=>{
      if(options?.method!=="POST")return new Response(null,{status:404});
      const body=JSON.parse(options.body);
      if(body.task!=="explain-word"||!body.stream)throw Error("unexpected request");
      calls++;
      if(window.legacy)return Response.json({ok:true,result:{meaning:"совместимость"}});
      return new Response(null,{status:204});
    };
  });
  for(const path of ["js/ai.js","js/hanzi-window.js"])await page.addScriptTag({path});
  const result=await page.evaluate(async()=>{
    function open(word,explain=true){
      HanziWindow.open({word,entry:[word,"hǎo","хороший"],explain,search(){}});
    }
    const query=s=>document.querySelector(s);
    const frame=f=>ws.onmessage({data:JSON.stringify(f)});
    const flush=()=>new Promise(resolve=>setTimeout(resolve,0));
    const show=async explanation=>{frame({explanation});await flush()};
    const entry={word:"好",meaning:"первое значение",examples:[],synonyms:[]};
    open("好");
    const dictionary=[query(".hz-pinyin").textContent,query(".hz-gloss").textContent];
    await flush();
    await show(entry);
    const early=query(".hz-ai-meaning").textContent;
    open("你",false);
    const example={zh:"你好",pinyin:"nǐ hǎo",ru:"привет"};
    entry.examples.push(example);
    await show(entry);
    const stale=query(".hz-ai").textContent;
    open("好");
    const replay=query(".hz-ai-expy").textContent;
    entry.examples.push(example);
    entry.synonyms.push({word:"良",pinyin:"liáng",difference:"сравнение"});
    await show(entry);
    const button=query(".hz-ai-word");
    button.focus();
    entry.synonyms.push({word:"佳",pinyin:"jiā",difference:"отличие"});
    await show(entry);
    entry.note='<img src=x onerror="bad()">';
    await show(entry);
    const stable=document.activeElement===button;
    const counts=[...document.querySelectorAll(".hz-ai ul")].map(list=>list.children.length);
    const safe=!query(".hz-ai img")&&!query(".hz-ai").textContent.includes('"meaning"');
    frame({done:true});
    await flush();
    open("好");
    await flush();
    const cached=calls;
    open("学");
    await flush();
    await show({meaning:"часть"});
    ws.onclose();
    await flush();
    const partial=!!query(".hz-ai-retry")&&query(".hz-ai-meaning").textContent==="часть";
    window.legacy=true;
    query(".hz-ai-retry").click();
    await flush();
    return {dictionary,early,stale,replay,stable,counts,safe,cached,partial,calls,
      fallback:query(".hz-ai-meaning")?.textContent,
      persisted:[localStorage,sessionStorage].some(store=>Object.keys(store).length>0)};
  });
  assert.deepEqual(result,{dictionary:["hǎo","хороший"],early:"первое значение",stale:"",replay:"nǐ hǎo",stable:true,
    counts:[2,2],safe:true,cached:1,partial:true,calls:3,fallback:"совместимость",persisted:false});
  assert.deepEqual(errors,[]);
  await page.close();
  console.log("word UI OK",width);
}
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME});
  try{for(const width of [390,1440])await run(browser,width)}finally{await browser.close()}
})().catch(err=>{console.error(err);process.exitCode=1});
