import {socketTrial} from './socket-trial.mjs';
import {createServer} from 'node:http';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {trialAccess} from './trial.mjs';
import {clientIP,probe} from './transport.mjs';
import {pathToFileURL} from 'node:url';
import {reconcile} from './reconcile.mjs';
import worker,{budget} from './src/index.js';

// Bind publicly only inside the managed container.
export function gateway(config) {
  if(config.SOCKET_TRIAL==="pr17") return socketTrial(config);
  if(config.PROBE_ONLY==='true') return createServer(probe);
  const container=config.YC_CONTAINER==='true';
  for (const key of ['QWEN_API_KEY','QWEN_BASE_URL','BUDGET_API','AI_SERVICE_KEY','ALLOWED_ORIGINS'])
    if (!config[key]) throw Error('Missing '+key);
  for (const key of ['QWEN_BASE_URL','BUDGET_API'])
    if (new URL(config[key]).protocol !== 'https:') throw Error('HTTPS required');
  if(container && config.AI_SERVICE_KEY.length<32) throw Error("Invalid service identity");
  const trial=config.AI_TRIAL==='pr17' ? trialAccess(config) : null;
  const hits = new Map();
  const env = {...config,ALLOWED_ORIGINS:config.ALLOWED_ORIGINS.replaceAll("|",","), RATE_LIMITER: {
    limit({key}) {
      const now = Date.now();
      const times = (hits.get(key) || []).filter(t => now-t < 60000);
      if (times.length >= 20 || (!hits.has(key) && hits.size >= 50000)) return {success:false};
      times.push(now);
      hits.set(key,times);
      return {success:true};
    }
  }};
  const cleanup = setInterval(()=>{
    for(const [key,times] of hits) if(Date.now()-times.at(-1)>=60000) hits.delete(key);
  },60000).unref();
  let ready, checkedAt=0, nextCheck=0;
  const server = createServer(async (req,res)=>{
    try {
      if(trial?.(req,res)) return;
      if(req.method==='GET' && req.url==='/healthz') return res.end('ok');
      if(req.method==='GET' && req.url==='/readyz'){
        if(!ready || Date.now()-checkedAt>60000){
          checkedAt=Date.now();
          ready=budget(env,'ready',{}).then(result=>result.ready===true && (!trial || result.trial===true),()=>false);
        }
        return res.writeHead(await ready?200:503,{'cache-control':'no-store'}).end();
      }
      if(req.url!=='/') return res.writeHead(404).end();
      const ip=clientIP(req.headers,container);
      if(!ip) return res.writeHead(400).end();
      if(!['GET','OPTIONS','POST'].includes(req.method)) return res.writeHead(405).end();
      const headers = new Headers({'cf-connecting-ip':ip});
      for(const h of ['origin','content-type','content-length'])
        if(req.headers[h]) headers.set(h,req.headers[h]);
      const disconnect = new AbortController();
      res.once('close',()=>{ if(!res.writableEnded) disconnect.abort(); });
      const request = new Request('https://localhost/',{method:req.method,headers,signal:disconnect.signal,
        ...(req.method==='POST'?{body:Readable.toWeb(req),duplex:'half'}:{})});
      const response=await worker.fetch(request,env);
      // At most one background history lookup per minute per active container.
      if(container && response.ok && response.headers.get('x-accel-buffering')==='no' && Date.now()>=nextCheck){
        nextCheck=Date.now()+60000;
        reconcile(env,1).catch(()=>console.warn('ai_reconcile_failed'));
      }
      res.writeHead(response.status,{...Object.fromEntries(response.headers),'cache-control':'no-store'});
      if(response.headers.get('x-accel-buffering')==='no') res.flushHeaders();
      if(response.body) await pipeline(Readable.fromWeb(response.body),res);
      else res.end();
    } catch {
      if(!res.headersSent) res.writeHead(502).end();
      else res.destroy();
    }
  });
  server.headersTimeout=10000;
  server.requestTimeout=30000;
  server.setTimeout(155000);
  server.once('close',()=>clearInterval(cleanup));
  return server;
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  const server=gateway(process.env);
  const port=Number(process.env.PORT || 8788);
  server.listen(port,process.env.YC_CONTAINER==='true'?'0.0.0.0':'127.0.0.1');
  process.once('SIGTERM',()=>server.close());
}
