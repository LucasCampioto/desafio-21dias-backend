/**
 * Job local do Telegram (só para rodar na sua máquina, nunca na Vercel):
 * - dispara os lembretes vencidos a cada minuto (faz o papel do cron-job.org);
 * - busca mensagens/cliques do bot via getUpdates (faz o papel do webhook).
 */
const telegram = require('../adapters/telegram')
const { connectMongo } = require('../adapters/mongo')
const telegramService = require('./telegramService')
const reminderService = require('./reminderService')

const REMINDER_EVERY_MS = 60 * 1000

async function runRemindersOnce() {
  try {
    const stats = await reminderService.runDueReminders()
    const label = `[lembretes ${stats.time || ''}]`
    if (stats.sent || stats.errors) console.log(label, `enviados: ${stats.sent}, erros: ${stats.errors}`)
    return stats
  } catch (err) {
    console.error('[lembretes] erro:', err.message)
    return null
  }
}

async function pollUpdates() {
  let offset = 0
  for (;;) {
    try {
      const updates = await telegram.call('getUpdates', { offset, timeout: 25, allowed_updates: ['message', 'callback_query'] })
      for (const update of updates) {
        offset = update.update_id + 1
        const kind = update.callback_query ? `clique ${update.callback_query.data}` : `mensagem "${update.message?.text || ''}"`
        console.log(`[telegram] ${kind}`)
        await telegramService.handleUpdate(update).catch((err) => console.error('[telegram] erro:', err.message))
      }
    } catch (err) {
      if (err.status === 409) {
        console.error('[telegram] Existe um webhook registrado (produção). Para receber cliques localmente rode: npm run telegram:webhook -- --delete')
        return
      }
      console.error('[telegram] getUpdates falhou:', err.message)
      await new Promise((resolve) => setTimeout(resolve, 3000))
    }
  }
}

async function startTelegramLocalJob() {
  if (!telegram.isConfigured()) {
    console.log('[telegram] job local desligado: TELEGRAM_BOT_TOKEN não definido.')
    return
  }
  await connectMongo()
  const me = await telegram.call('getMe', {})
  console.log(`[telegram] job local ligado: bot @${me.username}, lembretes verificados a cada minuto.`)
  runRemindersOnce()
  setInterval(runRemindersOnce, REMINDER_EVERY_MS)
  pollUpdates()
}

module.exports = { startTelegramLocalJob, runRemindersOnce }
