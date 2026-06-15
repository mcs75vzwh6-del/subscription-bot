import type { Bot } from "grammy";
import {
  getPendingReminders,
  markReminded,
  getUserTimezone,
} from "./db.js";
import { formatDateRu, reminderDateForTarget, todayIsoInTimezone } from "./format.js";

export function buildReminderMessage(
  serviceName: string,
  targetDateIso: string,
  cancelUrl: string | null,
): string {
  const dateRu = formatDateRu(targetDateIso);
  const linkLine = cancelUrl
    ? `Ссылка для отключения: ${cancelUrl}`
    : "Ссылку для отключения не нашёл — зайди на сайт сервиса → Подписка / Оплата → Отмена.";

  return (
    `Напоминание: пора отключить подписку.\n\n` +
    `Отключить: ${serviceName}\n` +
    `Срок: ${dateRu}\n` +
    linkLine
  );
}

export async function runReminders(bot: Bot): Promise<void> {
  const hour = Number(process.env.REMINDER_HOUR ?? "10");
  const pending = getPendingReminders();

  for (const sub of pending) {
    if (!sub.target_date) continue;

    const userTz = getUserTimezone(sub.telegram_id);
    const userToday = todayIsoInTimezone(userTz);
    const expectedReminder = reminderDateForTarget(sub.target_date);

    if (userToday !== expectedReminder) continue;

    const localHour = Number(
      new Intl.DateTimeFormat("en-US", {
        timeZone: userTz,
        hour: "numeric",
        hour12: false,
      }).format(new Date()),
    );

    if (localHour < hour) continue;

    const text = buildReminderMessage(
      sub.service_name,
      sub.target_date,
      sub.cancel_url,
    );

    try {
      await bot.api.sendMessage(sub.telegram_id, text);
      markReminded(sub.id);
    } catch (err) {
      console.error(`Reminder failed for sub ${sub.id}:`, err);
    }
  }
}
