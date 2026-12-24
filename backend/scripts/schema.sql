-- Таблицы API (YDB). Применяет scripts/migrate.js при каждой выкладке:
-- IF NOT EXISTS — существующие таблицы не трогаются. Менять колонки
-- существующей таблицы — отдельной миграцией (ALTER TABLE), не здесь.
-- Statements separated by ";" at end of line.

-- Пользователи. Вход Telegram — telegram_id, вход Google — google_sub; у
-- одного пользователя может быть оба (привязка в меню аккаунта).
-- rev — номер последнего изменения его карточек; rows_count/bytes_total —
-- сколько у него строк и байт; quota_day/quota_writes — счётчик записей за
-- сутки (UTC). Время — Timestamp, остальные отметки времени — мс (Uint64).
CREATE TABLE IF NOT EXISTS users (
  id Utf8 NOT NULL,
  telegram_id Int64,
  google_sub Utf8,
  name Utf8,
  photo_url Utf8,
  created_at Timestamp,
  rev Uint64,
  rows_count Uint32,
  bytes_total Uint64,
  quota_day Uint32,
  quota_writes Uint32,
  PRIMARY KEY (id),
  INDEX idx_telegram GLOBAL SYNC ON (telegram_id),
  INDEX idx_google GLOBAL SYNC ON (google_sub)
);

-- Карточки: одна строка — одна колода (deck:<id>), свои слова в колоде
-- сайта (extra:<id>), папки (folders) или прогресс колоды (progress:<id>).
-- data — JSON-текст; удалённая строка остаётся с deleted = true, чтобы
-- удаление дошло до других устройств. Ключ начинается с user_id: все строки
-- пользователя лежат рядом, чужие не читаются.
CREATE TABLE IF NOT EXISTS cards (
  user_id Utf8 NOT NULL,
  id Utf8 NOT NULL,
  data Utf8,
  deleted Bool,
  updated_at Uint64,
  size Uint32,
  rev Uint64,
  PRIMARY KEY (user_id, id)
);

-- Владельцы общих папок: строка есть, пока у пользователя есть хотя бы одна
-- папка с отметкой «общая» (её пишет сервер, когда пользователь сохраняет
-- папки). По ней GET /public находит общие папки, не перебирая все карточки.
CREATE TABLE IF NOT EXISTS public_owners (
  user_id Utf8 NOT NULL,
  updated_at Uint64,
  PRIMARY KEY (user_id)
);

-- История помощника. При откате приложения таблица сохраняется.
CREATE TABLE IF NOT EXISTS chat_history (
  user_id Utf8 NOT NULL,
  data Utf8,
  PRIMARY KEY (user_id)
);

CREATE TABLE IF NOT EXISTS admin_drafts (
  id Utf8 NOT NULL,
  base_sha Utf8,
  revision Uint32,
  patch Utf8,
  PRIMARY KEY (id)
);

CREATE TABLE IF NOT EXISTS admin_audit (
  event_id Utf8 NOT NULL,
  actor Utf8,
  action Utf8,
  target Utf8,
  created_at Timestamp,
  PRIMARY KEY (event_id)
);

CREATE TABLE IF NOT EXISTS account_admin_state (
  user_id Utf8 NOT NULL,
  role Utf8,
  status Utf8,
  revision Uint32,
  PRIMARY KEY (user_id)
);

CREATE TABLE IF NOT EXISTS file_grants (
  ref Utf8 NOT NULL,
  user_id Utf8 NOT NULL,
  allowed Bool,
  revision Uint32,
  PRIMARY KEY (ref,user_id)
);

CREATE TABLE IF NOT EXISTS activity_events (
  event_id Utf8 NOT NULL,
  kind Utf8,
  subject Utf8,
  material Utf8,
  recorded Timestamp,
  PRIMARY KEY (event_id),
  INDEX idx_recorded GLOBAL SYNC ON (recorded)
) WITH (TTL = Interval("P90D") ON recorded);

CREATE TABLE IF NOT EXISTS platform_settings (
  name Utf8 NOT NULL,
  revision Uint32 NOT NULL,
  value Utf8,
  PRIMARY KEY (name,revision)
);

CREATE TABLE IF NOT EXISTS ai_receipts (
  id Utf8 NOT NULL,
  generation Utf8,
  recorded Timestamp,
  PRIMARY KEY (id)
);

CREATE TABLE IF NOT EXISTS ai_rate (
  bucket Utf8 NOT NULL,
  hits Utf8,
  recorded Timestamp,
  PRIMARY KEY (bucket)
) WITH (TTL = Interval("PT1H") ON recorded);

CREATE TABLE IF NOT EXISTS ai_usage (
  month Utf8 NOT NULL,
  subject Utf8 NOT NULL,
  charged Uint64,
  PRIMARY KEY (month,subject)
);

CREATE TABLE IF NOT EXISTS ai_reservations (
  id Utf8 NOT NULL,
  month Utf8,
  subject Utf8,
  reserved Uint64,
  actual Uint64,
  settled Bool,
  error Utf8,
  recorded Timestamp,
  PRIMARY KEY (id)
);

CREATE TABLE IF NOT EXISTS deck_reports (
  deck Utf8 NOT NULL,
  actor Utf8 NOT NULL,
  reason Utf8,
  PRIMARY KEY (deck,actor)
);

CREATE TABLE IF NOT EXISTS admin_uploads (
  id Utf8 NOT NULL,
  revision Uint32,
  value Utf8,
  PRIMARY KEY (id)
);

CREATE TABLE IF NOT EXISTS admin_releases (
  id Utf8 NOT NULL,
  actor Utf8,
  base Utf8,
  digest Utf8,
  manifest Utf8,
  state Utf8,
  run Utf8,
  created Timestamp,
  PRIMARY KEY (id)
);

CREATE TABLE IF NOT EXISTS account_activity (
  user_id Utf8 NOT NULL,
  seen Timestamp,
  PRIMARY KEY (user_id)
);

CREATE TABLE IF NOT EXISTS deployment_config (
  id Utf8 NOT NULL,
  ciphertext Utf8,
  PRIMARY KEY (id)
);
