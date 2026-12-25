/* Весь скрипт сайта одним файлом: заглушки вместо обложек, фильмы с
   Object Storage, кнопка «назад», короткая подсказка в поле поиска на
   телефоне и работа внутри Telegram (Mini App бота @chinese_free_bot).
   Шапка — отдельный компонент components/site-header. Каждый блок сам
   проверяет, есть ли на странице то, с чем он работает, поэтому файл
   подключается ко всем страницам одинаково.
   Прокрутку сайт не перехватывает: колесо, клавиатура и якорные ссылки
   работают нативно. */
(function () {
  "use strict";

  // Разрешения для внешних учебных функций независимы от счётчика посещений.
  const permissions = {
    ai: ["ИИ","Для ответа или распознавания разрешаю Chineasy передавать текст, контекст, выбранные изображения через Cloudflare в Polza.ai для обработки моделью Qwen. Для контроля лимитов Cloudflare передаёт в Yandex Cloud код на основе IP и, при входе, временный пропуск аккаунта."],
    ink: ["рукописный ввод","Для распознавания разрешаю Chineasy передавать координаты и время штрихов в Google Input Tools."]
  };
  const permissionVersion = purpose => purpose === "ai" ?
    (window.AI?.yandex ? "2026-12-24-yandex-wss" : "2026-12-24") : "2026-12-20";
  const permissionKey = purpose => "chineasy-permission-" + purpose;
  function granted(purpose) {
    try {
      const record = JSON.parse(sessionStorage.getItem(permissionKey(purpose)));
      return record?.version === permissionVersion(purpose) && Number.isSafeInteger(record.at);
    } catch { return false; }
  }
  function showWithdrawal(purpose) {
    const nav = document.querySelector(".privacy-links");
    if (!nav || !granted(purpose) || nav.querySelector('[data-revoke="'+purpose+'"]')) return;
    const revoke = document.createElement("button");
    revoke.type = "button";
    revoke.dataset.revoke = purpose;
    revoke.textContent = "Отозвать согласие · " + permissions[purpose][0];
    revoke.onclick = () => {
      sessionStorage.removeItem(permissionKey(purpose));
      revoke.remove();
    };
    nav.append(revoke);
  }
  window.ChineasyPermissions = {
    granted,
    request(purpose) {
      if (granted(purpose)) return true;
      const notice = purpose === "ai" && window.AI?.yandex ?
        "Для ответа или распознавания разрешаю Chineasy передавать текст, контекст и выбранные изображения через Yandex Cloud в Polza.ai для обработки моделью Qwen. В Yandex Cloud для ограничения запросов и учёта расходов обрабатываются IP-адрес, код на его основе, номер генерации и при входе временный пропуск аккаунта. Текст ответа приходит по защищённому соединению WebSocket." : permissions[purpose][1];
      if (!confirm(notice + " Возможна обработка за рубежом. Не отправляйте личные данные. Согласие действует в этой вкладке до закрытия или отзыва внизу страницы. Разрешить?")) return false;
      try {
        sessionStorage.setItem(permissionKey(purpose),JSON.stringify({version:permissionVersion(purpose),at:Date.now()}));
      } catch { return false; }
      showWithdrawal(purpose);
      return granted(purpose);
    }
  };
  window.addEventListener("load",()=>Object.keys(permissions).forEach(showWithdrawal));

  // ------------------------------------------- заглушка вместо обложки
  // Обложки материалов (images/previews/) лежат только локально, в git их
  // нет. Если картинка не загрузилась, на её месте та же плашка с
  // расширением файла, что ставит scripts/generate_pages.py, когда обложки
  // нет совсем.
  function initCoverFallback() {
    function fallback(img) {
      var cover = img.closest(".material-cover");
      if (!cover) return;
      // Расширение ставит генератор в data-ext: у ссылки на Яндекс Диск
      // (disk.yandex.ru/i/…) его в адресе нет.
      var ext = cover.getAttribute("data-ext") ||
        (cover.getAttribute("href") || "").split(/[?#]/)[0].split(".").slice(1).pop();
      var span = document.createElement("span");
      span.className = "material-fallback";
      span.textContent = ext ? ext.toUpperCase() : "Файл";
      img.replaceWith(span);
    }

    // Ошибка загрузки не всплывает — ловим её на фазе перехвата.
    document.addEventListener("error", function (e) {
      if (e.target.tagName === "IMG") fallback(e.target);
    }, true);
    // Картинки, которые не загрузились ещё до запуска скрипта.
    Array.prototype.forEach.call(document.querySelectorAll(".material-cover img"), function (img) {
      if (img.complete && !img.naturalWidth) fallback(img);
    });
  }

  // Ограничиваем ожидание и заголовков, и тела ответа каталога.
  async function getJSON(url, options) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const response = await fetch(url, { ...options, signal: controller.signal });
      if (!response.ok) throw new Error("HTTP " + response.status);
      return await response.json();
    } finally {
      clearTimeout(timer);
    }
  }
  window.ChineasyCatalog = { getJSON };

  // ------------------------------------- фильмы про культуру Китая
  function initFilms() {
    var root = document.querySelector("[data-films]");
    if (!root) return;

    var status = root.querySelector(".film-status");
    var list = root.querySelector(".film-list");
    var player = root.querySelector(".film-player");
    var video = player.querySelector("video");
    var titleEl = player.querySelector(".film-player-title");
    var note = player.querySelector(".film-player-note");
    var source = root.querySelector(".film-source a");
    var current = null;

    function el(tag, className, text) {
      var node = document.createElement(tag);
      if (className) node.className = className;
      if (text) node.textContent = text;
      return node;
    }

    function addPreview(cover, url) {
      if (!url) return;
      var img = document.createElement("img");
      img.src = url;
      img.alt = "";
      img.loading = "lazy";
      img.addEventListener("error", function () { img.remove(); });
      cover.prepend(img);
    }

    function showNote(text, href) {
      note.textContent = text;
      if (href) {
        note.appendChild(document.createTextNode(" "));
        var link = el("a", null, "Открыть файл");
        link.href = href;
        link.target = "_blank";
        link.rel = "noopener";
        note.appendChild(link);
      }
      note.hidden = false;
    }

    function play(item, button) {
      if (current) current.classList.remove("is-active");
      current = button;
      button.classList.add("is-active");
      player.hidden = false;
      titleEl.textContent = item.title;
      note.hidden = true;
      video.poster = item.preview || "";
      source.href = item.url;
      source.target = "_blank";
      source.rel = "noopener";
      source.textContent = "Открыть фильм в новой вкладке";
      player.scrollIntoView({ block: "start" });
      if (video.canPlayType("video/mp4") === "") {
        showNote("Браузер может не открыть этот формат видео. Если плеер не запустится —", item.url);
      }
      video.onerror = function () {
        showNote("Не получилось воспроизвести фильм на сайте. " +
          "Если включён VPN — выключите его и обновите страницу.", item.url);
      };
      video.src = item.url;
      var started = video.play();
      if (started && started.catch) started.catch(function () {});
    }

    function card(item) {
      var button = el("button", "film-card");
      if (item.anchor) button.id = item.anchor;
      button.type = "button";
      var cover = el("span", "film-cover");
      cover.appendChild(el("span", "film-play", "▶"));
      button.appendChild(cover);
      var body = el("span", "film-body");
      body.appendChild(el("span", "film-title", item.title));
      var size = Math.round(item.size / 1048576);
      body.appendChild(el("span", "film-meta", "MP4 · " + size + " МБ"));
      button.appendChild(body);
      button.addEventListener("click", function () {
        if (item.privateFile) {
          requestPrivateFile(item.privateFile, false, function (url) {
            play(Object.assign({}, item, {url: url}), button);
          });
        } else {
          play(item, button);
        }
      });
      if (item.preview) addPreview(cover, item.preview);
      return { button: button, cover: cover };
    }

    // Обложки остаются прежними. Основной список и плеер работают независимо
    // от ответа API Яндекс Диска.
    function setPreviews(items, cards) {
      var folder = root.getAttribute("data-film-previews");
      if (!folder) return;
      var api = "https://cloud-api.yandex.net/v1/disk/public/resources";
      var query = "?public_key=" + encodeURIComponent(folder) +
        "&limit=100&preview_size=L&preview_crop=false&fields=_embedded.items.name,_embedded.items.preview";
      getJSON(api + query).then(function (response) {
        var previews = new Map((response._embedded.items || []).map(function (item) {
          return [item.name.replace(/\.mp4$/i, "").normalize(), item.preview];
        }));
        items.forEach(function (item, index) {
          if (item.preview) return;
          item.preview = previews.get(item.title.normalize());
          addPreview(cards[index].cover, item.preview);
        });
      }).catch(function () {});
    }

    getJSON(root.getAttribute("data-films"))
      .then(function (items) {
        if (!Array.isArray(items)) throw new Error("Invalid film list");
        if (!items.length) {
          status.textContent = "В подборке пока нет видео.";
          return;
        }
        var grid = el("div", "film-grid");
        var cards = items.map(card);
        cards.forEach(function (entry) { grid.appendChild(entry.button); });
        list.appendChild(grid);
        if (location.hash.startsWith("#material-")) document.getElementById(location.hash.slice(1))?.scrollIntoView();
        status.hidden = true;
        setPreviews(items, cards);
      })
      .catch(function () {
        status.textContent = "Не удалось получить список фильмов. Обновите страницу.";
        status.classList.add("is-error");
      });
  }

  // ------------------------------------------------- кнопка «назад»
  // Часть разделов открывается двумя путями: с главной библиотеки и из
  // своего раздела-родителя («учебники», «материалы»). В разметке «назад»
  // ведёт к родителю. Ссылки на главной библиотеки добавляют к адресу
  // ?from=library — тогда кнопка возвращает в библиотеку. Адрес библиотеки
  // берём из хлебных крошек страницы.
  function initBackLink() {
    if (new URLSearchParams(location.search).get("from") !== "library") return;

    var back = Array.prototype.find.call(document.querySelectorAll(".nav-next a"), function (a) {
      return a.textContent.trim().charAt(0) === "←";
    });
    var library = Array.prototype.find.call(document.querySelectorAll(".crumbs a"), function (a) {
      return a.textContent.trim().toLowerCase() === "библиотека";
    });
    if (!back || !library) return;

    back.setAttribute("href", library.getAttribute("href"));
    back.textContent = "← библиотека";
  }

  // ------------------------------------- подсказка в поле на телефоне
  // У поля поиска главной на телефоне подсказка короче, чем на компьютере:
  // длинная в узкую строку не помещается. Короткий текст лежит в
  // data-placeholder-phone; граница — та же, что у телефонной вёрстки.
  function initPhonePlaceholders() {
    var fields = document.querySelectorAll("[data-placeholder-phone]");
    if (!fields.length || !window.matchMedia) return;
    var phone = window.matchMedia("(max-width: 960px)");

    function sync() {
      Array.prototype.forEach.call(fields, function (field) {
        if (!field.hasAttribute("data-placeholder-wide")) {
          field.setAttribute("data-placeholder-wide", field.getAttribute("placeholder") || "");
        }
        field.setAttribute("placeholder", field.getAttribute(
          phone.matches ? "data-placeholder-phone" : "data-placeholder-wide"));
      });
    }

    if (phone.addEventListener) phone.addEventListener("change", sync);
    else phone.addListener(sync);
    sync();
  }

  // ----------------------------------------------- Telegram Mini App
  // Сайт открывается и как приложение внутри Telegram — кнопкой в боте
  // @chinese_free_bot. Telegram передаёт данные запуска в адресе первой
  // страницы (#tgWebAppData=…), дальше по сайту признак несёт
  // sessionStorage. Только тогда подгружается библиотека Telegram: обычные
  // посетители её не скачивают. Внутри Telegram приложение разворачивается
  // во весь экран, шапка Telegram красится под фон страницы, вместо жеста
  // «смахнуть вниз» (он закрывал бы приложение посреди прокрутки) —
  // системная кнопка «Назад», а внешние ссылки (Яндекс Диск, t.me)
  // открываются средствами Telegram: target="_blank" во встроенном
  // браузере Telegram работает не везде.
  // Параметры из адреса «#tgWebAppData=…&tgWebAppVersion=…» — так же, как
  // их разбирает библиотека Telegram (+ — пробел, значения закодированы).
  function hashParams(hash) {
    var out = {};
    hash.replace(/^#/, "").split("&").forEach(function (pair) {
      var i = pair.indexOf("=");
      if (i < 1) return;
      try {
        out[pair.slice(0, i)] = decodeURIComponent(pair.slice(i + 1).replace(/\+/g, "%20"));
      } catch (e) {}
    });
    return out;
  }

  function initTelegramApp() {
    var FLAG = "tg-mini-app";
    var START = "tg-mini-app-start";
    var DATA = "tg-init-data";      // данные запуска — для входа (js/account.js)
    var VERSION = "tg-version";
    var here = location.href.replace(/#.*$/, "");
    var launched = /[#&]tgWebApp(Data|Version|Platform)=/.test(location.hash);
    var inApp = launched;
    var start = here;
    var version = "6.0";
    try {
      if (launched) {
        var params = hashParams(location.hash);
        sessionStorage.setItem(FLAG, "1");
        sessionStorage.setItem(START, here);
        if (params.tgWebAppData) sessionStorage.setItem(DATA, params.tgWebAppData);
        if (params.tgWebAppVersion) sessionStorage.setItem(VERSION, params.tgWebAppVersion);
      }
      inApp = sessionStorage.getItem(FLAG) === "1";
      start = sessionStorage.getItem(START) || here;
      version = sessionStorage.getItem(VERSION) || version;
    } catch (e) {}
    if (!inApp) return;

    // Библиотека Telegram — с telegram.org, а он бывает недоступен или
    // медленный. Не загрузилась за 4 секунды — настраиваем то же самое
    // напрямую через мост Telegram (без библиотеки).
    var done = false;
    var sdk = document.createElement("script");
    sdk.src = "https://telegram.org/js/telegram-web-app.js";
    sdk.onload = function () {
      var app = window.Telegram && window.Telegram.WebApp;
      if (done || !app || app.platform === "unknown") return;
      done = true;
      setup(app);
    };
    sdk.onerror = function () { setupWithoutSdk(); };
    setTimeout(setupWithoutSdk, 4000);
    document.head.appendChild(sdk);

    // "rgb(11, 21, 36)" -> "#0b1524": Telegram принимает цвет только так.
    function hex(color) {
      var rgb = (color.match(/\d+/g) || []).slice(0, 3);
      if (rgb.length < 3) return null;
      return "#" + rgb.map(function (n) {
        return ("0" + Number(n).toString(16)).slice(-2);
      }).join("");
    }

    function setup(app) {
      app.ready();
      app.expand();
      if (app.isVersionAtLeast("7.7")) app.disableVerticalSwipes();

      var bg = hex(getComputedStyle(document.body).backgroundColor);
      if (bg && app.isVersionAtLeast("6.9")) app.setHeaderColor(bg);
      if (bg && app.isVersionAtLeast("6.1")) app.setBackgroundColor(bg);

      if (app.isVersionAtLeast("6.1")) {
        if (here !== start) {
          app.BackButton.onClick(function () { history.back(); });
          app.BackButton.show();
        }

        document.addEventListener("click", function (e) {
          var link = e.target.closest && e.target.closest("a[href]");
          if (!link || e.defaultPrevented || !/^https?:$/.test(link.protocol)) return;
          if (link.hostname === "t.me") {
            e.preventDefault();
            app.openTelegramLink(link.href);
          } else if (link.origin !== location.origin) {
            e.preventDefault();
            app.openLink(link.href);
          }
        });
      }
    }

    // То же без библиотеки: события Telegram (web_app_*) — через мост
    // TelegramWebviewProxy (iOS, Android) или postMessage (Telegram Web),
    // нажатие «Назад» Telegram присылает в Telegram.WebView.receiveEvent.
    function post(type, data) {
      var payload = data === undefined ? "" : data;
      try {
        if (window.TelegramWebviewProxy) {
          window.TelegramWebviewProxy.postEvent(type, JSON.stringify(payload));
        } else if (window.parent && window.parent !== window) {
          window.parent.postMessage(JSON.stringify({ eventType: type, eventData: payload }), "*");
        }
      } catch (e) {}
    }

    function atLeast(v) {
      var a = String(version).split(".");
      var b = String(v).split(".");
      for (var i = 0; i < Math.max(a.length, b.length); i++) {
        var x = parseInt(a[i] || "0", 10);
        var y = parseInt(b[i] || "0", 10);
        if (x !== y) return x > y;
      }
      return true;
    }

    function setupWithoutSdk() {
      if (done) return;
      done = true;
      post("web_app_ready");
      post("web_app_expand");
      if (atLeast("7.7")) post("web_app_setup_swipe_behavior", { allow_vertical_swipe: false });

      var bg = hex(getComputedStyle(document.body).backgroundColor);
      if (bg && atLeast("6.9")) post("web_app_set_header_color", { color: bg });
      if (bg && atLeast("6.1")) post("web_app_set_background_color", { color: bg });

      if (!atLeast("6.1")) return;
      window.Telegram = window.Telegram || {};
      if (!window.Telegram.WebView) {
        window.Telegram.WebView = {
          receiveEvent: function (type) {
            if (type === "back_button_pressed") history.back();
          }
        };
      }
      if (here !== start) post("web_app_setup_back_button", { is_visible: true });

      document.addEventListener("click", function (e) {
        var link = e.target.closest && e.target.closest("a[href]");
        if (!link || e.defaultPrevented || !/^https?:$/.test(link.protocol)) return;
        if (link.hostname === "t.me") {
          e.preventDefault();
          post("web_app_open_tg_link", { path_full: link.pathname + link.search });
        } else if (link.origin !== location.origin) {
          e.preventDefault();
          post("web_app_open_link", { url: link.href });
        }
      });
    }
  }

  initCoverFallback();
  function openPrivateFile(event) {
    var button = event.target.closest("[data-library-file]");
    if (!button || (event.type === "keydown" && !["Enter", " "].includes(event.key))) return;
    event.preventDefault();
    requestPrivateFile(button.dataset.libraryFile, button.hasAttribute("data-download"), function (url) {
      location.assign(url);
    });
  }

  function requestPrivateFile(ref, download, open) {
    if (!window.Account || !window.Account.user()) {
      window.alert("Войдите в аккаунт, чтобы открыть закрытый материал.");
      return;
    }
    var material = ref.split("/")[0];
    window.ChineasyAnalytics?.record(download ? "download_click" : "open_file",{material:material});
    var analytics = download ? window.ChineasyAnalytics?.payload("delivery") : undefined;
    window.Account.api("POST", "/library/" + ref, { download: download, relay: download, analytics: analytics }).then(function (data) {
      if (!data.data) { open(data.url); return; }
      var bytes = Uint8Array.from(atob(data.data), function (char) { return char.charCodeAt(0); });
      var url = URL.createObjectURL(new Blob([bytes], {type:"application/octet-stream"}));
      var link = document.createElement("a");
      link.href = url;
      link.download = data.filename;
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(function () { URL.revokeObjectURL(url); },60000);
    }).catch(function (error) {
      window.alert(error.status === 403 ? "У аккаунта нет доступа к этому материалу." :
        "Не удалось открыть материал. Проверьте соединение и попробуйте ещё раз.");
    });
  }
  document.addEventListener("click", openPrivateFile);
  document.addEventListener("keydown", openPrivateFile);
  // Один плеер на страницу. До выбора трека аудио не загружается.
  var player;
  document.querySelectorAll("details[data-playlist]").forEach(function (playlist) {
    var tracks = Array.from(playlist.querySelectorAll("[data-play-track]"));
    if (location.hash === "#" + playlist.parentElement.id) playlist.open = true;
    function playTrack(index) {
      var link = tracks[index];
      if (!link) return;
      var row = link.closest(".mat");
      var body = row.querySelector(".row__body");
      if (!player) {
        player = document.createElement("audio");
        player.controls = true;
      }
      row.appendChild(player);
      player.setAttribute("aria-label", body.querySelector(".row__title").textContent);
      player.src = link.href;
      player.onended = function () { playTrack(index + 1); };
      player.play().catch(function () { /* Остаются доступны штатные кнопки плеера. */ });
    }
    playlist.addEventListener("click", function (event) {
      var link = event.target.closest("[data-play-track], a.row__title");
      if (!link || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      var index = tracks.indexOf(link.closest(".mat").querySelector("[data-play-track]"));
      if (index < 0) return;
      event.preventDefault();
      playTrack(index);
    });
  });
  initFilms();
  initBackLink();
  initPhonePlaceholders();
  initTelegramApp();
})();
