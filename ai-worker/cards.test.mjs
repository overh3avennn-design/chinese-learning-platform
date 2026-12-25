import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { TASKS } from './src/tasks.js';

const script = name => readFileSync(new URL('../js/'+name+'.js', import.meta.url),'utf8');
const read = words => TASKS['notebook-cards'].result(JSON.stringify({words}),{}).words;
const check = (words, rows) => TASKS['check-cards'].result(JSON.stringify({words:rows}),{}, {words});

test('missing, extra, duplicate and reordered results cannot move a translation to another card',()=>{
  const words=[{hanzi:'家'},{hanzi:'人'},{hanzi:'好'}];
  const a={id:0,hanzi:'家',translation:'дом'}, b={id:2,hanzi:'好',translation:'хорошо'};
  const r=check(words,[b,{id:5,hanzi:'猫'},a]);
  assert.equal(r.checked,2);
  assert.deepEqual(r.words.map(w=>w.translation),['дом','','хорошо']);
  assert.equal(check(words,[a,a,{...b,id:1}]).checked,0);
  assert.equal(check(words,[{...a,id:undefined}]).checked,0);
});

test('unreadable handwriting and ambiguous syllables remain unresolved, corrections preserve the original',()=>{
  const words=read([{hanzi:'口？',translation:'рот'},{pinyin:'shì'},{hanzi:'女',pinyin:'nu'}]);
  assert.deepEqual(words[0].unsure,['hanzi']);
  const r=check(words,words.map((w,id)=>({...w,id,hanzi:w.hanzi||'是',suggest:{pinyin:'nǚ'}})));
  assert.deepEqual(r.words.map(w=>w.hanzi),['','','女']);
  assert.equal(r.words[2].pinyin,'nu');
  assert.equal(r.words[2].suggest.pinyin,'nǚ');
});

function cards(){
  const window={};
  const document={createElement:()=>({getContext:()=>({fillRect(){},drawImage(){}}),toDataURL:()=>''})};
  runInNewContext(script('ai-cards'),{window,document});
  return window.AICards;
}

test('columns span strips, duplicates collapse, similar words and polyphonic readings survive',()=>{
  const row=(hanzi,column,pinyin='')=>({hanzi,column,pinyin,translation:''});
  const result=cards()._merge([
    read([row('行',2,'háng'),row('学生',1),row('学习',1)]),
    read([row('学习',1),row('学问',1),row('行',2,'xíng'),row('学生',2)])
  ]);
  assert.equal(result.map(w=>w.hanzi+w.pinyin).join(','),'学生,学习,学问,行háng,行xíng');
});

test('near-threshold photos avoid a second request, all strips respect the pixel cap',()=>{
  const { _strips }=cards();
  assert.equal(_strips({width:640,height:350}).length,1);
  for(const height of [343,700,1400,8000]){
    const parts=_strips({width:640,height});
    assert.ok(parts.length<=6);
    for(const {canvas} of parts) assert.ok(canvas.width*canvas.height<=220000);
  }
});

const tick=()=>new Promise(resolve=>setImmediate(resolve));
function client(){
  const state={allowed:true,posts:[],user:{}};
  const account={user:()=>state.user,api:()=>new Promise(resolve=>state.issue=()=>resolve({token:'test'}))};
  const window={Account:account,ChineasyPermissions:{request:()=>state.allowed,granted:()=>state.allowed},
    AbortController,ReadableStream,TextDecoder};
  class Socket{
    constructor(){state.socket=this;}
    close(){this.closed=true;}
    frame(value){this.onmessage({data:JSON.stringify(value)});}
  }
  runInNewContext(script('ai'),{window,Account:account,WebSocket:Socket,AbortController,ReadableStream,
    TextDecoder,TextEncoder,Response,setTimeout,clearTimeout,fetch:async(url,opts)=>{
      state.posts.push(JSON.parse(opts.body));return new Response(null,{status:204});
    }});
  state.ask=signal=>window.AI.ask('chat',{messages:[{content:'你好'}]},{onDelta(){},signal});
  return state;
}

test('socket opens alongside the ticket, only one POST after both are ready',async()=>{
  for(const ticketFirst of [true,false]){
    const c=client(), answer=c.ask();
    await tick();
    const channel=()=>c.socket.frame({channel:'signed'});
    (ticketFirst?c.issue:channel)();
    await tick();
    assert.equal(c.posts.length,0);
    (ticketFirst?channel:c.issue)();
    await tick();
    assert.equal(c.posts.length,1);
    assert.equal(c.posts[0].ticket,'test');
    c.socket.frame({delta:'你'});c.socket.frame({delta:'好'});c.socket.frame({done:true});
    assert.equal((await answer).text,'你好');
    assert.ok(c.socket.closed);
  }
});

test('no socket before consent, no POST on revocation, account switch or abort',async()=>{
  const denied=client();denied.allowed=false;
  await assert.rejects(denied.ask(),{code:'permission'});
  assert.equal(denied.socket,undefined);
  for(const mode of ['permission','session','aborted']){
    const c=client(),ctrl=new AbortController();
    const done=assert.rejects(c.ask(ctrl.signal),{code:mode});
    await tick();
    c.socket.frame({channel:'signed'});
    if(mode==='session')c.user={};
    if(mode==='permission')c.allowed=false;
    if(mode==='aborted')ctrl.abort();
    c.issue();
    await done;
    assert.ok(c.socket.closed);
    assert.equal(c.posts.length,0);
  }
});

test('tone marks returned in the main field become a suggestion, retaining the source and translation',()=>{
  const source=[{hanzi:'女儿',pinyin:'nu er'}];
  const r=check(source,[{id:0,hanzi:'女儿',pinyin:"nǚ'ér",translation:'дочь'}]);
  assert.equal(r.checked,1);
  assert.equal(r.words[0].translation,'дочь');
  assert.equal(r.words[0].pinyin,'nu er');
  assert.equal(r.words[0].suggest.pinyin,"nǚ'ér");
  assert.equal(check(source,[{id:0,hanzi:'女儿',pinyin:'nán',translation:'сын'}]).checked,0);
});

test('parallel photo strips share only authentication, not their data or their responses',async()=>{
  let tickets=0,issue;
  const account={user:()=>1,api:()=>{tickets++;return new Promise(resolve=>issue=resolve)}};
  const window={Account:account,ChineasyPermissions:{request:()=>true,granted:()=>true},AbortController};
  runInNewContext(script('ai'),{window,Account:account,AbortController,setTimeout,clearTimeout,
    fetch:async(url,opts)=>Response.json({ok:true,result:JSON.parse(opts.body).data.image})});
  const requests=['A','B','C'].map(image=>window.AI.ask('notebook-cards',{image}));
  await tick();
  assert.equal(tickets,1);
  issue({token:'test'});
  assert.deepEqual(await Promise.all(requests),['A','B','C']);
});

test('omitted repeat column labels continue the current list across rows',()=>{
  const words=read([{hanzi:'女儿'},{hanzi:'天气',column:2},{hanzi:'工作'}]);
  assert.deepEqual(words.map(w=>w.column),[1,2,2]);
});
