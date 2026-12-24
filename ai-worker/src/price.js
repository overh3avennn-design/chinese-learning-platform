import {HttpError} from './util.js';

// RUB per million tokens, including a margin over the public quotes on 24 Dec.
// Filter at the provider too, so an expensive fallback cannot silently take over.
export function priceGuard(payload){
  const vision=payload.model==='qwen/qwen3.8-omni-flash';
  const unavailable=()=>{throw new HttpError(503,'price_limit','Не удалось подтвердить стоимость запроса.')};
  if(!vision&&payload.model!=='qwen/qwen3.8-flash') unavailable();
  const prices=vision?{prompt:20,completion:60}:{prompt:16,completion:50};
  const bytes=new TextEncoder();
  function inputBound(){
    let n=128;
    for(const message of payload.messages){
      n+=32;
      for(const part of Array.isArray(message.content)?message.content:[{text:message.content}]){
        if(typeof part.text==='string') n+=bytes.encode(part.text).length;
        else if(vision&&part.type==='image_url'){
          // The site converts each image to one JPEG strip of <=220000 pixels.
          const src=part.image_url.url;
          if(!src.startsWith('data:image/jpeg;base64,')) unavailable();
          const raw=atob(src.split(',')[1]);
          const u16=i=>raw.charCodeAt(i)*256+raw.charCodeAt(i+1);
          let ok=false;
          for(let offset=2;u16(0)===0xffd8 && offset+9<raw.length;){
            const marker=u16(offset),size=u16(offset+2);
            if(size<2||offset+size+2>raw.length||marker===0xffda)break;
            if([0xffc0,0xffc1,0xffc2].includes(marker)){
              const pixels=u16(offset+5)*u16(offset+7);
              ok=pixels>0&&pixels<=220000;
              break;
            }
            offset+=size+2;
          }
          if(!ok)unavailable();
          n+=16384;
        }else unavailable();
      }
    }
    return n;
  }
  const estimate=()=>inputBound()*prices.prompt+payload.max_tokens*prices.completion;
  // Drop oldest turns only from the copy sent to the model, never from chat history.
  while(estimate()>1000000){
    const first=payload.messages.findIndex(m=>m.role==='user');
    if(first<0||first===payload.messages.length-1)unavailable();
    payload.messages.splice(first,1);
    while(payload.messages[first]?.role==='assistant')payload.messages.splice(first,1);
  }
  payload.provider={max_price:{...prices,request:1},allow_fallbacks:false};
}
