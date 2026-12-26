import test from "node:test";
import assert from "node:assert/strict";
import {TASKS} from "./src/tasks.js";

const task = TASKS["translate-sentence"];
const input = (text, parts) => ({text, words:parts.map((text,id) => ({id,text}))});
const data = input("他一到家就睡觉了。", ["他","一","到家","就","睡觉","了"]);
const answer = {
  translation:'Как только он пришёл домой, он сразу лёг спать.',
  pinyin:"Tā yí dào jiā jiù shuìjiào le.",
  words:[["他","tā","он"],["一","yī","как только"],["到","dào","приходить"],
    ["家","jiā","домой"],["就","jiù","сразу же"],["睡觉","shuìjiào","спать"],["了","le","частица"]],
  grammar:[["一…就…","Действия следуют одно за другим."]]
};
const parse = (o,d=data) => task.result(JSON.stringify(o),{},d);

test("bounded input, consecutive IDs and exact coverage before reservation", () => {
  const messages = task.messages(data);
  assert.deepEqual(JSON.parse(messages[1].content).words[2],[2,"到家"]);
  task.messages(input("我".repeat(500),Array(500).fill("我")));
  for (const invalid of [input("我".repeat(501),Array(501).fill("我")),
    input("我！你",["我你"]),input("你我",["我","你"]),input("我",[]),
    {text:"他",words:[{text:"他",id:2}]},input("hello",["hello"])])
    assert.throws(() => task.messages(invalid),{status:400});
});

test("split quoted strings and arrays, emit translation before analysis and validate corrections", () => {
  const stream = task.stream(data), seen = [];
  const value = {...answer,translation:'Он сказал: "тест }" \\ OK',note:"Фрагмент."};
  for (const char of JSON.stringify(value)) stream.push(char,r=>seen.push(r));
  stream.finish("stop",r=>seen.push(r));
  assert.deepEqual(seen.map(r=>Object.keys(r).length),[1,2,3,4,5]);
  assert.equal(seen[0].translation,value.translation);
  assert.deepEqual(seen.at(-1).words[4],{id:4,text:"就",meaning:"сразу же",pinyin:"jiù"});
});

test("no lost, moved, added or cross-punctuation words, malformed fields or extra patterns", () => {
  for (const words of [answer.words.slice(1),answer.words.toReversed(),[...answer.words,answer.words[0]],
    [],[null],null,[["他","tā",""]]])
    assert.throws(()=>parse({...answer,words}),{status:502});
  assert.throws(()=>parse(answer,input("他一到家就睡。觉了。",[])),{status:502});
  for (const extra of [{pinyin:null},{translation:[]},{grammar:Array(4).fill(answer.grammar[0])},{note:3}])
    assert.throws(()=>parse({...answer,...extra}),{status:502});
  assert.deepEqual(parse({...answer,grammar:[]}).grammar,[]);
});

test("a broken tail or length limit cannot retract or cache a valid translation", () => {
  const stream = task.stream(data), seen = [];
  stream.push('{"translation":"Перевод","pinyin":"tā","words":[[',r=>seen.push(r));
  for (const reason of ["stop","length"]) assert.throws(()=>stream.finish(reason,()=>assert.fail()));
  assert.equal(seen[0].translation,"Перевод");
  assert.equal(seen.at(-1).words,undefined);
});

test("register is optional, allowlisted and independent of the translation", () => {
  const d = input("牛逼！", ["牛逼"]);
  const value = {translation:"Охуенно!",pinyin:"Niúbī!",words:[["牛逼","niúbī","охуенно"]],
    register:"грубое, сленг, <b>текст</b>",grammar:[]};
  const seen = [], stream = task.stream(d);
  for (const c of JSON.stringify(value)) stream.push(c,r=>seen.push(r));
  stream.finish("stop",r=>seen.push(r));
  assert.ok(seen.every(r=>r.translation === value.translation));
  assert.equal(seen.at(-1).register,"сленг, нецензурное");
  assert.equal(seen.at(-1).words[0].meaning,"охуенно");
  assert.equal(parse({...answer,register:"<b>грубое</b>"}).register,undefined);
  assert.equal(parse({...answer,register:"Разговорное"}).register,"разговорное");
  assert.equal(parse({...answer,register:["unknown"]}).register,undefined);
  assert.throws(()=>parse({...value,words:[["牛","niú","бык"]]},d),{status:502});
});

test("shared characters and Russian substrings do not imply profanity", () => {
  for (const [text,parts,translation] of [
    ["他逼我走。",["他","逼","我","走"],"Он заставил меня уйти."],
    ["我操作电脑。",["我","操作","电脑"],"Я работаю за компьютером."],
    ["牛逼近了。",["牛","逼近","了"],"Бык приблизился."],
    ["他妈妈来了。",["他妈妈","来","了"],"Его мама пришла."],
    ["船在海上。",["船","在","海上"],"Паруса корабля видны в море."]
  ]) {
    const d = input(text,parts);
    const messages = task.messages(d);
    assert.equal(messages.length,2);
    assert.doesNotMatch(messages[0].content,/долбоёб|блядь|охуенно|卧槽/);
    const result = parse({translation,pinyin:"pīn",words:parts.map(w=>[w,"pīn","слово"]),grammar:[]},d);
    assert.equal(result.register,undefined);
  }
});

test("lexical cues respect the submitted boundaries and stay out of ordinary requests", () => {
  const system = (text,words)=>task.messages(input(text,words))[0].content;
  const ordinary = system("他的手机",["他","的","手机"]);
  assert.equal(ordinary,system("我昨天去了学校。",["我","昨天","去","了","学校"]));
  assert.match(system("他妈的手机",["他妈","的","手机"]),/принадлежность/);
  assert.match(system("你他妈在干什么？",["你","他妈","在","干什么"]),/усилитель/);
  assert.match(system("放屁",["放屁"]),/оба значения/);
  assert.match(system("他在放屁。",["他","在","放屁"]),/буквальное/);
});
