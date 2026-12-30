const config = require('./config')
const { createApp } = require('./app')
const { startTelegramLocalJob } = require('./services/telegramLocalJob')

const app = createApp()

app.listen(config.port, () => {
  console.log(`Backend rodando em http://localhost:${config.port}`)
  // Só local: na Vercel o entrypoint é api/index.js, então este job nunca roda lá.
  if (config.telegramLocalJob) {
    startTelegramLocalJob().catch((err) => console.error('[telegram] job local falhou:', err.message))
  }
})
