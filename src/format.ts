import type { Subscription } from "./db.js";

const RU_MONTHS = [
  "января",
  "февраля",
  "марта",
  "апреля",
  "мая",
  "июня",
  "июля",
  "августа",
  "сентября",
  "октября",
  "ноября",
  "декабря",
] as const;

/** ISO date YYYY-MM-DD → «25 июня 2026» */
export function formatDateRu(isoDate: string): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  const month = RU_MONTHS[m - 1];
  if (!month || !d || !y) return isoDate;
  return `${d} ${month} ${y}`;
}

/** Reminder is sent 1 calendar day before target_date */
export function reminderDateForTarget(targetDateIso: string): string {
  const date = new Date(`${targetDateIso}T12:00:00`);
  date.setDate(date.getDate() - 1);
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function todayIsoInTimezone(timezone: string): string {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  return formatter.format(new Date());
}

export function formatAmountRu(
  amount: number | null,
  currency: string | null,
): string | null {
  if (amount === null) return null;
  const cur = currency ?? "RUB";
  if (cur === "RUB") return `${amount} ₽`;
  return `${amount} ${cur}`;
}

const RECORD_LABELS = {
  storage: "📋 Учёт подписки",
  cancel_reminder: "⏰ Напоминание об отмене",
} as const;

export function formatSubscriptionCard(sub: Subscription): string {
  const header = RECORD_LABELS[sub.record_type];
  const lines = [`${header}`, `Сервис: ${sub.service_name}`];

  const price = formatAmountRu(sub.amount, sub.currency);
  if (price) lines.push(`Стоимость: ${price}`);
  if (sub.billing_date) {
    lines.push(`Списание: ${formatDateRu(sub.billing_date)}`);
  }
  if (sub.payment_label) {
    lines.push(`Оплата: ${sub.payment_label}`);
  }

  if (sub.record_type === "cancel_reminder" && sub.target_date) {
    lines.push(`Отключить до: ${formatDateRu(sub.target_date)}`);
    lines.push(
      `Напоминание: ${formatDateRu(reminderDateForTarget(sub.target_date))}`,
    );
    if (sub.cancel_url) lines.push(`Ссылка: ${sub.cancel_url}`);
  }

  return lines.join("\n");
}

export function formatPendingPreview(
  input: Omit<Subscription, "id" | "telegram_id" | "raw_message" | "reminded_at" | "created_at">,
): string {
  const fake: Subscription = {
    id: 0,
    telegram_id: 0,
    raw_message: "",
    record_type: input.record_type,
    service_name: input.service_name,
    target_date: input.target_date,
    billing_date: input.billing_date,
    amount: input.amount,
    currency: input.currency,
    payment_label: input.payment_label,
    cancel_url: input.cancel_url,
    reminded_at: null,
    created_at: "",
  };
  return `Проверь:\n\n${formatSubscriptionCard(fake)}`;
}
