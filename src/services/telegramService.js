const crypto = require('crypto')
const { ObjectId } = require('mongodb')
const { getDb } = require('../adapters/mongo')
const telegram = require('../adapters/telegram')
const config = require('../config')
const calendarService = require('./calendarService')
const { nowInTimeZone, isRealISODate } = require('./dateUtils')
const { TIME_RE, toMinutes, toHHMM } = require('./reminderSchedule')

const LINKS = 'telegram_links'
const CODES = 'telegram_link_codes'
const SNOOZES = 'reminder_snoozes'
const CODE_TTL_MINUTES = 15
const SNOOZE_MINUTES = 15
const MAX_SUMMARY_BUTTONS = 8

const esc = telegram.escapeHtml

function httpError(message, status) {
  const err = new Error(message)
  err.status = status
  return err
}

function toUserId(userId) {
  if (!ObjectId.isValid(userId)) throw httpError('Usuário inválido.', 401)
  return new ObjectId(userId)
}

function requireConfigured() {
  if (!telegram.isConfigured()) throw httpError('O Telegram ainda não foi configurado no servidor.', 503)
}

function defaultSummary() {
  return { enabled: true, time: '07:30' }
}

function agendaButton() {
  return /^https:\/\//.test(config.appUrl) ? [[{ text: 'Abrir agenda', url: `${config.appUrl}/agenda` }]] : []
}

// ---------- mensagens ----------

function taskButtons(taskId, date) {
  return [
    [
      { text: '✅ Feito', data: `done:${taskId}:${date}` },
      { text: `⏰ Adiar ${SNOOZE_MINUTES} min`, data: `snooze:${taskId}:${date}` },
    ],
    ...agendaButton(),
  ]
}

function reminderText(task, objectiveTitle, message) {
  const avoid = task.kind === 'avoid'
  const lines = [`⏰ ${avoid ? 'Evitar: ' : ''}<b>${esc(task.title)}</b>${task.time ? ` · ${task.time}` : ''}`]
  if (message) lines.push('', esc(message))
  if (objectiveTitle) lines.push('', `🎯 ${esc(objectiveTitle)}`)
  if (avoid) lines.push('<i>Toque em Feito se você conseguiu evitar hoje.</i>')
  return lines.join('\n')
}

async function sendTaskReminder(chatId, task, date, objectiveTitle, message) {
  return telegram.sendMessage(chatId, reminderText(task, objectiveTitle, message), {
    buttons: taskButtons(task._id.toString(), date),
  })
}

async function buildDayMessage(userId, date, { greeting } = {}) {
  const [{ occurrences }, progress] = await Promise.all([
    calendarService.getCalendar(userId.toString(), date, date),
    calendarService.getProgress(userId.toString()),
  ])
  const pending = occurrences.filter((item) => !item.done)
  const done = occurrences.length - pending.length
  const lines = []
  if (greeting) lines.push(greeting)

  if (occurrences.length === 0) {
    lines.push('Nada agendado para hoje. Que tal aproveitar para planejar a semana? 🌱')
  } else {
    lines.push(`📅 <b>Hoje</b> · ${done}/${occurrences.length} concluídas`)
    for (const item of occurrences) {
      const mark = item.done ? '✅' : '▫️'
      const prefix = item.kind === 'avoid' ? 'Evitar: ' : ''
      lines.push(`${mark} ${item.time ? `${item.time} ` : ''}${prefix}${esc(item.title)}`)
    }
  }
  const streak = progress?.streak?.current || 0
  lines.push('', `🔥 Sequência: ${streak} ${streak === 1 ? 'dia' : 'dias'} · ${progress?.xp?.xp || 0} XP`)

  const buttons = pending.slice(0, MAX_SUMMARY_BUTTONS).map((item) => [
    { text: `✅ ${item.title.slice(0, 40)}`, data: `done:${item.taskId}:${item.date}` },
  ])
  return { text: lines.join('\n'), buttons: [...buttons, ...agendaButton()] }
}

// ---------- vínculo (rotas autenticadas) ----------

function formatStatus(link) {
  return {
    configured: telegram.isConfigured(),
    botUsername: config.telegramBotUsername || null,
    linked: Boolean(link),
    active: link ? link.active !== false : false,
    username: link?.username || null,
    firstName: link?.firstName || null,
    linkedAt: link?.linkedAt || null,
    summary: link?.summary || defaultSummary(),
  }
}

async function getLink(userId) {
  return getDb().collection(LINKS).findOne({ userId: toUserId(userId) })
}

async function getStatus(userId) {
  return formatStatus(await getLink(userId))
}

async function createLinkCode(userId) {
  requireConfigured()
  if (!config.telegramBotUsername) throw httpError('Defina TELEGRAM_BOT_USERNAME no servidor.', 503)
  const code = crypto.randomBytes(9).toString('base64url')
  const expiresAt = new Date(Date.now() + CODE_TTL_MINUTES * 60 * 1000)
  await getDb().collection(CODES).insertOne({ code, userId: toUserId(userId), expiresAt, createdAt: new Date() })
  return {
    url: `https://t.me/${config.telegramBotUsername}?start=${code}`,
    expiresAt,
  }
}

async function unlink(userId) {
  await getDb().collection(LINKS).deleteOne({ userId: toUserId(userId) })
}

async function updateSettings(userId, body = {}) {
  const link = await getLink(userId)
  if (!link) throw httpError('Conecte o Telegram primeiro.', 404)
  const summary = { ...defaultSummary(), ...(link.summary || {}) }
  if (body.summary !== undefined) {
    if (typeof body.summary !== 'object' || body.summary === null) throw httpError('Resumo inválido.', 400)
    if (body.summary.enabled !== undefined) summary.enabled = Boolean(body.summary.enabled)
    if (body.summary.time !== undefined) {
      if (!TIME_RE.test(body.summary.time)) throw httpError('Horário do resumo inválido. Use HH:MM.', 400)
      summary.time = body.summary.time
    }
  }
  await getDb().collection(LINKS).updateOne({ _id: link._id }, { $set: { summary, updatedAt: new Date() } })
  return formatStatus({ ...link, summary })
}

async function sendTest(userId) {
  requireConfigured()
  const link = await getLink(userId)
  if (!link) throw httpError('Conecte o Telegram primeiro.', 404)
  const { date } = nowInTimeZone()
  const message = await buildDayMessage(link.userId, date, {
    greeting: '👋 Teste do Quantum Journal: está tudo funcionando!\n',
  })
  try {
    await telegram.sendMessage(link.chatId, message.text, { buttons: message.buttons })
  } catch (err) {
    if (err.status === 403) await markInactive(link.chatId)
    throw httpError(`O Telegram recusou a mensagem: ${err.message}`, 502)
  }
  if (link.active === false) {
    await getDb().collection(LINKS).updateOne({ _id: link._id }, { $set: { active: true } })
  }
  return { ok: true }
}

async function markInactive(chatId) {
  await getDb().collection(LINKS).updateOne({ chatId: String(chatId) }, { $set: { active: false, updatedAt: new Date() } })
}

// ---------- webhook ----------

async function reply(chatId, text, buttons) {
  try {
    await telegram.sendMessage(chatId, text, { buttons })
  } catch (err) {
    if (err.status === 403) await markInactive(chatId)
    console.warn('[telegram] falha ao responder:', err.message)
  }
}

const HELP_TEXT = [
  'Eu sou o assistente de lembretes do <b>Quantum Journal</b>.',
  '',
  '/hoje: suas tarefas de hoje',
  '/parar: desconectar este chat',
  '',
  'Para conectar, abra o app em <b>Configurações → Telegram</b>.',
].join('\n')

async function handleStart(chatId, from, code) {
  const db = getDb()
  if (!code) return reply(chatId, HELP_TEXT)

  const record = await db.collection(CODES).findOne({ code })
  if (!record || record.expiresAt < new Date()) {
    return reply(chatId, 'Esse link de conexão expirou. Gere um novo em <b>Configurações → Telegram</b>.')
  }

  const now = new Date()
  await db.collection(LINKS).deleteMany({ chatId, userId: { $ne: record.userId } })
  const existing = await db.collection(LINKS).findOne({ userId: record.userId })
  await db.collection(LINKS).updateOne(
    { userId: record.userId },
    {
      $set: {
        chatId,
        username: from?.username || null,
        firstName: from?.first_name || null,
        active: true,
        updatedAt: now,
      },
      $setOnInsert: { linkedAt: now, summary: existing?.summary || defaultSummary() },
    },
    { upsert: true },
  )
  await db.collection(CODES).deleteMany({ userId: record.userId })

  return reply(
    chatId,
    'Conectado! 🎉\n\nAgora você recebe aqui os lembretes das tarefas que tiverem <b>“Lembrar pelo Telegram”</b> ligado na Agenda.\n\nUse /hoje para ver o dia.',
  )
}

async function handleMessage(message) {
  const chatId = String(message.chat.id)
  const text = (message.text || '').trim()
  const [command, ...args] = text.split(/\s+/)
  const name = command.split('@')[0].toLowerCase()

  if (name === '/start') return handleStart(chatId, message.from, args[0])

  const link = await getDb().collection(LINKS).findOne({ chatId })
  if (!link) return reply(chatId, HELP_TEXT)

  if (name === '/hoje') {
    const { date } = nowInTimeZone()
    const day = await buildDayMessage(link.userId, date)
    return reply(chatId, day.text, day.buttons)
  }
  if (name === '/parar') {
    await getDb().collection(LINKS).deleteOne({ _id: link._id })
    return reply(chatId, 'Pronto, desconectei este chat. Você pode conectar de novo pelo app quando quiser.')
  }
  return reply(chatId, HELP_TEXT)
}

async function handleCallback(callback) {
  const chatId = String(callback.message?.chat?.id || '')
  const messageId = callback.message?.message_id
  const [action, taskId, date] = String(callback.data || '').split(':')
  const answer = (text) => telegram.answerCallbackQuery(callback.id, text).catch(() => {})

  const link = chatId ? await getDb().collection(LINKS).findOne({ chatId }) : null
  if (!link) return answer('Este chat não está conectado a nenhuma conta.')
  if (!['done', 'snooze'].includes(action) || !ObjectId.isValid(taskId) || !isRealISODate(date)) {
    return answer('Ação inválida.')
  }

  const userId = link.userId.toString()
  let task
  try {
    task = await calendarService.getTaskDoc(userId, taskId)
  } catch {
    return answer('Essa tarefa não existe mais.')
  }

  if (action === 'done') {
    try {
      const result = await calendarService.setOccurrenceDone(userId, taskId, date, true)
      const xpText = task.source?.type === 'step' ? '+50 XP · etapa concluída' : `+${result.xp} XP`
      await answer(`✅ Feito! ${xpText}`)
      if (messageId) {
        await telegram
          .editMessageText(chatId, messageId, `✅ <s>${esc(task.title)}</s>\nConcluída · ${xpText}`, { buttons: agendaButton() })
          .catch(() => {})
      }
    } catch (err) {
      await answer(err.message || 'Não consegui concluir.')
    }
    return
  }

  const now = nowInTimeZone()
  if (now.date !== date) return answer('Só dá para adiar lembretes de hoje.')
  const dueMinutes = toMinutes(now.time) + SNOOZE_MINUTES
  if (dueMinutes >= 24 * 60) return answer('Não dá para adiar para depois da meia-noite.')
  const dueAt = toHHMM(dueMinutes)
  await getDb().collection(SNOOZES).insertOne({ userId: link.userId, taskId: task._id, date, dueAt, createdAt: new Date() })
  await answer(`Te lembro de novo às ${dueAt}.`)
  if (messageId) {
    await telegram
      .editMessageText(chatId, messageId, `${reminderText(task)}\n\n⏰ Adiado para ${dueAt}`, { buttons: agendaButton() })
      .catch(() => {})
  }
}

async function handleUpdate(update) {
  if (update?.callback_query) return handleCallback(update.callback_query)
  if (update?.message?.text) return handleMessage(update.message)
  return null
}

module.exports = {
  getStatus,
  createLinkCode,
  unlink,
  updateSettings,
  sendTest,
  handleUpdate,
  sendTaskReminder,
  buildDayMessage,
  markInactive,
  LINKS,
  SNOOZES,
}
