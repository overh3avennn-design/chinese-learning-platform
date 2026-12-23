# PR №17 · точка продолжения

Ветка feature/ai-performance-streaming, исходный коммит ca2a689. Не деплоить production, не менять рабочую YDB, лимиты и модели, не создавать платные ресурсы, не сливать с main. Секреты в отчёт не включать.

Уже готовы SSE Polza → NDJSON → браузер, частичные ответы, бюджет и схема ai_rate. Результаты предыдущей серии в ai-worker/GATEWAY.md. 115 проверок Node.js, 16 Python, Chromium и частичная проверка WKWebView прошли. Реального замера из РФ нет.

Следующий шаг — сверить YDB с окружением действующей функции, доступные площадки, возможности Serverless Containers. Далее добавить безопасную проверку потока, конфигурацию адреса и развёртывания, сверку резервов, регрессии. Обновить этот файл и PR после проверок.

## Сверка production 24.12.2026

Точная строка подключения функции chinese-api совпала с endpoint chinese-db, DEPLOYED_SHA ec980fd426. В platform_settings восемь записей, ни одной с name="ai". В ai_reservations и ai_usage по нулю строк. В сервисном снимке нет настроенного aiServiceKey и нет записей aiPriceCaps. Вход в админку не создаёт политику, getConfig возвращает defaults до первого сохранения. Базу не изменяли.

Wrangler показал 100% трафика версии от 21 декабря с QWEN_MODEL qwen/qwen3.8-flash, QWEN_VISION_MODEL qwen/qwen3.8-omni-flash и reasoning none для обеих. У действующего Worker есть RATE_LIMITER, нет привязок BUDGET_API и AI_SERVICE_KEY. Трафик через финансовый механизм PR не подтверждён. Фактические лимиты ключа Polza неизвестны.

В каталоге 12 сервисных аккаунтов, функция использует chineasy-admin-runtime. Нет ВМ, Serverless Containers, Container Registry и секретов Lockbox. В GitHub только chineasy-production и github-pages. Отдельная оплаченная площадка не найдена. Ресурсы не создавать. Дальше — изолированный тест YDB, проба потока без ключа, готовность и автоматизация.

В PR checks добавлена проверка схемы ai_rate дважды и операций бюджета на одноразовой локальной YDB в Docker. Источник подключения жёстко ограничен localhost, тестовые числа не используются в приложении. После push проверить результат задания AI migration on disposable YDB.
