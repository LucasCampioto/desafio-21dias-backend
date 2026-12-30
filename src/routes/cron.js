const express = require('express')
const config = require('../config')
const reminderService = require('../services/reminderService')
const { safeEqual } = require('./telegram')

const router = express.Router()

function authorized(req) {
  if (!config.cronSecret) return false
  const header = req.get('authorization') || ''
  const token = header.startsWith('Bearer ') ? header.slice(7) : req.get('x-cron-secret')
  return safeEqual(token, config.cronSecret)
}

async function runReminders(req, res, next) {
  if (!authorized(req)) return res.status(401).json({ error: 'Não autorizado' })
  try {
    res.json(await reminderService.runDueReminders())
  } catch (err) {
    next(err)
  }
}

// GET também, porque alguns serviços de cron só fazem GET.
router.post('/reminders', runReminders)
router.get('/reminders', runReminders)

module.exports = router
