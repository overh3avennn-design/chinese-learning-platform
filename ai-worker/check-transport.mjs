import {checkStream} from "./transport.mjs";
const url=new URL(process.argv[2]);
if(url.protocol!=="https:" && url.hostname!=="127.0.0.1") throw Error("HTTPS required");
const privateProbe=process.argv.includes("--private");
if(privateProbe && (!process.env.YC_PROBE_TOKEN || !/^https:\/\/[a-z0-9]+\.containers\.yandexcloud\.net$/.test(url.origin)))
  throw Error("Invalid probe destination");
const request=(path,options)=>fetch(path,{...options,
  headers:privateProbe ? {Authorization:"Bearer "+process.env.YC_PROBE_TOKEN} : {}});
console.log("Transport frame offsets, ms",await checkStream(url,request));
if(!process.argv.includes("--local")){
  const res=await request(new URL("/provider",url),{redirect:"error",signal:AbortSignal.timeout(15000)});
  if(!res.ok || await res.text()!=="reachable") throw Error("Provider unreachable");
  console.log("Public model catalog reachable");
}
