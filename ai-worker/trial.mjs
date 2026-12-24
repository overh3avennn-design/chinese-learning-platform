import {readFileSync} from "node:fs";
import {createHash,timingSafeEqual} from "node:crypto";

const read = path => readFileSync(new URL(path,import.meta.url),"utf8");
const digest = value => createHash("sha256").update(value).digest();

// Only enabled on the temporary trial revision. A URL alone must never authorize a model call.
export function trialAccess(config) {
  const expiry = Date.parse(config.TRIAL_EXPIRES);
  const code = config.TRIAL_ACCESS;
  if (!Number.isFinite(expiry) || expiry>Date.now()+3600000 ||
      !/^[A-Za-z0-9_-]{32,128}$/.test(code || "") ||
      [config.AI_SERVICE_KEY,config.QWEN_API_KEY].includes(code) ||
      !/^https:\/\/[a-z0-9.-]+$/.test(config.ALLOWED_ORIGINS))
    throw Error("Invalid trial configuration");
  const expected = digest(code);
  const template = read("../assistant/index.html");
  const layout = template.slice(template.indexOf('<div class="layout">'),template.indexOf('<footer'))
    .replace(/<nav[\s\S]*?<\/nav>/,"")
    .replace(/<a [^>]+>словарём<\/a>/,"словарём")
    .replace("Войдите в аккаунт, чтобы сохранять историю чатов.","История доступна только в этой вкладке до завершения теста.");
  const files = new Map([
    ["/trial",["text/html",read("./trial.html.in").replace("<!-- assistant -->",()=>layout)]],
    ["/trial.js",["text/javascript",read("./trial.js")]],
    ["/ai.js",["text/javascript",read("../js/ai.js")]],
    ["/assistant.js",["text/javascript",read("../js/assistant.js")]],
    ["/trial.css",["text/css",["theme","style","assistant"].map(name=>read("../css/"+name+".css")).join("\n")]]
  ]);
  return (req,res)=>{
    res.setHeader("Cache-Control","no-store");
    res.setHeader("Referrer-Policy","no-referrer");
    res.setHeader("X-Content-Type-Options","nosniff");
    res.setHeader("X-Robots-Tag","noindex, nofollow");
    res.setHeader("Content-Security-Policy","default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
    if(Date.now()>=expiry) return res.writeHead(410).end();
    const file = files.get(req.url);
    if(req.method==="GET" && file)
      return res.writeHead(200,{"content-type":file[0]+"; charset=utf-8"}).end(file[1]);
    if(req.method!=="POST") return;
    const token = req.headers["x-chineasy-trial"];
    if(req.headers.origin!==config.ALLOWED_ORIGINS || typeof token!=="string" ||
       token.length>128 || !timingSafeEqual(expected,digest(token)))
      return res.writeHead(403).end();
    if(req.url==="/trial/open")
      return res.writeHead(200,{"content-type":"application/json"}).end(JSON.stringify({remaining:expiry-Date.now()}));
  };
}
