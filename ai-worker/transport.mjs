import {isIP} from "node:net";
import {setTimeout as delay} from "node:timers/promises";

// Direct Yandex HTTPS endpoint only. YC appends the caller to any untrusted prefix.
// In VM mode only the local TLS proxy may set X-Real-IP.
export function clientIP(headers, container) {
  const ip = container ? headers["x-forwarded-for"]?.split(",").at(-1).trim() : headers["x-real-ip"];
  if (!isIP(ip || "")) return null;
  return ip.includes(":") ? new URL("http://["+ip+"]/").hostname.slice(1,-1) : ip;
}

// Isolated test revision, no secrets, no prompts, no chat endpoint.
export async function probe(req,res) {
  if(req.method!=="GET") return res.writeHead(405).end();
  if(req.url==="/healthz") return res.end("probe");
  if(req.url==="/provider"){
    try {
      const result=await fetch("https://polza.ai/api/v1/models",{
        redirect:"error",signal:AbortSignal.timeout(6000)});
      await result.body?.cancel();
      if (result.ok) return res.end("reachable");
    } catch {}
    return res.writeHead(503).end();
  }
  if(req.url!=="/stream") return res.writeHead(404).end();
  res.writeHead(200,{"content-type":"application/x-ndjson","cache-control":"no-store, no-transform",
    "x-accel-buffering":"no"});
  for(const n of [1,2,3]){
    if(res.destroyed) return;
    res.write(JSON.stringify({n})+"\n");
    if(n<3) await delay(700);
  }
  res.end();
}

export async function checkStream(base, fetcher=fetch) {
  const res=await fetcher(new URL("/stream",base),{redirect:"error",signal:AbortSignal.timeout(15000)});
  if(!res.ok) throw Error("Probe HTTP "+res.status);
  const times=[];
  let buffer="";
  for await (const chunk of res.body) {
    buffer+=Buffer.from(chunk).toString("ascii");
    const lines=buffer.split("\n");
    buffer=lines.pop();
    for(const line of lines){
      if(JSON.parse(line).n!==times.length+1) throw Error("Unexpected probe");
      times.push(performance.now());
    }
  }
  if(buffer || times.length!==3 || times[1]-times[0]<300 || times[2]-times[1]<300)
    throw Error("Stream buffered or incomplete");
  return times.map(t=>Math.round(t-times[0]));
}
