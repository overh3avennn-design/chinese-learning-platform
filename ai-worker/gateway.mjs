import {createServer} from 'node:http';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {isIP} from 'node:net';
import {pathToFileURL} from 'node:url';
import worker from './src/index.js';

// One process behind a local TLS proxy that overwrites X-Real-IP.
export function gateway(config) {
  for (const key of ['QWEN_API_KEY','QWEN_MODEL','QWEN_VISION_MODEL','QWEN_BASE_URL','BUDGET_API','AI_SERVICE_KEY','ALLOWED_ORIGINS'])
    if (!config[key]) throw Error('Missing '+key);
  for (const key of ['QWEN_BASE_URL','BUDGET_API'])
    if (new URL(config[key]).protocol !== 'https:') throw Error('HTTPS required');
  const hits = new Map();
  const env = {...config, RATE_LIMITER: {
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
  const server = createServer(async (req,res)=>{
    try {
      if(req.url!=='/') return res.writeHead(404).end();
      const ip=req.headers['x-real-ip'];
      if(typeof ip!=='string'||!isIP(ip)) return res.writeHead(400).end();
      if(!['GET','OPTIONS','POST'].includes(req.method)) return res.writeHead(405).end();
      const headers = new Headers({'cf-connecting-ip':ip});
      for(const h of ['origin','content-type','content-length'])
        if(req.headers[h]) headers.set(h,req.headers[h]);
      const disconnect = new AbortController();
      res.once('close',()=>{ if(!res.writableEnded) disconnect.abort(); });
      const request = new Request('https://localhost/',{method:req.method,headers,signal:disconnect.signal,
        ...(req.method==='POST'?{body:Readable.toWeb(req),duplex:'half'}:{})});
      const response=await worker.fetch(request,env);
      res.writeHead(response.status,{...Object.fromEntries(response.headers),'cache-control':'no-store'});
      if(response.headers.get('x-accel-buffering')==='no') res.flushHeaders();
      if(response.body) await pipeline(Readable.fromWeb(response.body),res);
      else res.end();
    } catch {
      if(!res.headersSent) res.writeHead(502).end();
      else res.destroy();
    }
  });
  server.once('close',()=>clearInterval(cleanup));
  return server;
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href)
  gateway(process.env).listen(8788,'127.0.0.1');
