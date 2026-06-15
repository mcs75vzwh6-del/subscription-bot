import "dotenv/config";
import cron from "node-cron";
import { createBot } from "./bot.js";
import { initDb } from "./db.js";
import { runReminders } from "./reminders.js";

const token = process.env.BOT_TOKEN?.trim();
if (!token) {
  console.error("BOT_TOKEN is not set. Copy .env.example to .env");
  process.exit(1);
}

const botTokenPattern = /^\d+:[A-Za-z0-9_-]{30,}$/;
const tokenLooksLikePlaceholder =
  /your_telegram|botfather|example|xxx/i.test(token) || token.startsWith("your_");

if (!botTokenPattern.test(token) || tokenLooksLikePlaceholder) {
  console.error(
    "BOT_TOKEN looks invalid or still a placeholder from .env.example.\n" +
      "Edit the file .env (not .env.example) in the project folder:\n" +
      "  ~/Documents/subscription-bot/.env\n" +
      "Get a real token from @BotFather and set:\n" +
      "  BOT_TOKEN=123456789:AAHxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx\n" +
      "(no quotes; token is ~46 characters and starts with digits)",
  );
  process.exit(1);
}

const openaiKey = process.env.OPENAI_API_KEY?.trim();
if (!openaiKey) {
  console.error("OPENAI_API_KEY is not set. Copy .env.example to .env");
  process.exit(1);
}

if (/your_openai|example|xxx/i.test(openaiKey) || !openaiKey.startsWith("sk-")) {
  console.warn(
    "Warning: OPENAI_API_KEY may be a placeholder. Use a key from platform.openai.com",
  );
}

initDb();
const bot = createBot(token);

const cronExpr = process.env.REMINDER_CRON ?? "0 * * * *";
cron.schedule(cronExpr, () => {
  runReminders(bot).catch((err) => console.error("Cron reminders:", err));
});

bot.catch((err) => console.error("Bot error:", err));

console.log("Subscription bot started (long polling)");
void bot.start();
