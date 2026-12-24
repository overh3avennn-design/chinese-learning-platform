(() => {
  "use strict";
  const get = id=>document.getElementById(id);
  const status = get("status");
  let access="", until=0;
  function close() {
    access="";
    document.querySelector("[data-stop]")?.click();
    try { sessionStorage.removeItem("assistant:chat"); } catch {}
    get("chat").textContent="";
    location.replace("/trial");
  }
  window.ChineasyPermissions = {
    request:()=>!!access && Date.now()<until,
    granted:()=>!!access && Date.now()<until,
    trialAccess:()=>access
  };
  get("leave").onclick=close;
  document.addEventListener("visibilitychange",()=>{
    if(!document.hidden && until && Date.now()>=until) close();
  });
  function script(name) {
    return new Promise((resolve,reject)=>{
      const el=document.createElement("script");
      el.src="/"+name+".js";
      el.dataset.aiTrial="true";
      el.onload=resolve;
      el.onerror=reject;
      document.head.appendChild(el);
    });
  }
  get("unlock").onsubmit=async e=>{
    e.preventDefault();
    const button=get("unlock").querySelector("button");
    if(button.disabled) return;
    button.disabled=true;
    const code=get("access").value;
    get("access").value="";
    try {
      const start=Date.now();
      const res=await fetch("/trial/open",{method:"POST",redirect:"error",credentials:"omit",
        headers:{"X-Chineasy-Trial":code}});
      if(!res.ok) throw Error();
      const {remaining}=await res.json();
      until=start+remaining;
      if(!(until>Date.now())) throw Error();
      access=code;
      setTimeout(close,until-Date.now());
      await script("ai");
      const ask=AI.ask;
      AI.ask=async (task,data,opts)=>{
        status.textContent="Ожидаем ответ…";
        try {
          const answer=await ask(task,data,opts);
          const t=AI.lastTiming;
          status.textContent=(t?.firstTextMs==null?"Ответ получен целиком":"До первого текста "+t.firstTextMs+" мс")+
            " · всего "+t.totalMs+" мс";
          return answer;
        } catch(error) {
          status.textContent=error.code==="aborted"?"Генерация остановлена.":"Ответ прерван.";
          throw error;
        }
      };
      get("chat").hidden=false;
      await script("assistant");
      get("unlock").hidden=true;
      get("leave").hidden=false;
      status.textContent="Доступ до "+new Date(until).toLocaleTimeString("ru-RU")+".";
    } catch {
      access="";
      get("chat").hidden=true;
      button.disabled=false;
      status.textContent="Вход недоступен. Проверьте код и срок действия.";
    }
  };
})();
