import {checkStream} from "./transport.mjs";
const url=new URL(process.argv[2]);
if(url.protocol!=="https:" && url.hostname!=="127.0.0.1") throw Error("HTTPS required");
console.log("Transport frame offsets, ms",await checkStream(url));
if(!process.argv.includes("--local")){
  const res=await fetch(new URL("/provider",url),{redirect:"error",signal:AbortSignal.timeout(15000)});
  if(!res.ok || await res.text()!=="reachable") throw Error("Provider unreachable");
  console.log("Public model catalog reachable");
}
