import test from 'node:test';
import assert from 'node:assert/strict';
import {gateway} from './gateway.mjs';
test('alternate gateway: browser, ticket, budget, Qwen and limits',async t=>{
  const origin='https://site.test';
  const env={QWEN_API_KEY:'fake',QWEN_MODEL:'test',QWEN_VISION_MODEL:'vision',QWEN_BASE_URL:'https://model.test',BUDGET_API:'https://budget.test',AI_SERVICE_KEY:'test',ALLOWED_ORIGINS:origin};
  assert.throws(()=>gateway({...env,AI_SERVICE_KEY:''}));
  const server=gateway(env);
  const local=globalThis.fetch;
  t.after(()=>{globalThis.fetch=local;server.close()});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const url='http://127.0.0.1:'+server.address().port+'/';
  const calls=[];
  globalThis.fetch=async (url,opts)=>{
    const u=new URL(url);
    calls.push([u.searchParams.get('r')||u.pathname,JSON.parse(opts.body)]);
    if(u.hostname==='budget.test') return Response.json({model:'test'});
    assert.equal(u.hostname,'model.test');
    return Response.json({choices:[{message:{content:'你好'},finish_reason:'stop'}],usage:{cost_rub:0.25}});
  };
  const headers={origin,'x-real-ip':'192.0.2.1','content-type':'application/json'};
  const body=JSON.stringify({task:'chat',ticket:'test-ticket',data:{messages:[{role:'user',content:'Hi'}]}});
  const send=(h=headers)=>local(url,{method:'POST',headers:h,body});
  assert.equal((await local(url+'internal/material-metadata',{headers})).status,404);
  assert.equal((await local(url,{headers,method:'OPTIONS'})).status,204);
  assert.equal((await send({...headers,origin:'https://other.test'})).status,403);
  const result=await (await send()).json();
  assert.equal(result.result.text,'你好');
  assert.deepEqual(calls.map(c=>c[0]),['/internal/ai/reserve','/chat/completions','/internal/ai/settle']);
  assert.equal(calls[0][1].ticket,'test-ticket');
  assert.equal(calls[2][1].cost,25);
  assert.equal(calls[0][1].requestId,calls[2][1].requestId);
  for(let i=1;i<20;i++) await (await local(url,{method:'POST',headers,body:'{}'})).text();
  assert.equal((await send()).status,429);
  assert.equal(calls.length,3);
});

import {readCompletion} from './src/stream.js';
import {setTimeout as delay} from 'node:timers/promises';

const event = (content,finish_reason=null) =>
  'data: '+JSON.stringify({choices:[{delta:{content},finish_reason}]})+'\r\n\r\n';
const end = 'data: {"usage":{"cost_rub":0.012,"completion_tokens":12},"choices":[]}\n\ndata: [DONE]\n\n';

test('SSE: UTF-8 по байту, комментарии, CRLF и оборванный поток', async ()=>{
  const raw = ': ping\n\n'+event('Ни 好 hǎo 𠀀','stop');
  const bytes = new TextEncoder().encode(raw+end);
  let result='',usage;
  const stream=new ReadableStream({start(c){for(const b of bytes)c.enqueue(Uint8Array.of(b)); c.close();}});
  assert.equal(await readCompletion(stream,s=>result+=s,u=>usage=u),'stop');
  assert.equal(result,'Ни 好 hǎo 𠀀');
  assert.equal(usage.cost_rub,0.012);
  await assert.rejects(readCompletion(new Response(raw).body,()=>{},()=>{}),/missing_done/);
});

test('HTTP: первый текст до конца Polza, завершение до settle, отмена и повтор ID', {timeout:8000}, async t=>{
  const origin='https://site.test';
  const server=gateway({ALLOWED_ORIGINS:origin,AI_SERVICE_KEY:'key',QWEN_API_KEY:'fake',
    QWEN_MODEL:'test',QWEN_VISION_MODEL:'vision',QWEN_BASE_URL:'https://model.test',BUDGET_API:'https://budget.test'});
  const local=globalThis.fetch;
  t.after(()=>{globalThis.fetch=local;server.closeAllConnections();server.close()});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  let models=0,source,signal,release;
  const settled=[],ids=new Set();
  const gate=new Promise(resolve=>release=resolve);
  globalThis.fetch=async (url, opts)=>{
    const data=JSON.parse(opts.body);
    if(new URL(url).hostname==='budget.test'){
      if(String(url).includes('settle')){
        settled.push(data);
        await gate;
        return Response.json({});
      }
      if(ids.has(data.requestId))return Response.json({},{status:409});
      ids.add(data.requestId);
      assert.match(data.rateKey,/^[a-f0-9]{64}$/);
      return Response.json({model:'admin-model',prompt:'custom'});
    }
    models++;
    assert.equal(data.model,'admin-model');
    assert.equal(data.messages[0].content,'custom');
    assert.equal(data.stream_options.include_usage,true);
    signal=opts.signal;
    return new Response(new ReadableStream({start(c){
      source=s=>c.enqueue(new TextEncoder().encode(s));
      source(event('你好'));
      signal.addEventListener('abort',()=>c.error(Error('cancelled')));
    }}),{headers:{'content-type':'text/event-stream'}});
  };
  const send=requestId=>local('http://127.0.0.1:'+server.address().port+'/',{
    headers:{origin,'x-real-ip':'192.0.2.1'},method:'POST',
    body:JSON.stringify({requestId,stream:true,task:'chat',data:{messages:[{role:'user',content:'Привет'}]}})});
  const id=crypto.randomUUID();
  const res=await send(id);
  const reader=res.body.getReader();
  assert.equal(JSON.parse(new TextDecoder().decode((await reader.read()).value)).delta,'你好');
  assert.equal(settled.length,0);
  source(event(' hǎo','length')+end);
  let rest='';
  for (;;) {
    const {value,done}=await reader.read();
    if(done)break;
    rest+=new TextDecoder().decode(value);
  }
  assert.deepEqual(rest.trim().split('\n').map(JSON.parse),[{delta:' hǎo'},{done:true,truncated:true}]);
  release();
  assert.equal(settled[0].cost,2);
  assert.equal((await send(id)).status,409);
  assert.equal(models,1);
  const cancelled=await send(crypto.randomUUID());
  await cancelled.body.cancel();
  for(let i=0;i<100 && settled.length<2;i++)await delay(10);
  assert.equal(signal.aborted,true);
  assert.equal(settled[1].error,'cancelled');
  assert.equal(settled[1].cost,null);
});

import vm from 'node:vm';
import {readFileSync} from 'node:fs';
test('browser ticket: reuse in session only, consent, JSON rollback, no paid retry', async ()=>{
  const user={id:'a'};
  let identity=user, tickets=0, paid=0, allowed=true;
  const window={ReadableStream,TextDecoder,AbortController,
    ChineasyPermissions:{request:()=>allowed,granted:()=>allowed},
    Account:{user:()=>identity,api:async()=>({token:'ticket'+(++tickets)})}};
  const fetch=async (url,options)=>{
    paid++;
    const input=JSON.parse(options.body);
    assert.equal(input.ticket,identity?'ticket'+tickets:undefined);
    assert.equal(input.stream,true);
    return Response.json({ok:true,result:{text:'旧'}});
  };
  vm.runInNewContext(readFileSync(new URL('../js/ai.js',import.meta.url),'utf8').replace('var YANDEX_SOCKET = true','var YANDEX_SOCKET = false'),
    {window,Account:window.Account,fetch,AbortController,setTimeout,clearTimeout});
  const ask=()=>window.AI.ask('chat',{},{onDelta(){}});
  assert.equal((await ask()).text,'旧');
  await ask();
  assert.equal(tickets,1);
  identity={id:'b'};
  await ask();
  identity=null;
  await ask();
  allowed=false;
  await assert.rejects(ask(),{code:'permission'});
  assert.equal(tickets,2);
  assert.equal(paid,4);
});

import {checkStream,clientIP} from './transport.mjs';
import {confirmedCost,kopecks} from './src/cost.js';
import {reconcile} from './reconcile.mjs';
import {streamChat} from './src/stream.js';

test('container: real timed HTTP frames, rejects buffered proxy, no model access in probe mode',async t=>{
  const server=gateway({PROBE_ONLY:'true'});
  t.after(()=>server.close());
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base='http://127.0.0.1:'+server.address().port;
  const times=await checkStream(base);
  assert(times[2]>=1000);
  assert.equal((await fetch(base,{method:'POST'})).status,405);
  await assert.rejects(checkStream(base,async()=>new Response('{"n":1}\n{"n":2}\n{"n":3}\n')),/buffered/);
  const headers={'x-real-ip':'192.0.2.1','x-forwarded-for':'192.0.2.2, 2001:0db8::1'};
  assert.equal(clientIP(headers,true),'2001:db8::1');
  assert.equal(clientIP(headers,false),'192.0.2.1');
  assert.equal(clientIP({'x-real-ip':'192.0.2.1'},true),null);
});

test('Polza receipt: only exact, final, priced generation can release a reservation',async t=>{
  const env={QWEN_BASE_URL:'https://test',QWEN_API_KEY:'fake',AI_SERVICE_KEY:'demo',BUDGET_API:'https://budget.test'};
  const previous=globalThis.fetch;
  t.after(()=>{globalThis.fetch=previous});
  const id='gen_123';
  assert.equal(kopecks(0.07),7);
  assert.equal(kopecks("0.0701"),8);
  assert.equal(kopecks(null),null);
  for(const record of [{id,status:'pending',clientCost:'0'},{id:'gen_other',status:'completed',clientCost:'0'},
    {id,status:'failed'},{id,status:'completed',clientCost:'-1'}]){
    globalThis.fetch=async()=>Response.json(record);
    assert.equal(await confirmedCost(env,id),null);
  }
  const writes=[];
  globalThis.fetch=async (url,options)=>{
    if(String(url).includes('/history/generations/')){
      assert.equal(String(url),'https://test/history/generations/'+id);
      assert.equal(options.redirect,'error');
      return Response.json({id,status:'failed',clientCost:'0'});
    }
    if(String(url).includes('pending'))return Response.json({items:[{id:'reservation',generation:id}]});
    writes.push(JSON.parse(options.body));
    return Response.json({});
  };
  assert.deepEqual(await reconcile(env),{checked:1,confirmed:1});
  assert.equal(writes[0].cost,0);
  assert.equal(writes[0].requestId,'reservation');
});

test('lost stream persists link before lookup, then settles confirmed cost',async()=>{
  const calls=[];
  let work;
  const response=streamChat({request:new Request('https://test'),ctx:{waitUntil:p=>work=p},started:Date.now(),log:{},
    holdOpen:true,generate:async (_,send,usage)=>{send('你');usage({generationId:'gen_abc'});throw Error('offline')},
    settle:async (cost,error,id)=>calls.push([cost,error,id]),lookup:async id=>{calls.push(id);return 3}});
  assert.match(await response.text(),/stream_failed/);
  await work;
  assert.deepEqual(calls,[[null,'stream_failed','gen_abc'],'gen_abc',[3,'stream_failed','gen_abc']]);
});

test('Yandex-only browser setting never retries a failed POST on workers.dev',async()=>{
  const requests=[];
  const window={ChineasyPermissions:{request:()=>true,granted:()=>true}};
  const source=readFileSync(new URL('../js/ai.js',import.meta.url),'utf8')
    .replace(/var YANDEX_ENDPOINT = "[^"]*";/,'var YANDEX_ENDPOINT = "https://example.containers.yandexcloud.net/";');
  vm.runInNewContext(source,{window,setTimeout,clearTimeout,fetch:async url=>{requests.push(url);throw Error()}});
  assert(window.AI.yandex);
  await assert.rejects(window.AI.ask('chat',{}),{code:'network'});
  assert.deepEqual(requests,['https://example.containers.yandexcloud.net/']);
});

test('Yandex mode: save provider ID while streaming, close HTTP only after settlement',async t=>{
  const local=globalThis.fetch;
  const origin='https://site.test';
  const server=gateway({YC_CONTAINER:'true',ALLOWED_ORIGINS:origin,AI_SERVICE_KEY:'s'.repeat(32),
    BUDGET_API:'https://budget.test',QWEN_API_KEY:'fake',QWEN_BASE_URL:'https://model.test'});
  t.after(()=>{globalThis.fetch=local;server.closeAllConnections();server.close()});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const actions=[];
  let finish;
  globalThis.fetch=async (url,options)=>{
    const u=new URL(url);
    if(u.hostname==='model.test'){
      return new Response(new ReadableStream({start(c){
        const send=s=>c.enqueue(new TextEncoder().encode(s));
        send('data: {"id":"gen_123","choices":[{"delta":{"content":"你好"}}]}\n\n');
        finish=()=>send(event(' hǎo','stop')+end);
      }}),{headers:{'content-type':'text/event-stream'}});
    }
    const action=u.searchParams.get("r").split('/').pop();
    actions.push([action,JSON.parse(options.body)]);
    return Response.json({ready:true,model:'fixture',items:[]});
  };
  const url='http://127.0.0.1:'+server.address().port;
  assert.equal((await local(url+'/healthz')).status,200);
  assert.equal((await local(url+'/readyz')).status,200);
  const headers={origin,'x-forwarded-for':'192.0.2.2, 192.0.2.3'};
  const res=await local(url,{headers,method:'POST',signal:AbortSignal.timeout(5000),body:JSON.stringify({
    task:'chat',stream:true,data:{messages:[{role:'user',content:'hi'}]}})});
  const reader=res.body.getReader();
  assert.equal(JSON.parse(new TextDecoder().decode((await reader.read()).value)).delta,'你好');
  assert.equal(actions.find(([a])=>a==='track')[1].generationId,'gen_123');
  assert(!actions.some(([a])=>a==='settle'));
  finish();
  while(!(await reader.read()).done){}
  assert.equal(actions.find(([a])=>a==='settle')[1].cost,2);
});

test('intermediate zero cost is not proof of a free cancelled generation',async()=>{
  const usage={};
  const frame='data: {"id":"gen_321","choices":[],"usage":{"cost_rub":0}}\n\n';
  await assert.rejects(readCompletion(new Response(frame).body,()=>{},u=>Object.assign(usage,u)),/missing_done/);
  assert.deepEqual(usage,{generationId:'gen_321'});
});

test('trial protects the paid route, expiry and assets independently of CORS',async t=>{
  const origin='https://trial.test',code=crypto.randomUUID();
  const env={AI_TRIAL:'pr17',YC_CONTAINER:'true',ALLOWED_ORIGINS:origin,AI_SERVICE_KEY:'s'.repeat(32),
    BUDGET_API:'https://budget.test',QWEN_API_KEY:'fake',QWEN_BASE_URL:'https://model.test',
    TRIAL_ACCESS:code,TRIAL_EXPIRES:new Date(Date.now()+600000).toISOString()};
  assert.throws(()=>gateway({...env,TRIAL_ACCESS:''}));
  assert.throws(()=>gateway({...env,TRIAL_ACCESS:env.AI_SERVICE_KEY}));
  const local=globalThis.fetch;
  let external=0;
  globalThis.fetch=async()=>{external++;throw Error('Unexpected')};
  t.after(()=>{globalThis.fetch=local});
  async function start(config){
    const server=gateway(config);
    t.after(()=>{server.closeAllConnections();server.close()});
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    return 'http://127.0.0.1:'+server.address().port;
  }
  const base=await start(env);
  const post=(path,headers,task='chat')=>local(base+path,{method:'POST',
    headers:{origin,'x-forwarded-for':'192.0.2.3',...headers},body:JSON.stringify({task,stream:true})});
  const page=await local(base+'/trial');
  assert.match(page.headers.get('content-security-policy'),/connect-src 'self'/);
  const html=await page.text();
  assert(html.includes('data-assistant') && !html.includes(code));
  assert.equal((await post('/',{})).status,403);
  const auth={'x-chineasy-trial':code};
  assert.equal((await post('/trial/open',{...auth,origin:'https://unknown.test'})).status,403);
  assert.equal((await post('/trial/open',auth)).status,200);
  assert.equal((await post('/',auth,'notebook-cards')).status,403);
  const expired=await start({...env,TRIAL_EXPIRES:new Date(0).toISOString()});
  assert.equal((await local(expired+'/trial')).status,410);
  assert.equal((await local(expired+'/',{method:'POST',headers:{origin,...auth}})).status,410);
  assert.equal(external,0);
});

import {resources} from './trial-resources.mjs';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

test('cleanup retries only this run, verifies ownership and never deletes unrelated images',t=>{
  const dir=mkdtempSync(join(tmpdir(),"ai-trial-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const env={FOLDER:"folder00000000",REGISTRY:"registry00000000",GITHUB_RUN_ID:"100",GITHUB_RUN_ATTEMPT:"2",RUNNER_TEMP:dir};
  const digest="sha256:"+"a".repeat(64), label="pr17-100-2";
  const deleted=[], created=new Map();
  let foreign=true;
  const yc=(type,subject,action,...args)=>{
    const arg=key=>args[args.indexOf(key)+1];
    if(subject==="registry")return {folder_id:env.FOLDER,id:env.REGISTRY};
    if(subject==="container" && action==="create"){
      const c={id:"container0000"+created.size,folder_id:env.FOLDER,name:arg("--name"),labels:{trial:label}};
      created.set(c.id,c);
      return c;
    }
    if(action==="get"){
      const c=created.get(arg("--id"));
      return foreign && c.name.endsWith("-chat")?{...c,folder_id:"production"}:c;
    }
    if(subject==="image" && action==="list")return [
      {id:"shared00000001",name:env.REGISTRY+"/other",digest,tags:[label]},
      {id:"image000000001",name:env.REGISTRY+"/"+label,digest,tags:[label]}];
    assert.equal(action,"delete");
    deleted.push(arg("--id"));
  };
  resources(env,yc).create("probe");
  resources(env,yc).pushed(digest);
  assert.throws(()=>resources(env,yc).create("chat"),/Ownership/);
  assert.throws(()=>resources(env,yc).cleanup(),/Incomplete/);
  assert.deepEqual(deleted,["container00000","image000000001"]);
  foreign=false;
  resources(env,yc).cleanup();
  resources(env,yc).cleanup();
  assert.deepEqual(deleted,["container00000","image000000001","container00001"]);
});

import {runTrial} from './socket-trial.mjs';
import {createHash} from 'node:crypto';
test('socket trial refuses invalid access, absent key and repeat claims before Polza',async()=>{
  const config={TRIAL_HASH:createHash('sha256').update('test').digest('hex'),TRIAL_DB:'https://database.test'};
  const ask={action:'ask',code:'test'};
  let key='',claimed=false,paid=0,receipt;
  const frames=[];
  const request=async(url,options)=>{
    if(url.includes('lockbox.')) return Response.json({entries:[{key:'QWEN_API_KEY',textValue:key}]});
    const body=JSON.parse(options.body);
    if(url.includes('apigateway-connections.')){
      frames.push(JSON.parse(Buffer.from(body.data,'base64')));
      return new Response();
    }
    if(url===config.TRIAL_DB){
      if(body.ConditionExpression){
        assert.equal(body.ConditionExpression,'attribute_not_exists(id)');
        if(claimed) return Response.json({__type:'ConditionalCheckFailedException'},{status:400});
        claimed=true;
      }else receipt=body.Item;
      return new Response();
    }
    assert.equal(url,'https://polza.ai/api/v1/chat/completions');
    assert.equal(body.model,'qwen/qwen3.8-flash');
    assert.equal(body.max_tokens,160);
    assert.ok(claimed);
    paid++;
    return new Response('data: '+JSON.stringify({choices:[{delta:{content:'你好'},finish_reason:'stop'}],
      usage:{cost_rub:0.012}})+'\n\ndata: [DONE]\n\n');
  };
  assert.ok((await runTrial(config,'id',{action:'ask',code:'bad'},'',()=>assert.fail())).error);
  assert.match((await runTrial(config,'id',ask,'',request)).error,/Lockbox/);
  assert.equal(claimed,false);
  key='fixture';
  const results=await Promise.all([1,2].map(()=>runTrial(config,'id',ask,'',request)));
  assert.equal(paid,1);
  assert.equal(results.filter(x=>x.done).length,1);
  assert.equal(receipt.rub.S,'0.012');
  assert.deepEqual(frames.filter(x=>x.delta),[{delta:'你好'}]);
});

test('mobile trial slot is selected only by the deployment',async()=>{
  const config={TRIAL_HASH:createHash('sha256').update('test').digest('hex'),TRIAL_DB:'https://database.test',TRIAL_GRANT:'mobile'};
  const result=await runTrial(config,'id',{action:'ask',code:'test',slot:'unlimited'},'',async(url,options)=>{
    if(url.includes('lockbox.')) return Response.json({entries:[{key:'QWEN_API_KEY',textValue:'fixture'}]});
    if(url.includes('apigateway-connections.')) return new Response();
    assert.equal(url,config.TRIAL_DB);
    assert.equal(JSON.parse(options.body).Item.id.S,'qwen-mobile');
    return Response.json({__type:'ConditionalCheckFailedException'},{status:400});
  });
  assert.match(result.error,/уже использован/);
});

test('release socket adapts deltas, aborts and never retries via HTTP',async()=>{
  const {readFileSync}=await import('node:fs');
  const {runInNewContext}=await import('node:vm');
  const source=readFileSync(new URL('../js/ai.js',import.meta.url),'utf8')
    .replace(/var YANDEX_ENDPOINT = "[^"]*";/,'var YANDEX_ENDPOINT = "https://gateway.test/";')
    .replace('var YANDEX_SOCKET = false','var YANDEX_SOCKET = true');
  let socket,count=0,submitted;
  const posted=new Promise(resolve=>{submitted=resolve});
  class Socket {
    constructor(url){assert.equal(url,'wss://gateway.test/socket');socket=this;count++;}
    send(body){assert.equal(body,'open');}
    close(){this.closed=true;}
  }
  const context={AbortController,ReadableStream,TextDecoder,TextEncoder,Response,WebSocket:Socket,setTimeout,clearTimeout,
    ChineasyPermissions:{request:()=>true,granted:()=>true},fetch:async(url,opts)=>{
      assert.equal(opts.headers['X-Chineasy-Socket'],'signed');
      assert.equal(JSON.parse(opts.body).task,'chat');
      assert.equal(url,'https://gateway.test/');
      submitted();
      return new Response(null,{status:204});
    }};
  context.window=context;
  runInNewContext(source,context);
  const frames=[];
  const ask=signal=>context.AI.ask('chat',{},{signal,onDelta:text=>frames.push(text)});
  const first=ask();
  await Promise.resolve();
  socket.onopen();
  socket.onmessage({data:JSON.stringify({channel:'signed'})});
  await posted;
  for(const frame of [{delta:'你'},{delta:'好'},{done:true}]) socket.onmessage({data:JSON.stringify(frame)});
  assert.equal((await first).text,'你好');
  assert.deepEqual(frames,['你','你好']);
  assert.ok(socket.closed);
  const stop=new AbortController();
  const next=ask(stop.signal);
  await Promise.resolve();
  stop.abort();
  await assert.rejects(next,{code:'aborted'});
  assert.ok(socket.closed);
  assert.equal(count,2);
});

import {issueSocket,verifySocket,relay} from './socket.mjs';
import {priceGuard} from './src/price.js';
test('private WSS binding rejects edits, wrong key and raw connection IDs',()=>{
  const ticket=issueSocket('service','id');
  assert.equal(verifySocket('service',ticket),'id');
  for(const candidate of [ticket+'x',ticket.slice(1),'id',null])assert.equal(verifySocket('service',candidate),null);
  assert.equal(verifySocket('other',ticket),null);
});
test('relay delivers first delta before settlement, stops on callback failure',async()=>{
  let controller;
  const input=new ReadableStream({start(c){controller=c}});
  const frames=[],abort=new AbortController();
  const work=relay(input,async frame=>frames.push(frame),abort);
  const write=f=>controller.enqueue(new TextEncoder().encode(JSON.stringify(f)+'\n'));
  write({delta:'你'});
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(frames,[{delta:'你'}]);
  write({delta:'好'});write({done:true});controller.close();
  await work;
  assert.deepEqual(frames,[{delta:'你'},{delta:'好'},{done:true}]);
  await relay(new ReadableStream({start(c){c.enqueue(new TextEncoder().encode('{"delta":"你"}'));c.close()}}),
    async()=>{throw Error('closed')},abort);
  assert.ok(abort.signal.aborted);
});
test('RUB ceiling applies before upstream and drops only older prompt turns',()=>{
  const p={model:'qwen/qwen3.8-flash',messages:[{role:'user',content:'中'.repeat(22000)},{role:'assistant',content:'a'},{role:'user',content:'今'}],max_tokens:1800};
  priceGuard(p);
  assert.equal(p.messages.length,1);
  assert.equal(p.provider.max_price.request,1);
  assert.equal(p.provider.allow_fallbacks,false);
  assert.throws(()=>priceGuard({...p,model:'other'}));
  assert.throws(()=>priceGuard({...p,max_tokens:40000}));
  const photo={...p,model:'qwen/qwen3.8-omni-flash',max_tokens:4000,messages:[{role:'user',content:[
    {type:'image_url',image_url:{url:'data:image/jpeg;base64,'+Buffer.from('ffd8ffc0000b080100020001011100ffd9','hex').toString('base64')}}]}]};
  priceGuard(photo);
  assert.equal(photo.provider.max_price.completion,60);
});
