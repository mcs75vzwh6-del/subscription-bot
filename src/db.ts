import Database from "better-sqlite3";
import { readFileSync, mkdirSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const projectRoot = join(__dirname, "..");

export type RecordType = "storage" | "cancel_reminder";

export type ServiceLink = {
  slug: string;
  display_name: string;
  cancel_url: string;
  aliases: string;
};

export type Subscription = {
  id: number;
  telegram_id: number;
  raw_message: string;
  record_type: RecordType;
  service_name: string;
  target_date: string | null;
  billing_date: string | null;
  amount: number | null;
  currency: string | null;
  payment_label: string | null;
  cancel_url: string | null;
  reminded_at: string | null;
  created_at: string;
};

export type InsertSubscriptionInput = {
  telegram_id: number;
  raw_message: string;
  record_type: RecordType;
  service_name: string;
  target_date: string | null;
  billing_date: string | null;
  amount: number | null;
  currency: string | null;
  payment_label: string | null;
  cancel_url: string | null;
};

let db: Database.Database;

export function getDb(): Database.Database {
  if (!db) throw new Error("Database not initialized. Call initDb() first.");
  return db;
}

export function initDb(databasePath?: string): Database.Database {
  const path =
    databasePath ??
    process.env.DATABASE_PATH ??
    join(projectRoot, "data", "bot.db");

  const dir = dirname(path);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });

  db = new Database(path);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");

  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      telegram_id INTEGER PRIMARY KEY,
      timezone TEXT NOT NULL DEFAULT 'Europe/Moscow',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS service_links (
      slug TEXT PRIMARY KEY,
      display_name TEXT NOT NULL,
      cancel_url TEXT NOT NULL,
      aliases TEXT NOT NULL DEFAULT '[]'
    );

    CREATE TABLE IF NOT EXISTS subscriptions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      telegram_id INTEGER NOT NULL,
      raw_message TEXT NOT NULL,
      record_type TEXT NOT NULL DEFAULT 'storage'
        CHECK(record_type IN ('storage', 'cancel_reminder')),
      service_name TEXT NOT NULL,
      target_date TEXT,
      billing_date TEXT,
      amount REAL,
      currency TEXT DEFAULT 'RUB',
      payment_label TEXT,
      cancel_url TEXT,
      reminded_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (telegram_id) REFERENCES users(telegram_id)
    );

    CREATE INDEX IF NOT EXISTS idx_subscriptions_user
      ON subscriptions (telegram_id, record_type);
  `);

  migrateSubscriptionsIfNeeded();
  seedServiceLinks();
  return db;
}

function migrateSubscriptionsIfNeeded(): void {
  const columns = db
    .prepare("PRAGMA table_info(subscriptions)")
    .all() as Array<{ name: string }>;
  const names = new Set(columns.map((c) => c.name));
  if (names.has("record_type")) return;

  db.exec(`
    CREATE TABLE subscriptions_new (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      telegram_id INTEGER NOT NULL,
      raw_message TEXT NOT NULL,
      record_type TEXT NOT NULL DEFAULT 'cancel_reminder'
        CHECK(record_type IN ('storage', 'cancel_reminder')),
      service_name TEXT NOT NULL,
      target_date TEXT,
      billing_date TEXT,
      amount REAL,
      currency TEXT DEFAULT 'RUB',
      payment_label TEXT,
      cancel_url TEXT,
      reminded_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (telegram_id) REFERENCES users(telegram_id)
    );

    INSERT INTO subscriptions_new (
      id, telegram_id, raw_message, record_type, service_name,
      target_date, billing_date, cancel_url, reminded_at, created_at
    )
    SELECT
      id, telegram_id, raw_message, 'cancel_reminder', service_name,
      target_date, target_date, cancel_url, reminded_at, created_at
    FROM subscriptions;

    DROP TABLE subscriptions;
    ALTER TABLE subscriptions_new RENAME TO subscriptions;

    CREATE INDEX IF NOT EXISTS idx_subscriptions_user
      ON subscriptions (telegram_id, record_type);
  `);
}

function seedServiceLinks(): void {
  const count = db
    .prepare("SELECT COUNT(*) AS c FROM service_links")
    .get() as { c: number };
  if (count.c > 0) return;

  const path = join(projectRoot, "data", "service-links.json");
  const raw = JSON.parse(readFileSync(path, "utf-8")) as Array<{
    slug: string;
    display_name: string;
    cancel_url: string;
    aliases?: string[];
  }>;

  const insert = db.prepare(`
    INSERT INTO service_links (slug, display_name, cancel_url, aliases)
    VALUES (@slug, @display_name, @cancel_url, @aliases)
  `);

  const tx = db.transaction(() => {
    for (const row of raw) {
      insert.run({
        slug: row.slug,
        display_name: row.display_name,
        cancel_url: row.cancel_url,
        aliases: JSON.stringify(row.aliases ?? []),
      });
    }
  });
  tx();
}

export function upsertUser(telegramId: number, timezone?: string): void {
  const tz = timezone ?? process.env.DEFAULT_TIMEZONE ?? "Europe/Moscow";
  getDb()
    .prepare(
      `INSERT INTO users (telegram_id, timezone) VALUES (?, ?)
       ON CONFLICT(telegram_id) DO NOTHING`,
    )
    .run(telegramId, tz);
}

export function getUserTimezone(telegramId: number): string {
  const row = getDb()
    .prepare("SELECT timezone FROM users WHERE telegram_id = ?")
    .get(telegramId) as { timezone: string } | undefined;
  return row?.timezone ?? process.env.DEFAULT_TIMEZONE ?? "Europe/Moscow";
}

export function getAllServiceLinks(): ServiceLink[] {
  return getDb()
    .prepare(
      "SELECT slug, display_name, cancel_url, aliases FROM service_links",
    )
    .all() as ServiceLink[];
}

export function insertSubscription(input: InsertSubscriptionInput): number {
  const result = getDb()
    .prepare(
      `INSERT INTO subscriptions (
        telegram_id, raw_message, record_type, service_name,
        target_date, billing_date, amount, currency, payment_label, cancel_url
      ) VALUES (
        @telegram_id, @raw_message, @record_type, @service_name,
        @target_date, @billing_date, @amount, @currency, @payment_label, @cancel_url
      )`,
    )
    .run(input);
  return Number(result.lastInsertRowid);
}

export function listSubscriptions(telegramId: number): Subscription[] {
  return getDb()
    .prepare(
      `SELECT id, telegram_id, raw_message, record_type, service_name,
              target_date, billing_date, amount, currency, payment_label,
              cancel_url, reminded_at, created_at
       FROM subscriptions
       WHERE telegram_id = ?
       ORDER BY
         COALESCE(billing_date, target_date, '9999-12-31') ASC,
         created_at DESC`,
    )
    .all(telegramId) as Subscription[];
}

export function deleteSubscription(
  telegramId: number,
  id: number,
): boolean {
  const result = getDb()
    .prepare(
      "DELETE FROM subscriptions WHERE id = ? AND telegram_id = ?",
    )
    .run(id, telegramId);
  return result.changes > 0;
}

export function getPendingReminders(): Subscription[] {
  return getDb()
    .prepare(
      `SELECT id, telegram_id, raw_message, record_type, service_name,
              target_date, billing_date, amount, currency, payment_label,
              cancel_url, reminded_at, created_at
       FROM subscriptions
       WHERE record_type = 'cancel_reminder'
         AND target_date IS NOT NULL
         AND reminded_at IS NULL`,
    )
    .all() as Subscription[];
}

export function markReminded(id: number): void {
  getDb()
    .prepare(
      `UPDATE subscriptions SET reminded_at = datetime('now') WHERE id = ?`,
    )
    .run(id);
}
