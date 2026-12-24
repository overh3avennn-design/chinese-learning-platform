import {createHmac,timingSafeEqual} from 'node:crypto';

export async function iam(){
  const r=await fetch('http://169.254.169.254/computeMetadata/v1/instance/service-accounts/default/token',
    {headers:{'Metadata-Flavor':'Google'},redirect:'error',signal:AbortSignal.timeout(2500)});
  const token=(await r.json()).access_token;
  if(!r.ok||!token) throw Error();
  return token;
}

export function sender(id,token,request=fetch){
  const url='https://apigateway-connections.api.cloud.yandex.net/apigateways/websocket/v1/connections/'+encodeURIComponent(id)+':send';
  return async frame=>{
    const r=await request(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(4000),
      headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
      body:JSON.stringify({type:'TEXT',data:Buffer.from(JSON.stringify(frame)).toString('base64')})});
    await r.body?.cancel();
    if(!r.ok) throw Error('socket_closed');
  };
}

// A private gateway integration supplies the connection ID. Never accept a raw ID from a POST.
function mac(key,payload){
  return createHmac('sha256',key).update('ai-socket-v1:'+payload).digest('base64url');
}
export function issueSocket(key,id){
  const payload=Buffer.from(JSON.stringify([id,Date.now()])).toString('base64url');
  return payload+'.'+mac(key,payload);
}
export function verifySocket(key,value){
  if(typeof value!=='string'||!/^[-_a-zA-Z0-9]{1,256}\.[-_a-zA-Z0-9]{43}$/.test(value)) return null;
  const [payload,signature]=value.split('.');
  if(!timingSafeEqual(Buffer.from(signature),Buffer.from(mac(key,payload)))) return null;
  const [id,issued]=JSON.parse(Buffer.from(payload,'base64url'));
  return Date.now()-issued<60000 && issued<=Date.now()?id:null;
}

// One send in flight. Coalesce only while the previous frame is being acknowledged.
export function deltas(send,abort){
  let pending='',sending;
  return {
    push(text){
      if(abort.signal.aborted) return;
      pending+=text;
      if(!sending) sending=(async()=>{
        try{
          while(pending&&!abort.signal.aborted){
            const part=pending.slice(0,3000);
            pending=pending.slice(part.length);
            await send({delta:part});
          }
        }catch{abort.abort();}
        finally{sending=null;}
      })();
    },
    async drain(){await sending;}
  };
}
export async function relay(body,send,abort){
  const queue=deltas(send,abort);
  let terminal;
  // streamChat emits one complete NDJSON record per enqueue. Drain even after a
  // disconnect so the upstream abort and budget settlement can finish.
  for await(const record of body){
    const frame=JSON.parse(new TextDecoder().decode(record));
    if(typeof frame.delta==='string') queue.push(frame.delta);
    else if(frame.explanation && !abort.signal.aborted){
      try{await send(frame);}catch{abort.abort();}
    }
    else if(frame.error||frame.done) terminal=frame;
  }
  await queue.drain();
  if(!abort.signal.aborted) await send(terminal||{error:'incomplete'});
}
