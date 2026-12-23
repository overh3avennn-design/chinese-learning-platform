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
  vm.runInNewContext(readFileSync(new URL('../js/ai.js',import.meta.url),'utf8'),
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
