import {createServer} from 'node:http';
import {createHash,timingSafeEqual} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {setTimeout as delay} from 'node:timers/promises';
import {readCompletion} from './src/stream.js';
import {kopecks} from './src/cost.js';

const page=readFileSync(new URL('./socket.html.in',import.meta.url));
const prompt='Кратко объясни по-русски разницу между 不 и 没. Дай по одному примеру на китайском.';
const model='qwen/qwen3.8-flash';

async function iam(){
  const r=await fetch('http://169.254.169.254/computeMetadata/v1/instance/service-accounts/default/token',
    {headers:{'Metadata-Flavor':'Google'},redirect:'error',signal:AbortSignal.timeout(2500)});
  const token=(await r.json()).access_token;
  if(!r.ok||!token) throw Error();
  return token;
}

export async function runTrial(config,id,msg,token,request=fetch){
  const headers={Authorization:'Bearer '+token,'Content-Type':'application/json'};
  const call=(url,options={})=>request(url,{headers,redirect:'error',signal:AbortSignal.timeout(3500),...options});
  const send=async frame=>{
    const r=await call('https://apigateway-connections.api.cloud.yandex.net/apigateways/websocket/v1/connections/'+encodeURIComponent(id)+':send',
      {method:'POST',body:JSON.stringify({type:'TEXT',data:Buffer.from(JSON.stringify(frame)).toString('base64')})});
    if(!r.ok) throw Error();
    await r.body?.cancel();
  };
  if(msg.action==='probe'){
    for(let i=1;i<=3;i++){
      if(i>1) await delay(700);
      await send({probe:i});
    }
    return {done:true};
  }
  if(msg.action!=='ask'||typeof msg.code!=='string'||
    !timingSafeEqual(createHash('sha256').update(msg.code).digest(),Buffer.from(config.TRIAL_HASH,'hex')))
    return {error:'Неверный код доступа.'};
  const secret=await call('https://payload.lockbox.api.cloud.yandex.net/lockbox/v1/secrets/'+config.TRIAL_SECRET+'/payload');
  const key=secret.ok && (await secret.json()).entries?.find(e=>e.key==='QWEN_API_KEY')?.textValue?.trim();
  if(!key) return {error:'Ключ Polza в Lockbox пока недоступен. Запрос не отправлен.'};
  const put=opts=>call(config.TRIAL_DB,{method:'POST',headers:{...headers,'Content-Type':'application/x-amz-json-1.0',
    'X-Amz-Target':'DynamoDB_20120810.PutItem'},body:JSON.stringify({TableName:'trial',...opts})});
  // One reservation per server-assigned slot, including cold starts and ambiguous failures.
  const slot=config.TRIAL_GRANT==='mobile'?'qwen-mobile':'qwen-pr17';
  const item={id:{S:slot},started:{N:String(Date.now())},model:{S:model}};
  await send({status:'Проверяем одноразовый допуск…'});
  const claim=await put({Item:item,ConditionExpression:'attribute_not_exists(id)'});
  if(!claim.ok) return {error:(await claim.json()).__type?.endsWith('ConditionalCheckFailedException')?
    'Допуск уже использован. Повторного списания нет.':'Хранилище недоступно. Запрос не отправлен.'};
  const abort=new AbortController();
  const r=await call('https://polza.ai/api/v1/chat/completions',{method:'POST',
    headers:{...headers,Authorization:'Bearer '+key},signal:AbortSignal.any([abort.signal,AbortSignal.timeout(18000)]),
    body:JSON.stringify({model,messages:[{role:'user',content:prompt}],max_tokens:160,reasoning:{enabled:false},
      stream:true,stream_options:{include_usage:true}})});
  if(!r.ok) return {error:'Polza вернула HTTP '+r.status+'. Повтора не будет.'};
  let pending='',sending,usage={};
  function delta(text){
    pending+=text;
    if(!sending) sending=(async()=>{
      while(pending){
        const part=pending;
        pending='';
        await send({delta:part});
      }
    })().catch(()=>abort.abort()).finally(()=>{sending=null;});
  }
  const finish=await readCompletion(r.body,delta,value=>Object.assign(usage,value));
  await sending;
  if(usage.generationId) item.generation={S:usage.generationId};
  if(kopecks(usage.cost_rub)!==null) item.rub={S:String(usage.cost_rub)};
  item.finish={S:finish};
  const receipt=await put({Item:item});
  if(!receipt.ok||abort.signal.aborted) throw Error();
  return {done:true,rub:item.rub?.S,truncated:finish==='length'};
}

export function socketTrial(config){
  if(!/^[a-f0-9]{64}$/.test(config.TRIAL_HASH)||!/^https:\/\/docapi\.serverless\.yandexcloud\.net\//.test(config.TRIAL_DB)||
    !/^[a-z0-9]{20}$/.test(config.TRIAL_SECRET)||!(Date.parse(config.TRIAL_END)>0)) throw Error('Invalid trial configuration');
  return createServer(async(req,res)=>{
    res.setHeader('Cache-Control','no-store');
    if(Date.now()>=Date.parse(config.TRIAL_END)) return res.writeHead(410).end('Trial expired');
    if(req.url==='/trial'&&req.method==='GET'){
      res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src wss://"+config.TRIAL_HOST+"; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
      return res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'}).end(page);
    }
    const id=req.headers['x-yc-apigateway-websocket-connection-id'];
    if(req.url!=='/socket'||!id||req.headers['x-yc-apigateway-websocket-event-type']!=='MESSAGE') return res.writeHead(403).end();
    res.setHeader('Content-Type','application/json');
    try{
      let body='';
      for await(const part of req){body+=part;if(body.length>256) throw Error();}
      const message=JSON.parse(body);
      res.end(JSON.stringify(await runTrial(config,id,message,await iam())));
    }catch{res.end(JSON.stringify({error:'Ошибка шлюза. Автоматический повтор отключён.'}));}
  });
}
