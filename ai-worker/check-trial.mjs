const url=new URL(process.argv[2]);
if(!process.env.YC_PROBE_TOKEN || !/^https:\/\/[a-z0-9]+\.containers\.yandexcloud\.net$/.test(url.origin))
  throw Error("Invalid trial endpoint");
for(const [path,method,status] of [["/readyz","GET",200],["/trial","GET",200],["/","POST",403]]){
  const res=await fetch(new URL(path,url),{method,redirect:"error",signal:AbortSignal.timeout(25000),
    headers:{Authorization:"Bearer "+process.env.YC_PROBE_TOKEN,Origin:url.origin}});
  await res.body?.cancel();
  if(res.status!==status)throw Error("Trial safety check failed: "+path);
}
