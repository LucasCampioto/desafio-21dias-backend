const crypto = require('crypto')
const express = require('express')
const config = require('../config')
const telegramService = require('../services/telegramService')
const { authMiddleware } = require('../middleware/auth')

const router = express.Router()

function safeEqual(a, b) {
  const left = Buffer.from(String(a || ''))
  const right = Buffer.from(String(b || ''))
  return left.length === right.length && crypto.timingSafeEqual(left, right)
}

// Chamado pelo Telegram: protegido pelo secret_token registrado no setWebhook.
router.post('/webhook', async (req, res) => {
  if (!config.telegramWebhookSecret || !safeEqual(req.get('x-telegram-bot-api-secret-token'), config.telegramWebhookSecret)) {
    return res.status(401).json({ error: 'Não autorizado' })
  }
  try {
    await telegramService.handleUpdate(req.body)
  } catch (err) {
    // Responde 200 mesmo assim para o Telegram não reenviar o mesmo update em loop.
    console.error('[telegram] erro no webhook:', err)
  }
  res.json({ ok: true })
})

router.use(authMiddleware)

const handle = (fn) => async (req, res, next) => {
  try {
    await fn(req, res)
  } catch (err) {
    next(err)
  }
}

router.get('/status', handle(async (req, res) => res.json(await telegramService.getStatus(req.userId))))
router.post('/link-code', handle(async (req, res) => res.json(await telegramService.createLinkCode(req.userId))))
router.put('/settings', handle(async (req, res) => res.json(await telegramService.updateSettings(req.userId, req.body || {}))))
router.post('/test', handle(async (req, res) => res.json(await telegramService.sendTest(req.userId))))
router.delete(
  '/link',
  handle(async (req, res) => {
    await telegramService.unlink(req.userId)
    res.status(204).send()
  }),
)

module.exports = router
module.exports.safeEqual = safeEqual
