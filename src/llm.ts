import OpenAI from "openai";
import { todayIsoInTimezone } from "./format.js";
import type { RecordType } from "./db.js";
const openai = getOpenAI();

export type ParsedSubscription = {
  intent_kind: RecordType;
  service_name: string | null;
  /** Дата, к которой нужно отключить (только cancel_reminder) */
  target_date: string | null;
  /** Дата следующего списания */
  billing_date: string | null;
  amount: number | null;
  currency: string | null;
  payment_label: string | null;
  confidence: number;
  needs_clarification: boolean;
  clarification_question: string | null;
};

export function getOpenAI() {
  const apiKey = process.env.OPENAI_API_KEY;

  if (!apiKey) {
    throw new Error("Missing OPENAI_API_KEY");
  }

  return new OpenAI({ apiKey });
}



const SYSTEM_PROMPT = `Ты помощник Telegram-бота для учёта подписок. Пользователь пишет на русском в свободной форме.

Определи intent_kind:
- "storage" — просто сохранить информацию о подписке (вести учёт), без напоминания об отмене.
- "cancel_reminder" — напомнить отключить подписку к определённой дате (триал, отмена).

Извлеки поля:
- service_name (обязательно): название сервиса (Netflix, Яндекс Плюс, Hulu…)
- target_date: YYYY-MM-DD — день, к которому нужно УЖЕ отключить (только для cancel_reminder)
- billing_date: YYYY-MM-DD — дата следующего списания / продления (если упомянута)
- amount: число (стоимость), если упомянута
- currency: RUB | USD | EUR … (по умолчанию RUB, если рубли/₽)
- payment_label: карта или способ оплаты («Visa ••4242», «СБП», «PayPal»), если упомянут

Правила дат (часовой пояс в запросе):
- «через месяц», «25 июня», «завтра» — переводи в YYYY-MM-DD относительно «сегодня»
- Для storage дата отмены не нужна — target_date: null
- Для cancel_reminder без даты отмены — target_date: null, needs_clarification: true

Если пользователь явно только хранит подписку без отмены — intent_kind: storage.
Если просит напомнить отключить / триал / не забыть отменить — cancel_reminder.

confidence: 0..1
clarification_question: короткий вопрос по-русски при needs_clarification, иначе null

Ответь ТОЛЬКО JSON:
{"intent_kind":"storage"|"cancel_reminder","service_name":"...","target_date":null|"YYYY-MM-DD","billing_date":null|"YYYY-MM-DD","amount":null|number,"currency":"RUB"|null,"payment_label":null|"...","confidence":0.9,"needs_clarification":false,"clarification_question":null}`;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function normalizeDateField(
  value: string | null | undefined,
): string | null {
  if (!value) return null;
  return ISO_DATE.test(value) ? value : null;
}

export async function parseUserMessage(
  text: string,
  timezone: string,
  forcedKind?: RecordType,
): Promise<ParsedSubscription> {
  const today = todayIsoInTimezone(timezone);
  const model = process.env.OPENAI_MODEL ?? "gpt-4o-mini";

  const modeHint = forcedKind
    ? `\nРежим задан явно: ${forcedKind === "storage" ? "только хранение" : "напоминание об отмене"}.`
    : "";

  const completion = await openai.chat.completions.create({
    model,
    temperature: 0.2,
    response_format: { type: "json_object" },
    messages: [
      { role: "system", content: SYSTEM_PROMPT },
      {
        role: "user",
        content:
          `Сегодня: ${today}\nЧасовой пояс: ${timezone}${modeHint}\n\nСообщение:\n${text}`,
      },
    ],
  });

  const raw = completion.choices[0]?.message?.content;
  if (!raw) {
    return emptyClarification(
      forcedKind ?? "storage",
      "Не удалось разобрать сообщение. Укажи сервис, например: «Netflix 599 руб, списание 15 июля».",
    );
  }

  const parsed = JSON.parse(raw) as ParsedSubscription;

  if (forcedKind) parsed.intent_kind = forcedKind;

  if (
    parsed.intent_kind !== "storage" &&
    parsed.intent_kind !== "cancel_reminder"
  ) {
    parsed.intent_kind = forcedKind ?? "storage";
  }

  parsed.target_date = normalizeDateField(parsed.target_date);
  parsed.billing_date = normalizeDateField(parsed.billing_date);

  if (typeof parsed.amount === "string") {
    parsed.amount = Number(parsed.amount);
  }
  if (parsed.amount !== null && Number.isNaN(parsed.amount)) {
    parsed.amount = null;
  }

  if (!parsed.currency?.trim()) parsed.currency = "RUB";

  if (!parsed.service_name?.trim()) {
    parsed.needs_clarification = true;
    parsed.clarification_question =
      parsed.clarification_question ?? "Какой сервис? (обязательно)";
  }

  if (
    parsed.intent_kind === "cancel_reminder" &&
    !parsed.target_date &&
    !parsed.needs_clarification
  ) {
    parsed.needs_clarification = true;
    parsed.clarification_question =
      parsed.clarification_question ??
      "До какой даты нужно отключить? Например: 25 июня 2026.";
  }

  if (parsed.confidence < 0.6 && !parsed.needs_clarification) {
    parsed.needs_clarification = true;
    parsed.clarification_question =
      parsed.clarification_question ??
      "Проверь: всё верно? Можешь уточнить сервис и даты.";
  }

  return parsed;
}

function emptyClarification(
  kind: RecordType,
  question: string,
): ParsedSubscription {
  return {
    intent_kind: kind,
    service_name: null,
    target_date: null,
    billing_date: null,
    amount: null,
    currency: null,
    payment_label: null,
    confidence: 0,
    needs_clarification: true,
    clarification_question: question,
  };
}
