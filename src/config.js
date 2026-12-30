require('dotenv').config()

const config = {
  port: Number(process.env.PORT) || 3000,
  mongodbUri: process.env.MONGODB_URI || 'mongodb://localhost:27017/quantum-journal',
  jwtSecret: process.env.JWT_SECRET || 'dev-secret-change-in-production',
  agentsUrl: process.env.AGENTS_URL || 'http://localhost:8000',
  agentsApiKey: process.env.AGENTS_API_KEY || '',
  corsOrigin: process.env.CORS_ORIGIN || 'http://localhost:5174',
  corsAllowVercelPreviews: process.env.CORS_ALLOW_VERCEL_PREVIEWS === 'true',
  telegramBotToken: process.env.TELEGRAM_BOT_TOKEN || '',
  telegramBotUsername: (process.env.TELEGRAM_BOT_USERNAME || '').replace(/^@/, ''),
  telegramWebhookSecret: process.env.TELEGRAM_WEBHOOK_SECRET || '',
  telegramApiUrl: process.env.TELEGRAM_API_URL || 'https://api.telegram.org',
  cronSecret: process.env.CRON_SECRET || '',
  telegramLocalJob: process.env.TELEGRAM_LOCAL_JOB === 'true' && !process.env.VERCEL,
  appUrl: (process.env.APP_URL || 'http://localhost:5174').replace(/\/$/, ''),
}

module.exports = config
