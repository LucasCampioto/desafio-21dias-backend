/**
 * Roda só o job local do Telegram (lembretes a cada minuto + mensagens do bot),
 * sem subir a API. Normalmente não precisa: `npm start` já liga o job quando
 * TELEGRAM_LOCAL_JOB=true no .env.
 */
require('dotenv').config()
const { startTelegramLocalJob } = require('../src/services/telegramLocalJob')

startTelegramLocalJob().catch((err) => {
  console.error('Falhou:', err.message)
  process.exit(1)
})
