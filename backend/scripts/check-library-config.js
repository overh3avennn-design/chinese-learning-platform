"use strict";

const files = require("../src/library-files.json");
const { libraryFile } = require("../src/library");

function parseMap(env, name) {
  let data;
  try {
    data = JSON.parse(env[name]);
  } catch {
    throw new Error(name + ": требуется JSON-объект");
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error(name + ": требуется JSON-объект");
  }
  return data;
}

async function checkLibraryConfig(env) {
  const refs = Object.keys(files);
  if (!refs.length) return;
  const bindings = parseMap(env, "LIBRARY_BINDINGS");
  const grants = parseMap(env, "LIBRARY_GRANTS");
  const credentials = { accessKeyId: env.LIBRARY_ACCESS_KEY_ID, secretAccessKey: env.LIBRARY_SECRET_ACCESS_KEY };
  if (!credentials.accessKeyId || !credentials.secretAccessKey) {
    throw new Error("Требуются LIBRARY_ACCESS_KEY_ID и LIBRARY_SECRET_ACCESS_KEY");
  }

  for (const ref of refs) {
    const users = grants[ref];
    if (!files[ref].managed && (!Array.isArray(users) || !users.length || users.some(id =>
      typeof id !== "string" || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)))) {
      throw new Error("LIBRARY_GRANTS: нужны ID аккаунтов для " + ref);
    }
    let url;
    try {
      ({ url } = libraryFile(ref, users?.[0], true, { bindings, grants, credentials }, true));
    } catch {
      throw new Error("LIBRARY_BINDINGS: проверьте объект для " + ref);
    }

    let response;
    try {
      response = await fetch(url, {
        headers: { Range: "bytes=0-0" },
        redirect: "error",
        signal: AbortSignal.timeout(10000)
      });
    } catch {
      throw new Error("Object Storage: не удалось проверить подписанный запрос для " + ref);
    }
    const ok = response.status === 206 &&
      response.headers.get("content-range") === "bytes 0-0/" + files[ref].size &&
      /^attachment\b/i.test(response.headers.get("content-disposition") || "");
    await response.body?.cancel();
    if (!ok) {
      throw new Error("Object Storage: проверьте размер, права и подпись для " + ref + " (HTTP " + response.status + ")");
    }
  }
  console.log("Проверены настройки доступа и подписанное чтение закрытых объектов: " + refs.length);
}

if (require.main === module) {
  checkLibraryConfig(process.env).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { checkLibraryConfig };
