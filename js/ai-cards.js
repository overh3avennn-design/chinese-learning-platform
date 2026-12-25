/* Карточки по фото тетради через нейросеть (js/ai.js → воркер chinese-ai),
   а без неё — распознаванием в браузере (js/notebook-ocr.js). Вызывает
   js/photo-cards.js; подключается после js/ai.js и js/notebook-ocr.js.

   AICards.read(image, { onStatus }) → Promise({ words, via, checked })
     words — [{ hanzi, pinyin, translation, added, aiAdded, unsure, note,
     suggest }]: added — взято из словаря БКРС (распознавание в браузере),
     aiAdded — дописала нейросеть (на фото этого не было), unsure —
     прочитано неуверенно, note — замечание нейросети (что не так),
     suggest — { поле: правильный вариант } для кнопки «Исправить».
     via — "ai" (фото прочитала нейросеть), "mixed" (часть полос — в
     браузере), "local" (всё в браузере). checked — слова проверены
     нейросетью (или, без неё, словарём).
     onStatus({ stage, done, total }) — "ai-read" (полосы), "ai-check",
     и стадии js/notebook-ocr.js при распознавании в браузере;
     "local-wait" — ждёт распознавателя в браузере (он занят другим фото);
     "ai-wait" с waiting: true/false — запрос ждёт очереди к нейросети
     (лимит запросов в минуту) / дождался.
     Новый read() останавливает предыдущий. С { parallel: true } — нет:
     несколько фото читаются одновременно (js/photo-cards.js, очередь фото),
     и такой read останавливает свой { signal } (AbortSignal).
   AICards.cancel() — остановить всё.

   Лимит воркера — 20 запросов в минуту с одного адреса. Чтобы несколько
   фото подряд в него не упирались, запросы к нейросети идут не чаще
   RATE_MAX за RATE_WINDOW (лишние ждут очереди), а ответ «слишком много
   запросов» — пауза RATE_PAUSE и повтор. Одно фото — это 3–7 запросов,
   его очередь не задерживает.

   Как идёт работа:
   1. Сервер ИИ отвечает (AI.reachable)? Нет — всё в браузере, как раньше.
   2. Фото режется на горизонтальные полосы с перекрытием — каждая не больше
      MAX_PIXELS: картинки крупнее поставщик Qwen у Polza не успевает
      обработать (ошибка 520 через 40 с). Полосы читаются одновременно,
      нейросеть переписывает их как есть (задача notebook-cards).
   3. Полосы, которые не прочитались, распознаются в браузере; не
      прочиталась ни одна — вся страница в браузере.
   4. Слова из полос объединяются (перекрытия дают повторы), и нейросеть
      проверяет их отдельным текстовым запросом (check-cards): дописывает
      пустые поля (например, иероглифы по пиньиню и переводу), похожее на
      правду оставляет, явные ошибки отмечает замечанием и вариантом. */
(function () {
  "use strict";

  var STRIP_WIDTH = 640;        // ширина полосы, точек
  var MAX_PIXELS = 220000;      // точек в полосе: больше Polza не успевает
  var OVERLAP = 0.25;           // доля высоты полосы, общая с соседней
  var MAX_STRIPS = 6;
  var QUALITY = 0.85;
  // Одна отправка полосы. При ошибке используется локальное распознавание.
  var READ_TIMEOUT = 140000;
  var CHECK_TIMEOUT = 95000;
  var CHECK_BATCH = 40;         // слов в одном запросе проверки (предел воркера)
  var REACH_TIMEOUT = 8000;     // сервер ИИ отвечает?
  var FIELDS = ["hanzi", "pinyin", "translation"];
  var RATE_MAX = 18;            // запросов за RATE_WINDOW (у воркера предел 20 в минуту)
  var RATE_WINDOW = 61000;
  var RATE_PAUSE = 20000;       // пауза после ответа «слишком много запросов»
  var RATE_RETRIES = 3;

  var runs = [];                // [{ ctrl, stopped }] — работы, которые идут сейчас
  var sentAt = [];              // когда ушли последние запросы к нейросети
  var pausedUntil = 0;
  var localQueue = Promise.resolve();   // распознаватель в браузере — одно фото за раз
  var localOwner = null;        // чья работа сейчас в распознавателе
  var localCount = 0;           // фото в распознавателе и в очереди к нему

  function fail(code, message) {
    var err = new Error(message);
    err.code = code;
    return err;
  }

  // ------------------------------------------------------------- полосы

  // Фото → полосы во всю ширину сверху вниз: { canvas, url }. Высота полосы
  // такая, чтобы в ней было не больше MAX_PIXELS точек.
  function strips(image) {
    var w0 = image.naturalWidth || image.width;
    var h0 = image.naturalHeight || image.height;
    if (!w0 || !h0) return [];
    var width = Math.min(STRIP_WIDTH, w0);
    // Если для последней узкой кромки нужен целый запрос, попробуем
    // уменьшить ширину не более чем на 4%. Длинные снимки покрываем без разрывов.
    function layout(w) {
      var height = Math.max(1, Math.round(h0 * w / w0));
      var limit = Math.floor(MAX_PIXELS / w);
      var stride = Math.max(1, Math.floor(limit * (1 - OVERLAP)));
      return { height:height, count:1 + Math.ceil(Math.max(0, height - limit) / stride) };
    }
    var initial = layout(width).count;
    if (initial > 1) {
      var minWidth = initial > MAX_STRIPS ? 1 : Math.ceil(width * 0.96);
      var target = Math.min(MAX_STRIPS, initial - 1);
      if (layout(minWidth).count <= target) {
        var high = width;
        while (minWidth < high) {
          var mid = Math.ceil((minWidth + high) / 2);
          if (layout(mid).count <= target) minWidth = mid;
          else high = mid - 1;
        }
        width = minWidth;
      }
    }
    var plan = layout(width), fullH = plan.height, count = Math.min(plan.count, MAX_STRIPS);
    var stripH = Math.min(fullH, Math.floor(MAX_PIXELS / width));
    var step = count > 1 ? (fullH - stripH) / (count - 1) : 0;
    var out = [];
    for (var i = 0; i < count; i++) {
      var top = Math.round(i * step);
      var h = Math.min(stripH, fullH - top);
      var canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = h;
      var ctx = canvas.getContext("2d");
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, width, h);
      ctx.imageSmoothingQuality = "high";
      // Кусок исходного фото с той же долей высоты.
      ctx.drawImage(image, 0, top * h0 / fullH, w0, h * h0 / fullH, 0, 0, width, h);
      out.push({ canvas: canvas, url: canvas.toDataURL("image/jpeg", QUALITY) });
    }
    return out;
  }

  // ----------------------------------------------------------- слова

  function bare(text) {
    return String(text || "").normalize("NFD").replace(/[̀-ͯ]/g, "")
      .toLowerCase().replace(/[^a-z]/g, "");
  }

  function key(w) {
    // 行 háng / xíng и разные значения не должны вытеснять друг друга.
    return JSON.stringify(FIELDS.map(function (f) {
      return (w[f] || "").normalize("NFC").toLowerCase().replace(/\s+/g, " ").trim();
    }));
  }

  function filled(w) {
    return FIELDS.filter(function (f) { return w[f]; }).length;
  }

  // В перекрытии допустимо дополнить обрезанную строку только при совпадении
  // непустых полей. Похожее написание само по себе не доказывает повтор.
  function sameLine(a, b) {
    if (!a.hanzi || a.hanzi !== b.hanzi) return false;
    return ["pinyin","translation"].every(function (f) {
      return !a[f] || !b[f] || a[f] === b[f];
    }) && (FIELDS.every(function (f) { return !a[f] || b[f]; }) ||
            FIELDS.every(function (f) { return !b[f] || a[f]; }));
  }

  // Насколько прочтение надёжно: заполненные поля, минус неуверенные, плюс
  // удалённость от края полосы (у края строка бывает срезана).
  function quality(w) {
    return 2 * filled(w) - (w.unsure ? w.unsure.length : 0) + w._central;
  }

  // Слова всех полос по порядку, без повторов из перекрытий. Из двух
  // прочтений одной строки — более надёжное. Повторы ищутся среди
  // последних слов предыдущей полосы и первых слов следующей (перекрытие —
  // четверть высоты полосы) и точные — по всей странице.
  function merge(lists) {
    var columns = new Map(), seen = new Set(), result = [];
    lists.forEach(function (list, strip) {
      list.forEach(function (w) {
        var col = w.column || 1;
        if (!columns.has(col)) columns.set(col, lists.map(function () { return []; }));
        columns.get(col)[strip].push(w);
      });
    });
    Array.from(columns.keys()).sort(function (a,b) { return a-b; }).forEach(function (col) {
      mergeColumn(columns.get(col)).forEach(function (w) {
        var k = key(w);
        if (!seen.has(k)) result.push(w);
        seen.add(k);
      });
    });
    return result;
  }

  function mergeColumn(lists) {
    var out = [], index = {};
    lists.forEach(function (list, s) {
      var n = list.length;
      list.forEach(function (w, i) {
        if (!w.hanzi && !bare(w.pinyin) && !(w.translation && w.unsure?.includes("hanzi"))) return;
        // Ближе к середине полосы — надёжнее (0…1).
        w._central = n > 1 ? Math.min(i, n - 1 - i) / ((n - 1) / 2) : 1;
        w._strip = s;
        var k = key(w);
        var at = index[k];
        if (at === undefined && s > 0 && i < Math.ceil(n * 0.5)) {
          for (var j = out.length - 1; j >= 0 && out[j]._strip >= s - 1; j--) {
            if (out[j]._strip === s - 1 && sameLine(out[j], w)) {
              at = j;
              break;
            }
          }
        }
        if (at === undefined) {
          index[k] = out.length;
          out.push(w);
        } else if (quality(w) > quality(out[at])) {
          delete index[key(out[at])];
          index[k] = at;
          out[at] = w;
        }
      });
    });
    out.forEach(function (w) {
      delete w._central;
      delete w._strip;
    });
    return out;
  }

  // ------------------------------------------------------------ чтение

  function stopped(me) {
    if (me.stopped) throw fail("aborted", "Распознавание остановлено.");
  }

  // Место в очереди запросов к нейросети: не больше RATE_MAX за RATE_WINDOW
  // и не раньше конца паузы после «слишком много запросов». Ожидание
  // проверяет остановку раз в секунду.
  function pace(me) {
    var waited = false;
    return new Promise(function (resolve, reject) {
      (function attempt() {
        if (me.stopped) {
          reject(fail("aborted", "Распознавание остановлено."));
          return;
        }
        var now = Date.now();
        while (sentAt.length && now - sentAt[0] >= RATE_WINDOW) sentAt.shift();
        var wait = Math.max(pausedUntil - now, sentAt.length >= RATE_MAX ? sentAt[0] + RATE_WINDOW - now : 0);
        if (wait <= 0) {
          sentAt.push(now);
          if (waited) me.status({ stage: "ai-wait", waiting: false });
          resolve();
          return;
        }
        if (!waited) me.status({ stage: "ai-wait", waiting: true });
        waited = true;
        setTimeout(attempt, Math.min(wait, 1000));
      })();
    });
  }

  // Запрос к нейросети в свою очередь. paced — место уже занято (pace).
  // «Слишком много запросов» (лимит воркера) — пауза для всех и до retries
  // повторов (по умолчанию RATE_RETRIES).
  function ask(me, task, data, timeout, paced, retries) {
    if (retries === undefined) retries = window.AI.yandex ? 0 : RATE_RETRIES;
    return (paced ? Promise.resolve() : pace(me)).then(function () {
      stopped(me);
      return window.AI.ask(task, data, { signal: me.ctrl ? me.ctrl.signal : undefined, timeout: timeout });
    }).then(null, function (err) {
      if (!err || err.code !== "rate_limited" || me.stopped) throw err;
      pausedUntil = Math.max(pausedUntil, Date.now() + RATE_PAUSE);
      if (retries <= 0) throw err;
      return ask(me, task, data, timeout, false, retries - 1);
    });
  }

  // Слово нейросети с фото → общий вид. added в ответе — поля, которые
  // нейросеть дописала сама (так отвечал воркер до задачи check-cards).
  function fromAI(w) {
    return {
      column: w.column || 1,
      hanzi: w.hanzi || "",
      pinyin: w.pinyin || "",
      translation: w.translation || "",
      added: [],
      aiAdded: Array.isArray(w.added) ? w.added.slice() : [],
      unsure: Array.isArray(w.unsure) ? w.unsure.slice() : []
    };
  }

  // Слово распознавания в браузере → общий вид (added — из словаря).
  function fromLocal(w) {
    return {
      hanzi: w.hanzi || "",
      pinyin: w.pinyin || "",
      translation: w.translation || "",
      added: (w.added || []).slice(),
      unsure: (w.unsure || []).slice()
    };
  }

  // Распознаватель в браузере работает с одной картинкой за раз (новый
  // NotebookOCR.read останавливает текущий), поэтому фото, которые читаются
  // одновременно, ждут его по очереди.
  function local(me, image, status) {
    if (localCount > 0) status({ stage: "local-wait" });
    localCount++;
    var turn = localQueue.then(function () {
      stopped(me);
      localOwner = me;
      return window.NotebookOCR.read(image, { onStatus: status });
    });
    function release() {
      localCount--;
      if (localOwner === me) localOwner = null;
    }
    localQueue = turn.then(release, release);
    return turn.then(function (res) {
      return { words: res.words.map(fromLocal), checked: res.checked };
    });
  }

  // Полосы → нейросеть одновременно; не прочитанные — в браузере по одной
  // (распознаватель в браузере работает с одной картинкой за раз).
  function readStrips(me, image, status) {
    var parts = strips(image);
    if (!parts.length) return Promise.reject(fail("image", "Не получилось открыть фото."));
    var done = 0;
    status({ stage: "ai-read", done: 0, total: parts.length });
    function once(url, timeout, paced, retries) {
      return ask(me, "notebook-cards", { image: url }, timeout, paced, retries).then(function (res) {
        return { ok: true, words: (res && res.words || []).map(fromAI) };
      });
    }
    return Promise.all(parts.map(function (part) {
      return once(part.url, READ_TIMEOUT, false, 0).then(function (r) {
        status({ stage: "ai-read", done: ++done, total: parts.length });
        return r;
      }, function (err) {
        if (err.code === "aborted") throw err;
        if (window.console) console.warn("ai-cards: полоса не прочиталась", err.code, err.message);
        return { ok: false };
      });
    })).then(function (results) {
      stopped(me);
      var bad = results.filter(function (r) { return !r.ok; }).length;
      if (bad === results.length) {
        return local(me, image, status).then(function (res) {
          return { words: res.words, via: "local", localChecked: res.checked };
        });
      }
      var chain = Promise.resolve();
      results.forEach(function (r, i) {
        if (r.ok) return;
        chain = chain.then(function () {
          stopped(me);
          return local(me, parts[i].canvas, status).then(function (res) { r.words = res.words; }, function (err) {
            if (err.code === "aborted") throw err;
            r.words = [];                  // эту полосу не прочитать — допишет ученик
          });
        });
      });
      return chain.then(function () {
        return { words: merge(results.map(function (r) { return r.words || []; })), via: bad ? "mixed" : "ai" };
      });
    });
  }

  // ---------------------------------------------------------- проверка

  // Слова → нейросеть частями по CHECK_BATCH. Ответ — проверенные слова
  // по порядку; часть не проверилась — её слова как были (checked: false).
  function check(me, words, status) {
    status({ stage: "ai-check" });
    var batches = [];
    for (var i = 0; i < words.length; i += CHECK_BATCH) batches.push(words.slice(i, i + CHECK_BATCH));
    var allOk = true;
    return Promise.all(batches.map(function (batch) {
      var data = batch.map(function (w) {
        return { hanzi: w.hanzi, pinyin: w.pinyin, translation: w.translation, unsure: w.unsure };
      });
      return ask(me, "check-cards", { words: data }, CHECK_TIMEOUT).then(function (res) {
        var got = res && res.words || [];
        if (!(res && res.checked >= batch.length)) allOk = false;
        return batch.map(function (w, k) { return withCheck(w, got[k]); });
      }, function (err) {
        if (err.code === "aborted") throw err;
        if (window.console) console.warn("ai-cards: проверка не удалась", err.code, err.message);
        allOk = false;
        return batch;
      });
    })).then(function (parts) {
      var out = [];
      parts.forEach(function (p) { out = out.concat(p); });
      return { words: out, checked: allOk };
    });
  }

  // Слово + ответ проверки: дописанное нейросетью (aiAdded), замечание и
  // варианты. Поле с вариантом — под сомнением.
  function withCheck(w, c) {
    if (!c) return w;
    var out = {
      hanzi: w.hanzi,
      pinyin: w.pinyin,
      translation: w.translation,
      added: w.added.slice(),
      aiAdded: (w.aiAdded || []).slice(),
      unsure: w.unsure.slice(),
      note: c.note || "",
      suggest: {}
    };
    FIELDS.forEach(function (f) {
      if (!out[f] && c[f]) {
        out[f] = c[f];
        out.aiAdded.push(f);
      }
      if (c.suggest && c.suggest[f] && c.suggest[f] !== out[f]) {
        out.suggest[f] = c.suggest[f];
        if (out.unsure.indexOf(f) < 0) out.unsure.push(f);
      }
    });
    // В тетради был только пиньинь: иероглифы — догадка по звучанию, а у
    // китайских слов много омофонов.
    if (out.aiAdded.indexOf("hanzi") >= 0 && !w.translation) {
      if (out.unsure.indexOf("hanzi") < 0) out.unsure.push("hanzi");
      if (!out.note) out.note = "Слово угадано только по пиньиню — сверьте с тетрадью.";
    }
    return out;
  }

  // Общий вид для js/photo-cards.js: у каждого слова все поля.
  function finish(w) {
    return {
      hanzi: w.hanzi,
      pinyin: w.pinyin,
      translation: w.translation,
      added: w.added || [],
      aiAdded: w.aiAdded || [],
      unsure: w.unsure || [],
      note: w.note || "",
      suggest: w.suggest || {}
    };
  }

  // ---------------------------------------------------------------- итог

  // Остановить одну работу. Если её фото сейчас в распознавателе в
  // браузере — остановить и его (следующее фото из очереди пойдёт следом).
  function stop(me) {
    if (me.stopped) return;
    me.stopped = true;
    if (me.ctrl) me.ctrl.abort();
    var i = runs.indexOf(me);
    if (i >= 0) runs.splice(i, 1);
    if (localOwner === me) {
      localOwner = null;
      window.NotebookOCR.cancel();
    }
  }

  function cancel() {
    if (!runs.length) return;
    runs.slice().forEach(stop);
    window.NotebookOCR.cancel();
  }

  function read(image, opts) {
    opts = opts || {};
    var status = typeof opts.onStatus === "function" ? opts.onStatus : function () {};
    if (!opts.parallel) cancel();
    var me = { ctrl: window.AbortController ? new AbortController() : null, stopped: false, status: status };
    runs.push(me);
    var signal = opts.signal;
    function onAbort() {
      stop(me);
    }
    if (signal) {
      if (signal.aborted) stop(me);
      else signal.addEventListener("abort", onAbort);
    }
    function finished() {
      if (signal) signal.removeEventListener("abort", onAbort);
      var i = runs.indexOf(me);
      if (i >= 0) runs.splice(i, 1);
    }
    function mine(fn) {
      return function (x) {
        if (me.stopped) throw fail("aborted", "Распознавание остановлено.");
        return fn(x);
      };
    }
    var reachable = window.AI && window.AI.reachable ? window.AI.reachable(REACH_TIMEOUT) : Promise.resolve(false);
    return reachable.then(mine(function (ok) {
      // Без ИИ — как раньше: в браузере, со сверкой по словарю.
      if (!ok) {
        return local(me, image, status).then(mine(function (res) {
          return { words: res.words.map(finish), via: "local", checked: res.checked };
        }));
      }
      return readStrips(me, image, status).then(mine(function (res) {
        // Нейросеть не нашла ни слова — бывает и сбой, поэтому второе
        // мнение распознавания в браузере (если оно тут работает).
        if (!res.words.length && res.via !== "local" && window.NotebookOCR.supported()) {
          return local(me, image, status).then(function (l) {
            return { words: l.words, via: "local", localChecked: l.checked };
          });
        }
        return res;
      })).then(mine(function (res) {
        if (!res.words.length) return { words: [], via: res.via, checked: true };
        return check(me, res.words, status).then(mine(function (c) {
          return { words: c.words.map(finish), via: res.via, checked: c.checked || !!res.localChecked };
        }));
      }));
    })).then(function (result) {
      finished();
      return result;
    }, function (err) {
      finished();
      throw err;
    });
  }

  window.AICards = { read: read, cancel: cancel, _strips: strips, _merge: merge };
})();
