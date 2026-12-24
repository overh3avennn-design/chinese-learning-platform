// Limit cleanup to fresh IDs returned by this workflow. Never adopt existing resources.
import {execFileSync} from "node:child_process";
import {existsSync,readFileSync,writeFileSync,renameSync} from "node:fs";
import {join} from "node:path";
import {pathToFileURL} from "node:url";

const valid = id=>typeof id==="string" && /^[a-z0-9]{12,32}$/.test(id);
function command(...args){
  const stdout=execFileSync("yc",[...args,"--format","json"],{encoding:"utf8",stdio:["ignore","pipe","pipe"],timeout:90000});
  return stdout.trim()?JSON.parse(stdout):null;
}
export function resources(env, yc=command){
  const {FOLDER,REGISTRY,GITHUB_RUN_ID,GITHUB_RUN_ATTEMPT,RUNNER_TEMP}=env;
  const run="pr17-"+GITHUB_RUN_ID+"-"+GITHUB_RUN_ATTEMPT;
  if(!valid(FOLDER)||!valid(REGISTRY)||!/^pr17-\d{1,20}-\d{1,4}$/.test(run))throw Error("Invalid trial scope");
  const file=join(RUNNER_TEMP,run+".json");
  const state=existsSync(file)?JSON.parse(readFileSync(file,"utf8")):{run,folder:FOLDER,registry:REGISTRY};
  if(state.run!==run || state.folder!==FOLDER || state.registry!==REGISTRY)throw Error("Wrong run");
  function save(){
    writeFileSync(file+".tmp",JSON.stringify(state),{mode:0o600});
    renameSync(file+".tmp",file);
  }
  function verify(role){
    const id=state[role];
    if(!valid(id))throw Error("Missing trial ID");
    const c=yc("serverless","container","get","--id",id);
    if(c.id!==id || c.name!==run+"-"+role || c.folder_id!==FOLDER || c.labels?.trial!==run)
      throw Error("Ownership mismatch");
    return id;
  }
  return {
    create(role){
      if(!["probe","chat"].includes(role)||state[role])throw Error("Invalid resource");
      const registry=yc("container","registry","get","--id",REGISTRY);
      if(registry.folder_id!==FOLDER || registry.id!==REGISTRY)throw Error("Wrong registry");
      const c=yc("serverless","container","create","--folder-id",FOLDER,"--name",run+"-"+role,"--labels","trial="+run);
      if(!valid(c.id))throw Error("Container creation not confirmed");
      state[role]=c.id;
      save();
      return verify(role);
    },
    publish(){
      yc("serverless","container","allow-unauthenticated-invoke","--id",verify("chat"));
    },
    pushed(digest){
      if(!/^sha256:[a-f0-9]{64}$/.test(digest)||!state.probe)throw Error("Invalid trial image");
      state.digest=digest;
      save();
    },
    cleanup(){
      if(!existsSync(file))return;
      let failed=false;
      for(const role of ["chat","probe"]){
        if(!state[role])continue;
        try {
          yc("serverless","container","delete","--id",verify(role));
          delete state[role];
          save();
        } catch {failed=true;}
      }
      if(state.digest){
        const name=REGISTRY+"/"+run;
        const images=yc("container","image","list","--registry-id",REGISTRY);
        const matches=images.filter(i=>i.name===name && i.digest===state.digest &&
          i.tags?.length===1 && i.tags[0]===run && valid(i.id));
        if(matches.length!==1)throw Error("Cannot verify exact test image");
        yc("container","image","delete","--id",matches[0].id);
        delete state.digest;
        save();
      }
      if(failed)throw Error("Incomplete cleanup");
    }
  };
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    const action=process.argv[2];
    if(!["create","publish","pushed","cleanup"].includes(action))throw Error();
    const result=resources(process.env)[action](process.argv[3]);
    if(result)console.log(result);
  }catch{
    console.error("Trial operation failed. Verify the isolated folder and cleanup by run label.");
    process.exitCode=1;
  }
}
