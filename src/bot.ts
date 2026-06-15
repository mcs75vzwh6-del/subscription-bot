import { Bot, InlineKeyboard, type Context } from "grammy";
import {
  deleteSubscription,
  getUserTimezone,
  insertSubscription,
  listSubscriptions,
  type InsertSubscriptionInput,
  type RecordType,
  upsertUser,
} from "./db.js";
import {
  formatDateRu,
  formatPendingPreview,
  formatSubscriptionCard,
  reminderDateForTarget,
} from "./format.js";
import { parseUserMessage } from "./llm.js";
import { matchService } from "./service-matcher.js";

export type PendingConfirmation = InsertSubscriptionInput;

const pending = new Map<number, PendingConfirmation>();
const inputMode = new Map<number, RecordType>();

const CONFIRM_PREFIX = "confirm:";
const CANCEL_PREFIX = "cancel:";
const DELETE_PREFIX = "delete:";

const WELCOME_TEXT =
  "Привет! Я помогаю вести учёт подписок и напоминать об отмене.\n\n" +
  "Две команды:\n" +
  "📋 /hranit — сохранить подписку (сервис обязателен; цена, дата списания и карта — по желанию)\n" +
  "⏰ /napomni — напоминание отключить к дате (нужны сервис и дата отмены)\n\n" +
  "Можно просто написать текстом — я постараюсь понять, что вы имели в виду.\n\n" +
  "/list — все записи\n" +
  "/help — подробнее";

const HELP_TEXT =
  "📋 /hranit — хранить информацию о подписке\n" +
  "Обязательно: название сервиса.\n" +
  "По желанию: стоимость, дата списания, карта/способ оплаты.\n" +
  "Пример: «Netflix 799 руб, списание 10-го, карта Visa 4242»\n\n" +
  "⏰ /napomni — напоминание об отмене\n" +
  "Обязательно: сервис и дата, до которой нужно отключить.\n" +
  "По желанию: цена, дата списания, способ оплаты.\n" +
  "Пример: «напомни отключить Hulu до 25 июня, триал»\n\n" +
  "За день до даты отмены пришлю напоминание со ссылкой (если сервис в базе).\n\n" +
  "/list — список записей\n" +
  "Удалить — кнопка под записью в /list";

function setMode(telegramId: number, mode: RecordType): void {
  inputMode.set(telegramId, mode);
}

function commandArgs(ctx: Context): string {
  const text = ctx.message?.text;
  if (!text) return "";
  const parts = text.split(/\s+/);
  parts.shift();
  return parts.join(" ").trim();
}

function modePrompt(mode: RecordType): string {
  if (mode === "storage") {
    return (
      "Режим: 📋 хранение подписки.\n\n" +
      "Опиши подписку одним сообщением.\n" +
      "Обязательно — сервис. Можно добавить цену, дату списания, карту.\n" +
      "Пример: «Яндекс Плюс 299 ₽, списание 1 июля, карта ••1234»"
    );
  }
  return (
    "Режим: ⏰ напоминание об отмене.\n\n" +
    "Опиши, что отключить и до какой даты.\n" +
    "Пример: «напомни отменить Okko до 15 июля 2026»"
  );
}

export function createBot(token: string): Bot {
  const bot = new Bot(token);

  bot.command("start", async (ctx) => {
    const id = ctx.from?.id;
    if (!id) return;
    upsertUser(id);
    await ctx.reply(WELCOME_TEXT);
  });

  bot.command("help", async (ctx) => {
    await ctx.reply(HELP_TEXT);
  });

  bot.command(["hranit", "save", "store"], async (ctx) => {
    const id = ctx.from?.id;
    if (!id) return;
    upsertUser(id);
    setMode(id, "storage");
    const rest = commandArgs(ctx);
    if (rest) {
      await handleFreeText(ctx, id, rest, "storage");
      return;
    }
    await ctx.reply(modePrompt("storage"));
  });

  bot.command(["napomni", "remind", "cancel"], async (ctx) => {
    const id = ctx.from?.id;
    if (!id) return;
    upsertUser(id);
    setMode(id, "cancel_reminder");
    const rest = commandArgs(ctx);
    if (rest) {
      await handleFreeText(ctx, id, rest, "cancel_reminder");
      return;
    }
    await ctx.reply(modePrompt("cancel_reminder"));
  });

  bot.command("list", async (ctx) => {
    const id = ctx.from?.id;
    if (!id) return;

    const items = listSubscriptions(id);
    if (items.length === 0) {
      await ctx.reply(
        "Пока нет записей.\n\n/hranit — сохранить подписку\n/napomni — напоминание об отмене",
      );
      return;
    }

    for (const sub of items) {
      const kb = new InlineKeyboard().text(
        "Удалить",
        `${DELETE_PREFIX}${sub.id}`,
      );
      await ctx.reply(formatSubscriptionCard(sub), { reply_markup: kb });
    }
  });

  bot.callbackQuery(new RegExp(`^${CONFIRM_PREFIX}`), async (ctx) => {
    const id = ctx.from?.id;
    if (!id) return;

    const data = pending.get(id);
    if (!data) {
      await ctx.answerCallbackQuery({ text: "Запись устарела. Напиши заново." });
      return;
    }

    insertSubscription(data);
    pending.delete(id);
    inputMode.delete(id);

    let doneText = `Сохранено.\n\n${formatSubscriptionCard({
      ...data,
      id: 0,
      reminded_at: null,
      created_at: "",
    })}`;

    if (data.record_type === "cancel_reminder" && data.target_date) {
      doneText += `\n\nНапомню ${formatDateRu(reminderDateForTarget(data.target_date))}.`;
    }

    await ctx.editMessageText(doneText);
    await ctx.answerCallbackQuery();
  });

  bot.callbackQuery(new RegExp(`^${CANCEL_PREFIX}`), async (ctx) => {
    const id = ctx.from?.id;
    if (id) {
      pending.delete(id);
    }
    await ctx.editMessageText("Отменено. Напиши заново или выбери /hranit / /napomni.");
    await ctx.answerCallbackQuery();
  });

  bot.callbackQuery(new RegExp(`^${DELETE_PREFIX}`), async (ctx) => {
    const id = ctx.from?.id;
    if (!id) return;

    const subId = Number(ctx.callbackQuery.data.slice(DELETE_PREFIX.length));
    const ok = deleteSubscription(id, subId);
    await ctx.answerCallbackQuery({
      text: ok ? "Удалено" : "Не найдено",
    });
    if (ok) {
      await ctx.editMessageText("Запись удалена.");
    }
  });

  bot.on("message:text", async (ctx) => {
    if (ctx.message.text.startsWith("/")) return;

    const id = ctx.from?.id;
    if (!id) return;

    upsertUser(id);
    pending.delete(id);
    const text = ctx.message.text.trim();
    const forced = inputMode.get(id);
    await handleFreeText(ctx, id, text, forced);
  });

  return bot;
}

async function handleFreeText(
  ctx: Context,
  telegramId: number,
  text: string,
  forcedKind?: RecordType,
): Promise<void> {
  const chatId = ctx.chat?.id;
  if (!chatId) return;

  const timezone = getUserTimezone(telegramId);
  const thinking = await ctx.reply("Разбираю сообщение…");

  try {
    const parsed = await parseUserMessage(text, timezone, forcedKind);

    if (parsed.needs_clarification || !parsed.service_name) {
      await ctx.api.editMessageText(
        chatId,
        thinking.message_id,
        parsed.clarification_question ??
          "Укажи сервис. Для отмены — ещё дату. Или выбери /hranit / /napomni.",
      );
      return;
    }

    const match = matchService(parsed.service_name);
    const serviceName = match?.display_name ?? parsed.service_name;
    const cancelUrl =
      parsed.intent_kind === "cancel_reminder"
        ? (match?.cancel_url ?? null)
        : null;

    const record: PendingConfirmation = {
      telegram_id: telegramId,
      raw_message: text,
      record_type: parsed.intent_kind,
      service_name: serviceName,
      target_date:
        parsed.intent_kind === "cancel_reminder" ? parsed.target_date : null,
      billing_date: parsed.billing_date,
      amount: parsed.amount,
      currency: parsed.currency,
      payment_label: parsed.payment_label?.trim() || null,
      cancel_url: cancelUrl,
    };

    pending.set(telegramId, record);

    const kb = new InlineKeyboard()
      .text("Да, верно", `${CONFIRM_PREFIX}yes`)
      .text("Отмена", `${CANCEL_PREFIX}no`);

    await ctx.api.editMessageText(
      chatId,
      thinking.message_id,
      formatPendingPreview(record),
      { reply_markup: kb },
    );
  } catch (err) {
    console.error("Parse error:", err);
    await ctx.api.editMessageText(
      chatId,
      thinking.message_id,
      "Ошибка при разборе. Проверь OPENAI_API_KEY или уточни через /hranit / /napomni.\n\n" +
        "Без OpenAI: /hranit Netflix 799 rub\n/napomni Hulu 2026-06-25",
    );
  }
}
