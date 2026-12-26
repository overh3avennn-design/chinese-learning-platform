import test from 'node:test';
import assert from 'node:assert/strict';
import { TASKS } from './src/tasks.js';
import { explanationStream } from './src/explanation.js';
import { relay } from './socket.mjs';
import worker from './src/index.js';

const task=TASKS['explain-word'];
const data={word:'好'};
const answer={
  meaning:'Значение "A", скобки { } и обратная косая черта \\',
  pinyin:'hǎo',partOfSpeech:'прилагательное',
  examples:[1,2,3].map(n=>({zh:'好'+n,pinyin:'hǎo',ru:'пример '+n})),
  synonyms:[1,2,3].map(n=>({word:'良'+n,pinyin:'liáng',difference:'отличие '+n})),
  note:'Сочетание'
};
const modelText=JSON.stringify(answer).replace('З','\\u0417');

test('split escapes, nested arrays, reordered fields and fenced JSON produce only complete sections',()=>{
  for(const input of [modelText,'```json\n'+modelText+'\n```',JSON.stringify({examples:answer.examples,...answer})]){
    const parser=explanationStream(task,data);
    const updates=[];
    const publish=result=>updates.push(result);
    for(const c of input) parser.push(c,publish);
    parser.finish('stop',publish);
    assert.deepEqual(updates.at(-1),{word:data.word,...answer});
    for(const value of updates){
      assert.equal(value.meaning,answer.meaning);
      assert.deepEqual(value.examples,answer.examples.slice(0,value.examples.length));
      assert.deepEqual(value.synonyms,answer.synonyms.slice(0,value.synonyms.length));
    }
    assert.ok(updates.some(value=>value.synonyms.length===1));
    if(input===modelText)assert.deepEqual(updates.map(r=>r.examples.length),[0,0,0,1,2,3,3,3,3,3]);
  }
});

test('partial fields, truncation and invalid JSON are never accepted as a final answer',()=>{
  const parser=explanationStream(task,data);
  const updates=[];
  parser.push('{"meaning":"строка',r=>updates.push(r));
  assert.equal(updates.length,0);
  parser.push('","examples":[{"zh":"你","ru":"',r=>updates.push(r));
  assert.equal(updates.length,1);
  assert.equal(updates[0].examples.length,0);
  assert.throws(()=>parser.finish('length',()=>assert.fail()));
  assert.throws(()=>parser.finish('stop',()=>assert.fail()));
});

for (const [name,input,modelText,firstField,expected] of [
  ['explain-word',data,JSON.stringify(answer),'meaning',{...data,...answer}],
  ['translate-sentence',{text:'你好！',words:[{id:0,text:'你好'}]},
    JSON.stringify({translation:'Привет!',pinyin:'Nǐ hǎo!',words:[['你好','nǐ hǎo','привет']],grammar:[]}),
    'translation',{translation:'Привет!',pinyin:'Nǐ hǎo!',words:[{id:0,text:'你好',pinyin:'nǐ hǎo',meaning:'привет'}],grammar:[]}]
]) test(name+': one upstream POST, early WSS snapshot, no raw JSON, one reservation and settlement',async t=>{
  const original=globalThis.fetch;
  t.after(()=>{globalThis.fetch=original});
  const actions=[], frames=[];
  let posts=0,controller,first;
  const observed=new Promise(resolve=>{first=resolve});
  const encoder=new TextEncoder();
  const write=s=>controller.enqueue(encoder.encode(s));
  const delta=text=>write('data: '+JSON.stringify({id:'gen_test',choices:[{delta:{content:text}}]})+'\n\n');
  globalThis.fetch=async (url,options)=>{
    const payload=JSON.parse(options.body);
    if(new URL(url).hostname==='budget.test'){
      actions.push([new URL(url).searchParams.get('r').split('/').pop(),payload.cost]);
      return Response.json({model:'qwen/qwen3.8-flash'});
    }
    posts++;
    assert.equal(payload.model,'qwen/qwen3.8-flash');
    assert.equal(payload.stream,true);
    assert.equal(payload.response_format.type,'json_object');
    assert.deepEqual(payload.reasoning,{effort:"none"});
    return new Response(new ReadableStream({start(c){controller=c}}),{headers:{'content-type':'text/event-stream'}});
  };
  const origin='https://site.test';
  const env={AI_SERVICE_KEY:'s'.repeat(32),QWEN_API_KEY:'fake',QWEN_BASE_URL:'https://provider.test',
    BUDGET_API:'https://budget.test',YC_CONTAINER:'true',YC_SOCKET:'true',ALLOWED_ORIGINS:origin,QWEN_REASONING:'none'};
  const r=await worker.fetch(new Request(origin,{method:'POST',headers:{origin},
    body:JSON.stringify({task:name,data:input,stream:true})}),env);
  assert.equal(r.status,200);
  const done=relay(r.body,async f=>{frames.push(f);first()},new AbortController());
  await new Promise(resolve=>setImmediate(resolve));
  const split=modelText.indexOf(',"pinyin"');
  delta(modelText.slice(0,split));
  await observed;
  assert.equal(frames[0].explanation[firstField],expected[firstField]);
  if (name === "explain-word") assert.equal(frames[0].explanation.examples.length,0);
  else assert.deepEqual(frames[0].explanation,{translation:expected.translation});
  for(const char of modelText.slice(split))delta(char);
  write('data: {"choices":[{"finish_reason":"stop"}],"usage":{"cost_rub":"0.015"}}\n\ndata: [DONE]\n\n');
  controller.close();
  await done;
  assert.equal(posts,1);
  assert.deepEqual(actions,[['reserve',undefined],['track',undefined],['settle',2]]);
  assert.ok(frames.every(f=>!('delta' in f)));
  assert.deepEqual(frames.at(-2).explanation,expected);
  assert.equal(frames.at(-1).done,true);
  assert.deepEqual(Object.keys(frames.at(-1).timing).sort(),
    ['firstSectionMs','generationMs','providerHeadersMs','reserveMs','settleMs','ttftMs']);
});

test('a provider returning one complete response is not replayed as multiple fragments',()=>{
  const parser=explanationStream(task,data);
  const frames=[];
  parser.push(modelText,value=>frames.push(value));
  parser.finish('stop',value=>frames.push(value));
  assert.deepEqual(frames,[{...data,...answer}]);
});

test('text learning tasks use effort none while notebook vision keeps its existing parameters',async t=>{
  const original=globalThis.fetch;
  t.after(()=>{globalThis.fetch=original});
  const origin='https://site.test';
  const env={AI_SERVICE_KEY:'s'.repeat(32),QWEN_API_KEY:'fake',QWEN_BASE_URL:'https://provider.test',
    BUDGET_API:'https://budget.test',YC_CONTAINER:'true',YC_SOCKET:'true',ALLOWED_ORIGINS:origin,
    QWEN_REASONING:'none',QWEN_VISION_REASONING:'none'};
  for(const [name,input,expected] of [
    ['explain-word',data,{effort:'none'}],
    ['translate-sentence',{text:'你好。',words:[{id:0,text:'你好'}]},{effort:'none'}],
    ['chat',{messages:[{role:'user',content:'你好'}]},{effort:'none'}],
    ['check-cards',{words:[{hanzi:'好'}]},{effort:'none'}],
    ['notebook-cards',{image:'data:image/jpeg;base64,'+Buffer.from('ffd8ffc0000b080100020001011100ffd9','hex').toString('base64')},{enabled:false}]
  ]){
    const sent=[];
    globalThis.fetch=async (url,options)=>{
      if(new URL(url).hostname==='budget.test')
        return Response.json({model:TASKS[name].model==='vision'?'qwen/qwen3.8-omni-flash':'qwen/qwen3.8-flash'});
      sent.push(JSON.parse(options.body).reasoning);
      return new Response(null,{status:503});
    };
    await worker.fetch(new Request(origin,{method:'POST',headers:{origin},
      body:JSON.stringify({task:name,data:input})}),env);
    assert.deepEqual(sent,[expected],name);
  }
});
