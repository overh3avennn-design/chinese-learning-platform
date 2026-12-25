"use strict";

const uploadEndpoint = "/admin/v1/uploads/";
const acceptedUploadTypes = ".pdf,.mp3,.mp4,.jpg,.jpeg,.png,.docx,.pptx";
const pauseUpload = ms => new Promise(resolve => setTimeout(resolve,ms));

function uploadCache(account,file) {
  return "admin-upload:" + JSON.stringify([account,file.name,file.size,file.lastModified]);
}

async function transferFile(file, id, call, progress) {
  const format = file.name.split(".").pop().toLowerCase();
  const session = await call("start",{id,size:file.size,format});
  let direct = true;
  const total = Math.ceil(file.size / session.partSize);
  for (let index = 0; index < total; index++) {
    const part = file.slice(index * session.partSize,(index + 1) * session.partSize);
    const bytes = new Uint8Array(await part.arrayBuffer());
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256",bytes));
    const sum = Array.from(hash,b => b.toString(16).padStart(2,"0")).join("");
    progress(index + 1,total);
    if (index < session.parts.length) {
      if (session.parts[index] !== sum) throw new Error("file_changed");
      continue;
    }
    if (direct) {
      const permit = await call("url",{id,index,sum});
      const cancel = new AbortController();
      const timer = setTimeout(() => cancel.abort(),20000);
      try {
        const response = await fetch(permit.url,{ method:"PUT",body:part,credentials:"omit",redirect:"error",signal:cancel.signal });
        if (!response.ok) throw new Error("direct_failed");
      } catch { direct = false; }
      finally { clearTimeout(timer); }
    }
    if (!direct) {
      for (let start = 0; start < bytes.length; start += session.blockSize) {
        const block = bytes.subarray(start,start + session.blockSize);
        let str = "";
        for (let pos = 0; pos < block.length; pos += 8192) str += String.fromCharCode(...block.subarray(pos,pos+8192));
        await call("block",{id,index,sum,block:start / session.blockSize,bytes:btoa(str)});
      }
    }
    await call("verify",{id,index,sum,relay:!direct});
  }
  if (session.state === "receiving") await call("finish",{id});
}

function uploadForm(parent) {
  const box = document.createElement("form");
  const file = field(box, "Файл для закрытой зоны приёма", element("input"));
  file.type = "file";
  file.required = true;
  file.accept = acceptedUploadTypes;
  const send = element("button","Загрузить или продолжить");
  const result = element("p");
  result.setAttribute("role","status");
  box.append(send,result);
  parent.append(box);

  box.onsubmit = async event => {
    event.preventDefault();
    const selected = file.files[0];
    const account = Account.user()?.id;
    if (!selected || !account) return;
    const cache = uploadCache(account,selected);
    const id = sessionStorage.getItem(cache) || crypto.randomUUID();
    sessionStorage.setItem(cache,id);
    const call = (action, data) => {
      if (Account.user()?.id !== account || !box.isConnected) throw new Error("interrupted");
      return adminApi("POST",uploadEndpoint + action,data);
    };
    send.disabled = file.disabled = true;
    try {
      await transferFile(selected,id,call,(index,total) => {
        result.textContent = "Проверка части " + index + " из " + total;
      });
      sessionStorage.removeItem(cache);
      result.textContent = "Файл помещён в закрытую зону. ID загрузки — " + id;
    } catch (err) {
      result.textContent = err.message === "file_changed" ? "Содержимое файла изменилось. Выберите первоначальную версию." :
        "Загрузка прервана. Можно выбрать тот же файл и продолжить. " + (err.code || "");
    } finally { send.disabled = file.disabled = false; }
  };
}

function bucketInventoryControls(parent) {
  for (const bucket of ["chineasy-public","chineasy-private"]) {
    const row = element("div");
    const result = element("p");
    let cursor = "",bytes = 0,count = 0;
    const run = button("Измерить " + bucket,async () => {
      run.disabled = true;
      try {
        const part = await adminApi("GET","/admin/v1/storage/buckets?" + new URLSearchParams({bucket,cursor}));
        bytes += part.bytes; count += part.count;
        result.textContent = bucket + " · " + count + " объектов · " + bytes.toLocaleString("ru") + " байт · " +
          (part.next ? "частичный результат" : part.checked);
        cursor = part.next || "";
        run.textContent = cursor ? "Продолжить обход" : "Измерить ещё раз";
        if (!cursor) { bytes = 0; count = 0; }
      } catch (e) {
        result.textContent = e.code === "bucket_inventory_unconfigured" ? "Серверу требуется право списка объектов." : failure(e);
      } finally { run.disabled = false; }
    });
    row.append(run,result);
    parent.append(row);
  }
}

function scanControls(parent,id = "") {
  const section = element("fieldset");
  section.append(element("legend","Проверка содержимого"));
  const upload = field(section,"ID закрытой загрузки",element("input"));
  upload.value = id;
  const message = element("p");
  section.append(button("Проверить или узнать результат",async () => {
    try {
      const r = await adminApi("POST","/admin/v1/uploads/scan",{ id:upload.value.trim() });
      message.textContent = r.state === "verified" ? "Проверено · SHA-256 " + r.sha256 :
        "Проверка выполняется. Повторите запрос для просмотра результата.";
    } catch (e) { message.textContent = e.code === "scanner_unconfigured" ? "Изолированный проверяющий обработчик ещё не подключён." : failure(e); }
  }),message);
  parent.append(section);
}
