# Первоначальный аудит видимости библиотеки

> Этот отчёт относится к первому этапу PR №30 (`fc64df9`). [Текущая навигация, архив и обложки журналов](../journals/README.md).

Срез от 28 декабря 2026 года. База проверки — `1107a83` после PR №29. Проверены все 133 HTML-адреса в `library/`.

| Что считали | До | После |
|---|---:|---:|
| Страницы HSK внутри стандартов | 91 | 48 |
| Подразделы практики | 5 | 2 |
| Все страницы библиотеки без технических перенаправлений | 131 | 85 |
| Из них доступно в навигации, без четырёх закрытых предметов CSCA | 127 | 81 |
| HTML-файлы в библиотеке, включая перенаправления | 133 | 139 |

Из исходных 133 адресов 87 остались вне очистки. В их числе два прежних перенаправления учебников и четыре страницы «Скоро» в CSCA (`chemistry`, `humanities`, `physics`, `science`). CSCA и Roadmap не менялись. В исходной сборке sitemap отсутствовала. Новая карта библиотеки в артефакте Pages содержит 81 URL.

## Все 46 скрытых страниц

Скрыты 13 страниц фонетики, 13 разговорных фраз, 13 культуры и традиций, 4 иероглифики и 3 подраздела практики. Каждый адрес отдаёт HTML с noindex, немедленным переходом к родителю и обычной резервной ссылкой.

| № | Исходный адрес | Раздел | Переход |
|---:|---|---|---|
| 1 | `library/hsk-1/2.0/culture.html` | Культура и традиции | `library/hsk-1/index.html` |
| 2 | `library/hsk-1/2.0/phonetics.html` | Фонетика и произношение | `library/hsk-1/index.html` |
| 3 | `library/hsk-1/2.0/speaking.html` | Разговорные фразы | `library/hsk-1/index.html` |
| 4 | `library/hsk-1/3.0/culture.html` | Культура и традиции | `library/hsk-1/index.html` |
| 5 | `library/hsk-1/3.0/phonetics.html` | Фонетика и произношение | `library/hsk-1/index.html` |
| 6 | `library/hsk-1/3.0/speaking.html` | Разговорные фразы | `library/hsk-1/index.html` |
| 7 | `library/hsk-2/2.0/culture.html` | Культура и традиции | `library/hsk-2/index.html` |
| 8 | `library/hsk-2/2.0/phonetics.html` | Фонетика и произношение | `library/hsk-2/index.html` |
| 9 | `library/hsk-2/2.0/speaking.html` | Разговорные фразы | `library/hsk-2/index.html` |
| 10 | `library/hsk-2/3.0/culture.html` | Культура и традиции | `library/hsk-2/index.html` |
| 11 | `library/hsk-2/3.0/phonetics.html` | Фонетика и произношение | `library/hsk-2/index.html` |
| 12 | `library/hsk-2/3.0/speaking.html` | Разговорные фразы | `library/hsk-2/index.html` |
| 13 | `library/hsk-3/2.0/characters.html` | Иероглифика | `library/hsk-3/index.html` |
| 14 | `library/hsk-3/2.0/culture.html` | Культура и традиции | `library/hsk-3/index.html` |
| 15 | `library/hsk-3/2.0/phonetics.html` | Фонетика и произношение | `library/hsk-3/index.html` |
| 16 | `library/hsk-3/2.0/speaking.html` | Разговорные фразы | `library/hsk-3/index.html` |
| 17 | `library/hsk-3/3.0/culture.html` | Культура и традиции | `library/hsk-3/index.html` |
| 18 | `library/hsk-3/3.0/phonetics.html` | Фонетика и произношение | `library/hsk-3/index.html` |
| 19 | `library/hsk-3/3.0/speaking.html` | Разговорные фразы | `library/hsk-3/index.html` |
| 20 | `library/hsk-4/2.0/characters.html` | Иероглифика | `library/hsk-4/index.html` |
| 21 | `library/hsk-4/2.0/culture.html` | Культура и традиции | `library/hsk-4/index.html` |
| 22 | `library/hsk-4/2.0/phonetics.html` | Фонетика и произношение | `library/hsk-4/index.html` |
| 23 | `library/hsk-4/2.0/speaking.html` | Разговорные фразы | `library/hsk-4/index.html` |
| 24 | `library/hsk-4/3.0/culture.html` | Культура и традиции | `library/hsk-4/index.html` |
| 25 | `library/hsk-4/3.0/phonetics.html` | Фонетика и произношение | `library/hsk-4/index.html` |
| 26 | `library/hsk-4/3.0/speaking.html` | Разговорные фразы | `library/hsk-4/index.html` |
| 27 | `library/hsk-5/2.0/characters.html` | Иероглифика | `library/hsk-5/index.html` |
| 28 | `library/hsk-5/2.0/culture.html` | Культура и традиции | `library/hsk-5/index.html` |
| 29 | `library/hsk-5/2.0/phonetics.html` | Фонетика и произношение | `library/hsk-5/index.html` |
| 30 | `library/hsk-5/2.0/speaking.html` | Разговорные фразы | `library/hsk-5/index.html` |
| 31 | `library/hsk-5/3.0/culture.html` | Культура и традиции | `library/hsk-5/index.html` |
| 32 | `library/hsk-5/3.0/phonetics.html` | Фонетика и произношение | `library/hsk-5/index.html` |
| 33 | `library/hsk-5/3.0/speaking.html` | Разговорные фразы | `library/hsk-5/index.html` |
| 34 | `library/hsk-6/2.0/characters.html` | Иероглифика | `library/hsk-6/index.html` |
| 35 | `library/hsk-6/2.0/culture.html` | Культура и традиции | `library/hsk-6/index.html` |
| 36 | `library/hsk-6/2.0/phonetics.html` | Фонетика и произношение | `library/hsk-6/index.html` |
| 37 | `library/hsk-6/2.0/speaking.html` | Разговорные фразы | `library/hsk-6/index.html` |
| 38 | `library/hsk-6/3.0/culture.html` | Культура и традиции | `library/hsk-6/index.html` |
| 39 | `library/hsk-6/3.0/phonetics.html` | Фонетика и произношение | `library/hsk-6/index.html` |
| 40 | `library/hsk-6/3.0/speaking.html` | Разговорные фразы | `library/hsk-6/index.html` |
| 41 | `library/hsk-7-9/3.0/culture.html` | Культура и традиции | `library/hsk-7-9/index.html` |
| 42 | `library/hsk-7-9/3.0/phonetics.html` | Фонетика и произношение | `library/hsk-7-9/index.html` |
| 43 | `library/hsk-7-9/3.0/speaking.html` | Разговорные фразы | `library/hsk-7-9/index.html` |
| 44 | `library/practice/dialogues.html` | Диалоги и разговоры | `library/practice/index.html` |
| 45 | `library/practice/listening.html` | Аудирование | `library/practice/index.html` |
| 46 | `library/practice/writing.html` | Письменные упражнения | `library/practice/index.html` |

## Ранее скрытые категории

Следующие категории уже были пустыми в настройках, без HTML-файлов. Для них добавлены шесть резервных переходов к `library/additional/index.html`. Так первая публикация меняет уже отслеживаемый файл и попадает в штатный выпуск с `git add --update`.

- Фонетика (углублённая) — `library/additional/advanced-phonetics.html`
- Грамматика (справочник) — `library/additional/grammar-reference.html`
- Иероглифика (углублённая) — `library/additional/advanced-characters.html`
- Разговорный китайский — `library/additional/spoken-chinese.html`
- Хань Юй Пинь Инь — `library/additional/pinyin.html`
- Каллиграфия — `library/additional/calligraphy.html`

## Источники и сохранность

- В каталоге 371 запись. Опубликовано 340, в черновиках 28, в архиве 3. Из 923 вложений опубликовано 918. Среди них 586 MP3, 223 PDF, 100 MP4, 5 PPTX, 1 DOCX и 3 изображения. Каталог, файлы и обложки из PR №29 не изменены.
- Все 913 публичных объектов из каталога ответили на HEAD с HTTP 200 и совпали по размеру. Листинг публичного бакета запрещён. Листинг приватного бакета подтвердил шесть закрытых вложений с учётом архива и черновиков по размеру и ключу с SHA-256 либо ETag старого файла. Все четыре локальных изображения совпали по контрольным суммам. Повторное скачивание и побайтовая сверка удалённых файлов не выполнялись.
- Из шести внешних ссылок пять опубликованы, одна в черновике. Все шесть ответили HTTP 200 после переходов. Чтение доступно по внешней ссылке, говорение содержит три изображения с упражнениями. Сохранены оба раздела с номерами 01 и 02.
- Проверены размещения, ресурсы по уровням и стандартам, проекции публичных и закрытых файлов, поиск и динамический список 100 фильмов. Черновики и архивы исключены. Опубликованные материалы по индивидуальному доступу сохраняют прежнюю авторизацию. Временная недоступность сети при генерации не меняет видимость.
- Источники проверки — снимок репозитория и метаданные Object Storage. Данные не выпущенных из админки правок в production-базе не читались. Запись в production и хранилища не выполнялась.

## Проверки

- `python3 scripts/test_library_catalog.py` проверяет в том числе пустое состояние, черновик, первую публикацию, удаление, повторную публикацию, возврат в черновик и архив на тестовых записях. Проверяются HTML, соседи, родитель, поиск, sitemap и список направлений загрузки.
- `python3 scripts/generate_pages.py --check` и повторная генерация без расхождений. Для проверки артефакта используется `python3 scripts/admin_pages.py <пустая-папка> <SHA>`.
- В backend прошли 116 тестов, включая загрузку и подготовку выпуска во все 104 настроенных места размещения HSK, практики и дополнительных подборок. Отдельная подборка ресурсов строится из записей resources.
- Проверены локальные ссылки и якоря HTML и поиска в выгрузке. В библиотеке нет битых ссылок и переходов из навигации на скрытые страницы. За её пределами якорь `#new-deck` обрабатывает маршрутизатор карточек.
- Chromium при ширине 320, 390 и 1440 пикселей. Проверены обзор библиотеки, HSK, практика, чтение, говорение, бизнес-китайский, поиск и старые адреса. Проверка интерфейса админки использовала тестовую сессию и локальные варианты размещения без отправки файлов.

## Скриншоты

| Страница | До | После |
|---|---|---|
| Практика, 1440 px | [До](practice-1440-before.png) | [После](practice-1440-after.png) |
| Практика, 390 px | [До](practice-390-before.png) | [После](practice-390-after.png) |
| HSK 1 · Словарь, 1440 px | [До](hsk-1440-before.png) | [После](hsk-1440-after.png) |
| HSK 1 · Словарь, 390 px | [До](hsk-390-before.png) | [После](hsk-390-after.png) |
