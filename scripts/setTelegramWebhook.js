/**
 * Aponta o bot para o webhook do backend e registra os comandos.
 * Uso: npm run telegram:webhook [-- https://seu-backend/telegram/webhook]
 *      npm run telegram:webhook -- --delete   (remove o webhook)
 */
require('dotenv').config()
const config = require('../src/config')
const telegram = require('../src/adapters/telegram')

async function main() {
  if (!config.telegramBotToken) throw new Error('Defina TELEGRAM_BOT_TOKEN no .env')
  if (!config.telegramWebhookSecret) throw new Error('Defina TELEGRAM_WEBHOOK_SECRET no .env')
  if (process.argv.includes('--delete')) {
    await telegram.call('deleteWebhook', {})
    console.log('Webhook removido (agora dá para usar npm run telegram:dev).')
    return
  }
  const base = process.env.BACKEND_URL || 'https://desafio-21dias-backend.vercel.app'
  const url = process.argv[2] || `${base.replace(/\/$/, '')}/telegram/webhook`

  await telegram.setWebhook(url, config.telegramWebhookSecret)
  await telegram.setMyCommands([
    { command: 'hoje', description: 'Ver as tarefas de hoje' },
    { command: 'parar', description: 'Desconectar este chat' },
  ])
  const info = await telegram.call('getWebhookInfo', {})
  console.log('Webhook registrado:', info.url)
  if (info.last_error_message) console.log('Último erro do Telegram:', info.last_error_message)
}

main().catch((err) => {
  console.error('Falhou:', err.message)
  process.exit(1)
})
