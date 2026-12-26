/* Обращения сайта к нейросети Qwen. Общий адрес для чата, словаря и карточек
   задан ниже (сервер в ai-worker/): там системные промпты, модели, лимиты и
   ключ API. Сайт присылает только название задачи и её данные.

   AI.ask(task, data, { signal, timeout }) → Promise(result)
     Ошибка — Error с полями code и message; message по-русски, его можно
     показывать как есть. code "aborted" — запрос отменили сами.
   AI.reachable(timeout) → Promise(true | false) — отвечает ли сервер ИИ
     с кэшированием на минуту.
   AI.explainWord(word, { pinyin, gloss, onUpdate }) → Promise({ word, pinyin,
     partOfSpeech, meaning, examples: [{ zh, pinyin, ru }],
     synonyms: [{ word, pinyin, difference }], note }) — объяснение слова;
     пиньинь и перевод из словаря помогают выбрать нужное значение.
   AI.markdown(text) → HTML ответа нейросети; AI.inline(text) — то же для
     одной строки, AI.text(text) — просто текст. Безопасно: текст сначала
     экранируется целиком, а потом из разметки markdown собираются наши
     теги, так что теги из ответа в страницу не попадают. Китайский текст
     обёрнут в <span class="zh" lang="zh-CN"> — свой шрифт и цвет.

   Подключается до скрипта раздела: <script src="../js/ai.js"></script>. */
(function () {
  "use strict";

  // Only release configuration may select the recipient. No runtime fallback or retry.
  var YANDEX_ENDPOINT = "https://d5d485i4deb7s1h3bqj3.pzzsjmlr.apigw.yandexcloud.net/";
  var YANDEX_SOCKET = true; // Enable only for a release gateway supporting /socket and HTTPS.
  var trial = window.document?.currentScript?.dataset.aiTrial === "true";
  var ENDPOINT = trial ? "/" : YANDEX_ENDPOINT || "https://chinese-ai.overh3avennn.workers.dev/";
  if (YANDEX_ENDPOINT && !/^https:\/\/[a-z0-9.-]+\/$/.test(YANDEX_ENDPOINT))
    throw new Error("Некорректный адрес сервера ИИ");
  var TIMEOUT = 130000;     // воркер ждёт нейросеть до 90–120 с

  function fail(code, message) {
    var err = new Error(message);
    err.code = code;
    return err;
  }

  var cachedTicket, pendingTicket;
  function identity() {
    var user = window.Account && Account.user();
    if (!user) { pendingTicket = cachedTicket = null; return Promise.resolve({}); }
    if (cachedTicket && cachedTicket.user === user && cachedTicket.until > Date.now())
      return Promise.resolve(cachedTicket);
    // Parallel strips of one photo can share the same in-flight ticket request.
    if (pendingTicket && pendingTicket.user === user) return pendingTicket.promise;
    var until = Date.now() + 60000;
    var pending = {user:user};
    pending.promise = Account.api("POST", "/ai/ticket", {}).then(function (session) {
      if (!session.token || Account.user() !== user || pendingTicket !== pending) throw fail("session", "Аккаунт изменился.");
      return cachedTicket = { user: user, token: session.token, until: until };
    }).finally(function () {
      if (pendingTicket === pending) pendingTicket = null;
    });
    pendingTicket = pending;
    return pending.promise;
  }

  // Same frames as the HTTP stream, with no second POST on a socket failure.
  function socketResponse(sessionReady, makeBody, signal, metrics, start, structured) {
    var ws = new WebSocket(ENDPOINT.replace(/^https:/, "wss:") + "socket");
    var encoder = new TextEncoder();
    var dispose, submitted = false, closed = false, channel, session;
    var stream = new ReadableStream({
      start: function (controller) {
        function close() {
          closed = true;
          if (signal) signal.removeEventListener("abort", interrupt);
          ws.onclose = ws.onerror = ws.onmessage = ws.onopen = null;
          ws.close();
        }
        function interrupt() {
          if (closed) return;
          close();
          controller.error(fail("incomplete", "Соединение прервано."));
        }
        function reject(err) {
          if (closed) return;
          close();
          controller.error(err);
        }
        // Only the handshake overlaps authentication. Keep the ticket, prompt and
        // history local until both prerequisites and the final consent check pass.
        function submit() {
          if (!session || !channel || closed || submitted) return;
          var body;
          try { body = makeBody(session); } catch (err) { return reject(err); }
          submitted = true;
          fetch(ENDPOINT, {method:"POST", body:body, signal:signal, redirect:"error",
            credentials:"omit", referrerPolicy:"no-referrer",
            headers:{"Content-Type":"application/json","X-Chineasy-Socket":channel}
          }).then(async function (res) {
            if (closed || res.status === 204) return;
            var reply = await res.json();
            if (closed) return;
            // Old gateways can still answer the original POST with a complete object.
            if (structured && res.ok && reply.ok && reply.result) {
              controller.enqueue(encoder.encode(JSON.stringify({explanation:reply.result})+"\n"+JSON.stringify({done:true})+"\n"));
              close();
              controller.close();
              return;
            }
            var error = reply.error;
            close();
            controller.error(fail(error?.code || "network", error?.message || "Ошибка сервера ИИ."));
          }).catch(interrupt);
        }
        sessionReady.then(function (value) { session = value; submit(); }).catch(reject);
        dispose = close;
        ws.onerror = ws.onclose = interrupt;
        ws.onopen = function () { ws.send("open"); };
        ws.onmessage = function (event) {
          try {
            var frame = JSON.parse(event.data);
            if (!submitted) {
              if (typeof frame.channel !== "string" || !frame.channel || signal?.aborted ||
                  !window.ChineasyPermissions?.granted("ai")) return interrupt();
              if (channel) return interrupt();
              channel = frame.channel;
              metrics.channelMs = Date.now()-start;
              submit();
              return;
            }
            if (frame.status) metrics.gatewayMs ??= Date.now()-start;
            if (frame.status && !frame.delta && !frame.done && !frame.error) return;
            if (frame.error) return interrupt();
            controller.enqueue(encoder.encode(JSON.stringify(frame) + "\n"));
            if (frame.done) { close(); controller.close(); }
          } catch (e) { interrupt(); }
        };
        if (signal) {
          if (signal.aborted) interrupt();
          else signal.addEventListener("abort", interrupt, {once:true});
        }
      },
      cancel: function () { dispose(); }
    });
    return new Response(stream, {headers:{"Content-Type":"application/x-ndjson"}});
  }

  async function consume(res, onDelta, metrics, start, structured, task) {
    var reader = res.body.getReader();
    var decoder = new TextDecoder("utf-8", {fatal:true});
    var buffer = "", text = "", complete = false, explanation;
    try {
      for (;;) {
        var chunk = await reader.read();
        if (chunk.done) throw fail("incomplete", "Соединение прервано.");
        buffer += decoder.decode(chunk.value, {stream:true});
        var lines = buffer.split("\n");
        buffer = lines.pop();
        for (var line of lines) {
          var frame = JSON.parse(line);
          if (structured) {
            if (frame.done && !frame.truncated && explanation) {
              if (frame.timing) metrics.server = frame.timing;
              complete = true;
              return explanation;
            }
            var first = task === "translate-sentence" ? frame.explanation?.translation : frame.explanation?.meaning;
            if (typeof first !== "string" || !first.trim()) throw fail("incomplete", "Ответ прерван.");
            explanation = frame.explanation;
            metrics.firstSectionMs ??= Date.now()-start;
            var renderStart = Date.now();
            onDelta(explanation);
            metrics.firstRenderMs ??= Date.now()-renderStart;
            metrics.lastSectionMs = Date.now()-start;
            continue;
          }
          if (frame.done && text.trim()) {
            complete = true;
            // Keep the container invocation alive until settlement without delaying display.
            reader.read().catch(function () {});
            return { text:text, truncated:!!frame.truncated };
          }
          if (typeof frame.delta !== "string") throw fail("incomplete", "Ответ прерван. Попробуйте ещё раз.");
          if (!text) metrics.firstTextMs = Date.now()-start;
          text += frame.delta;
          onDelta(text);
        }
      }
    } finally { if (!complete) reader.cancel().catch(function () {}); }
  }

  function ask(task, data, opts) {
    if (!window.ChineasyPermissions?.request("ai")) return Promise.reject(fail("permission","Передача данных ИИ отключена."));
    opts = opts || {};
    var ctrl = window.AbortController ? new AbortController() : null;
    var outer = opts.signal;
    var timedOut = false;
    var timer = setTimeout(function () {
      timedOut = true;
      if (ctrl) ctrl.abort();
    }, opts.timeout || TIMEOUT);

    function onAbort() {
      if (ctrl) ctrl.abort();
    }
    function cleanup() {
      clearTimeout(timer);
      if (outer) outer.removeEventListener("abort", onAbort);
    }
    if (outer) {
      if (outer.aborted) onAbort();
      else outer.addEventListener("abort", onAbort);
    }

    var start = Date.now(), metrics = {};
    var structured = task === "explain-word" || task === "translate-sentence";
    var stream = (task === "chat" || structured) && opts.onDelta && window.ReadableStream && window.TextDecoder &&
      (!structured || !YANDEX_SOCKET || typeof WebSocket === "function");
    var initialUser = window.Account && Account.user() || undefined;
    function makeBody(session) {
      if (session.user !== (window.Account && Account.user() || undefined)) throw fail("session", "Аккаунт изменился.");
      if (ctrl && ctrl.signal.aborted) throw fail("aborted","Запрос отменён.");
      if (!window.ChineasyPermissions?.granted("ai")) throw fail("permission","Согласие отозвано.");
      return JSON.stringify({ task: task, data: data || {}, ticket: session.token, stream: stream ? true : undefined, requestId: opts.requestId || window.crypto?.randomUUID?.() });
    }
    return Promise.resolve().then(function () {
      if (ctrl && ctrl.signal.aborted) throw fail("aborted","Запрос отменён.");
      if (!window.ChineasyPermissions?.granted("ai")) throw fail("permission","Согласие отозвано.");
      if (initialUser !== (window.Account && Account.user() || undefined)) throw fail("session", "Аккаунт изменился.");
      var sessionReady = identity().then(function (session) {
        metrics.authMs = Date.now()-start;
        return session;
      });
      if (stream && !trial && YANDEX_ENDPOINT && YANDEX_SOCKET) {
        try { return socketResponse(sessionReady, makeBody, ctrl && ctrl.signal, metrics, start, structured); }
        catch (err) { sessionReady.catch(function () {}); throw err; }
      }
      return sessionReady.then(function (session) {
        var payload = makeBody(session);
        return fetch(ENDPOINT, {
          redirect: "error", credentials: "omit", referrerPolicy: "no-referrer",
          method: "POST",
          headers: trial ? {"Content-Type":"application/json","X-Chineasy-Trial":window.ChineasyPermissions.trialAccess()} :
            { "Content-Type": "application/json" },
          body: payload,
          signal: ctrl ? ctrl.signal : undefined
        });
      });
    }).then(function (res) {
      if (stream && res.ok && (res.headers.get("content-type") || "").includes("application/x-ndjson"))
        return consume(res, opts.onDelta, metrics, start, structured, task);
      return res.text().then(function (text) {
        var body = null;
        try {
          body = JSON.parse(text);
        } catch (e) {}
        if (body && body.ok) return body.result;
        if (body && body.error && body.error.message) throw fail(body.error.code || "error", body.error.message);
        throw fail("bad_response", "Сервер ИИ ответил с ошибкой (" + res.status + "). Попробуйте позже.");
      });
    }).then(function (result) {
      cleanup();
      if (task === "translate-sentence") window.AI.lastSentenceTiming = Object.assign(metrics,{totalMs:Date.now()-start});
      else if (structured) window.AI.lastWordTiming = Object.assign(metrics,{totalMs:Date.now()-start});
      else if (stream) window.AI.lastTiming = Object.assign(metrics,{totalMs:Date.now()-start});
      window.ChineasyAnalytics?.record("ai");
      return result;
    }, function (err) {
      cleanup();
      if (timedOut) throw fail("timeout", "Нейросеть отвечает слишком долго. Попробуйте ещё раз.");
      if (outer && outer.aborted) throw fail("aborted", "Запрос отменён.");
      if (err && typeof err.code === "string") throw err;
      throw fail("network", "Нет связи с сервером ИИ. Проверьте подключение и попробуйте ещё раз.");
    });
  }

  // Проверка без отправки текста.
  // Короткий GET адреса воркера; ответ запоминается на минуту.
  var reach = null;
  var reachAt = 0;

  function reachable(timeout) {
    if (!window.ChineasyPermissions?.request("ai")) return Promise.resolve(false);
    if (reach && Date.now() - reachAt < 60000) return reach;
    reachAt = Date.now();
    var ctrl = window.AbortController ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctrl) ctrl.abort(); }, timeout || 5000);
    reach = fetch(ENDPOINT, { credentials:"omit",referrerPolicy:"no-referrer",cache: "no-store", signal: ctrl ? ctrl.signal : undefined }).then(function (res) {
      return res.json();
    }).then(function (body) {
      clearTimeout(timer);
      return !!(body && body.ok && body.ready);
    }, function () {
      clearTimeout(timer);
      return false;
    });
    return reach;
  }

  // Объяснение слова. Одно и то же слово второй раз не запрашивается, пока
  // открыта страница; неудачный запрос из памяти убирается.
  var explained = new Map();

  function explainWord(word, opts) {
    word = String(word || "").trim();
    opts = opts || {};
    var entry = explained.get(word);
    if (!entry) {
      entry = {listeners:new Set(), latest:null};
      explained.set(word, entry);
      entry.promise = ask("explain-word", {
        word:word, pinyin:opts.pinyin || "", gloss:opts.gloss || ""
      }, {timeout:80000, onDelta:function (value) {
        entry.latest = value;
        entry.listeners.forEach(function (listener) { listener(value); });
      }});
      entry.promise.then(function () {
        entry.latest = null;
        entry.listeners = null;
      }, function () {
        if (explained.get(word) === entry) explained.delete(word);
      });
    }
    // A reopened dialog joins the same request and immediately sees the latest section.
    if (entry.listeners && typeof opts.onUpdate === "function") {
      entry.listeners.add(opts.onUpdate);
      if (entry.latest) opts.onUpdate(entry.latest);
    }
    return entry.promise;
  }

  // ------------------------------------------------------------ markdown
  var HANZI = /[㐀-䶿一-鿿豈-﫿]|[\ud840-\ud8bf][\udc00-\udfff]/;
  // Иероглифы вместе с китайской пунктуацией (。，！？「」) — одним куском.
  var ZH_RUN = /(?:[　-〿㐀-䶿一-鿿豈-﫿！-･]|[\ud840-\ud8bf][\udc00-\udfff])+/g;
  var LIST_RE = /^(\s*)([-*+•]|\d{1,3}[.)])\s+(.*)$/;
  var FENCE_RE = /^\s*(```|~~~)/;
  var HEADING_RE = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
  var HR_RE = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/;
  var QUOTE_RE = /^\s{0,3}>/;
  var TABLE_SEP_RE = /^\s*\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)*\|?\s*$/;

  function esc(s) {
    return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  // В уже экранированном HTML: в тегах иероглифов нет, поэтому замена
  // задевает только текст.
  function zh(html) {
    return html.replace(ZH_RUN, function (run) {
      return HANZI.test(run) ? '<span class="zh" lang="zh-CN">' + run + "</span>" : run;
    });
  }

  function clean(text) {
    return String(text == null ? "" : text).replace(/[\u0000\u0001]/g, "");
  }

  // Строка: `код`, [ссылка](https://…), **жирный**, *курсив*, ~~зачёркнутый~~
  // и перенос <br> (модель ставит его в ячейки таблиц; другой HTML остаётся
  // текстом). Код и ссылки откладываются в slots, чтобы звёздочки внутри них
  // не превратились в разметку.
  function inline(text) {
    var slots = [];
    function keep(html) {
      slots.push(html);
      return "\u0000" + (slots.length - 1) + "\u0000";
    }
    var s = esc(clean(text));
    s = s.replace(/`([^`\n]+)`/g, function (all, code) {
      return keep("<code>" + zh(code) + "</code>");
    });
    // Простые формулы из ответа. Не исполняем HTML или команды TeX.
    s = s.replace(/\$\$([^$\n]+)\$\$|\\\((.+?)\\\)|\\\[(.+?)\\\]|\$([^$\n]+)\$/g, function (all, a, b, c, d) {
      var math = (a || b || c || d).replace(/\\times\b/g,"×").replace(/\\cdot\b/g,"·")
        .replace(/\\frac\{([^{}]+)\}\{([^{}]+)\}/g,"<sup>$1</sup>⁄<sub>$2</sub>")
        .replace(/\^(?:\{([^{}]+)\}|([0-9a-zA-Z]))/g,"<sup>$1$2</sup>")
        .replace(/_(?:\{([^{}]+)\}|([0-9a-zA-Z]))/g,"<sub>$1$2</sub>");
      return keep('<span class="ai-math">' + zh(math) + '</span>');
    });
    s = s.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s()]+)\)/g, function (all, label, url) {
      return keep('<a href="' + url + '" target="_blank" rel="noopener noreferrer">') + label + keep("</a>");
    });
    s = s.replace(/&lt;br\s*\/?&gt;/gi, function () {
      return keep("<br>");
    });
    s = s.replace(/\*\*(?=\S)([^\n]*?\S)\*\*/g, "<strong>$1</strong>");
    s = s.replace(/(^|[^*])\*(?=[^\s*])([^*\n]*?[^\s*])\*(?!\*)/g, "$1<em>$2</em>");
    s = s.replace(/~~(?=\S)([^\n]*?\S)~~/g, "<del>$1</del>");
    s = zh(s);
    return s.replace(/\u0000(\d+)\u0000/g, function (all, i) {
      return slots[+i];
    });
  }

  function indentOf(line) {
    return line.replace(/\t/g, "    ").match(/^ */)[0].length;
  }

  function isTableStart(lines, i) {
    return lines[i].indexOf("|") >= 0 && i + 1 < lines.length &&
      lines[i + 1].indexOf("-") >= 0 && TABLE_SEP_RE.test(lines[i + 1]);
  }

  function isBlockStart(lines, i) {
    var line = lines[i];
    return FENCE_RE.test(line) || HEADING_RE.test(line) || HR_RE.test(line) ||
      QUOTE_RE.test(line) || LIST_RE.test(line) || isTableStart(lines, i);
  }

  function cells(line) {
    var s = line.trim();
    if (s.charAt(0) === "|") s = s.slice(1);
    if (s.charAt(s.length - 1) === "|" && s.charAt(s.length - 2) !== "\\") s = s.slice(0, -1);
    return s.replace(/\\\|/g, "\u0001").split("|").map(function (c) {
      return c.replace(/\u0001/g, "|").trim();
    });
  }

  // Таблица — в обёртке с прокруткой: на телефоне широкая таблица
  // прокручивается сама, а не растягивает страницу.
  function table(head, rows) {
    var html = '<div class="ai-table"><table><thead><tr>';
    head.forEach(function (c) {
      html += "<th>" + inline(c) + "</th>";
    });
    html += "</tr></thead><tbody>";
    rows.forEach(function (row) {
      html += "<tr>";
      head.forEach(function (h, k) {
        html += "<td>" + inline(row[k] || "") + "</td>";
      });
      html += "</tr>";
    });
    return html + "</tbody></table></div>";
  }

  // Список с вложенными списками (по отступу). Пустая строка между пунктами
  // список не обрывает.
  function parseList(lines, i) {
    var first = LIST_RE.exec(lines[i]);
    var base = indentOf(lines[i]);
    var ordered = /\d/.test(first[2]);
    var start = ordered ? parseInt(first[2], 10) : 1;
    var items = [];
    var item = null;
    while (i < lines.length) {
      var line = lines[i];
      if (!line.trim()) {
        var j = i + 1;
        while (j < lines.length && !lines[j].trim()) j++;
        if (j >= lines.length) break;
        var next = LIST_RE.exec(lines[j]);
        var nextIndent = indentOf(lines[j]);
        var sameList = next && (nextIndent > base + 1 ||
          (nextIndent >= base && /\d/.test(next[2]) === ordered));
        if (sameList || (!next && nextIndent > base && item)) {
          i = j;
          continue;
        }
        break;
      }
      var m = LIST_RE.exec(line);
      var indent = indentOf(line);
      if (indent < base && !(item && !m && !isBlockStart(lines, i))) break;
      if (m && indent <= base + 1) {
        if (/\d/.test(m[2]) !== ordered) break;
        item = { lines: [m[3]], children: [] };
        items.push(item);
        i++;
      } else if (m && item) {
        var sub = parseList(lines, i);
        item.children.push(sub.html);
        i = sub.next;
      } else if (item && !isBlockStart(lines, i)) {
        item.lines.push(line.trim());
        i++;
      } else {
        break;
      }
    }
    var html = ordered ? "<ol" + (start !== 1 ? ' start="' + start + '"' : "") + ">" : "<ul>";
    items.forEach(function (it) {
      html += "<li>" + it.lines.map(inline).join("<br>") + it.children.join("") + "</li>";
    });
    return { html: html + (ordered ? "</ol>" : "</ul>"), next: i };
  }

  function blocks(lines) {
    var out = [];
    var i = 0;
    while (i < lines.length) {
      var line = lines[i];
      if (!line.trim()) {
        i++;
        continue;
      }
      var fence = FENCE_RE.exec(line);
      if (fence) {
        var code = [];
        i++;
        while (i < lines.length && lines[i].trim().indexOf(fence[1]) !== 0) code.push(lines[i++]);
        i++;
        out.push("<pre><code>" + zh(esc(code.join("\n"))) + "</code></pre>");
        continue;
      }
      var h = HEADING_RE.exec(line);
      if (h) {
        var tag = h[1].length <= 2 ? "h3" : "h4";
        out.push("<" + tag + ">" + inline(h[2]) + "</" + tag + ">");
        i++;
        continue;
      }
      if (isTableStart(lines, i)) {
        var head = cells(line);
        var rows = [];
        i += 2;
        while (i < lines.length && lines[i].trim() && lines[i].indexOf("|") >= 0) rows.push(cells(lines[i++]));
        out.push(table(head, rows));
        continue;
      }
      if (HR_RE.test(line)) {
        out.push("<hr>");
        i++;
        continue;
      }
      if (QUOTE_RE.test(line)) {
        var quote = [];
        while (i < lines.length && QUOTE_RE.test(lines[i])) quote.push(lines[i++].replace(/^\s{0,3}>\s?/, ""));
        out.push("<blockquote>" + blocks(quote) + "</blockquote>");
        continue;
      }
      if (LIST_RE.test(line)) {
        var list = parseList(lines, i);
        out.push(list.html);
        i = list.next;
        continue;
      }
      var para = [line.trim()];
      i++;
      while (i < lines.length && lines[i].trim() && !isBlockStart(lines, i)) para.push(lines[i++].trim());
      out.push("<p>" + para.map(inline).join("<br>") + "</p>");
    }
    return out.join("");
  }

  function markdown(text) {
    return blocks(clean(text).replace(/\r\n?/g, "\n").split("\n"));
  }

  // Простой текст (сообщение ученика): экранирован, переносы строк сохранены
  // через CSS white-space: pre-wrap.
  function plain(text) {
    return zh(esc(clean(text)));
  }

  window.AI = {
    yandex: trial || Boolean(YANDEX_ENDPOINT),
    ask: ask,
    reachable: reachable,
    explainWord: explainWord,
    markdown: markdown,
    inline: inline,
    text: plain
  };
})();
