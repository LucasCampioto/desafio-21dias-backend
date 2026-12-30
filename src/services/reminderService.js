const { getDb } = require('../adapters/mongo')
const telegram = require('../adapters/telegram')
const calendarService = require('./calendarService')
const telegramService = require('./telegramService')
const { nowInTimeZone } = require('./dateUtils')
const { computeSlots, dueSlots } = require('./reminderSchedule')
const reminderMessageService = require('./reminderMessageService')

const LOG = 'reminder_log'

/** Reserva o envio; devolve false se outro disparo já enviou esse lembrete. */
async function claim(key, extra) {
  try {
    await getDb().collection(LOG).insertOne({ key, ...extra, createdAt: new Date() })
    return true
  } catch (err) {
    if (err.code === 11000) return false
    throw err
  }
}

async function release(key) {
  await getDb().collection(LOG).deleteOne({ key })
}

async function deliver(key, link, send, stats) {
  try {
    await send()
    stats.sent += 1
  } catch (err) {
    stats.errors += 1
    if (err.status === 403) {
      await telegramService.markInactive(link.chatId)
    } else {
      await release(key)
    }
    console.warn('[reminders] falha ao enviar:', err.message)
  }
}

async function remindersForUser(link, now, stats) {
  const db = getDb()
  const tasks = await db
    .collection('calendar_tasks')
    .find({ userId: link.userId, archived: { $ne: true }, 'reminders.enabled': true })
    .toArray()
  const today = tasks.filter((task) => calendarService.occursOn(task, now.date))

  const [snoozes, completions] = await Promise.all([
    db.collection(telegramService.SNOOZES).find({ userId: link.userId, date: now.date }).toArray(),
    today.length
      ? db.collection('calendar_completions').find({ taskId: { $in: today.map((task) => task._id) }, date: now.date }).toArray()
      : [],
  ])
  const doneIds = new Set(completions.map((item) => item.taskId.toString()))

  const objectiveIds = [...new Set(today.map((task) => task.objectiveId).filter(Boolean).map(String))]
  const objectives = objectiveIds.length
    ? await db
        .collection('living_objectives')
        .find({ _id: { $in: today.map((task) => task.objectiveId).filter(Boolean) } })
        .project({ title: 1 })
        .toArray()
    : []
  const objectiveTitle = new Map(objectives.map((item) => [item._id.toString(), item.title]))

  let streak = null
  const getStreak = async () => {
    if (streak === null) {
      try {
        streak = (await calendarService.getProgress(link.userId.toString()))?.streak?.current || 0
      } catch {
        streak = 0
      }
    }
    return streak
  }

  for (const task of today) {
    const id = task._id.toString()
    if (task.reminders.stopWhenDone !== false && doneIds.has(id)) continue

    const daySlots = computeSlots(task.time, task.reminders)
    const slots = daySlots.map((slot) => ({ slot, label: slot }))
    for (const snooze of snoozes.filter((item) => item.taskId.toString() === id)) {
      slots.push({ slot: snooze.dueAt, label: `snooze-${snooze.dueAt}` })
    }
    const due = new Set(dueSlots(slots.map((item) => item.slot), now.time))
    if (due.size === 0) continue
    let messages = null

    for (const item of slots) {
      if (!due.has(item.slot)) continue
      const key = `task:${id}:${now.date}:${item.label}`
      if (!(await claim(key, { userId: link.userId, taskId: task._id, date: now.date, slot: item.label }))) {
        stats.skipped += 1
        continue
      }
      if (messages === null) {
        messages = await reminderMessageService.getDayMessages(task, now.date, daySlots, { streak: await getStreak() })
      }
      const message =
        reminderMessageService.pickMessage(messages, daySlots, item.slot) ||
        reminderMessageService.fallbackMessages(task, 1, now.date)[0]
      await deliver(
        key,
        link,
        () => telegramService.sendTaskReminder(link.chatId, task, now.date, objectiveTitle.get(String(task.objectiveId)), message),
        stats,
      )
    }
  }
}

async function summaryForUser(link, now, stats) {
  const summary = link.summary || { enabled: true, time: '07:30' }
  if (!summary.enabled || dueSlots([summary.time], now.time).length === 0) return
  const key = `summary:${link.userId}:${now.date}`
  if (!(await claim(key, { userId: link.userId, date: now.date, slot: 'summary' }))) {
    stats.skipped += 1
    return
  }
  await deliver(
    key,
    link,
    async () => {
      const day = await telegramService.buildDayMessage(link.userId, now.date, { greeting: '☀️ Bom dia! Seu plano de hoje:\n' })
      await telegram.sendMessage(link.chatId, day.text, { buttons: day.buttons })
    },
    stats,
  )
}

async function runDueReminders(date = new Date()) {
  if (!telegram.isConfigured()) return { skipped: true, reason: 'telegram-not-configured' }
  const now = nowInTimeZone(date)
  const stats = { date: now.date, time: now.time, users: 0, sent: 0, skipped: 0, errors: 0 }
  const links = await getDb().collection(telegramService.LINKS).find({ active: { $ne: false } }).toArray()

  for (const link of links) {
    stats.users += 1
    try {
      await summaryForUser(link, now, stats)
      await remindersForUser(link, now, stats)
    } catch (err) {
      stats.errors += 1
      console.warn('[reminders] erro no usuário', String(link.userId), err.message)
    }
  }
  return stats
}

module.exports = { runDueReminders }
