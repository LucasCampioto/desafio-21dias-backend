/**
 * Texto motivacional de cada lembrete: escrito pela pessoa (modo custom) ou gerado
 * pela Aurora (modo ai), uma vez por tarefa por dia, com cache no Mongo.
 */
const crypto = require('crypto')
const { getDb } = require('../adapters/mongo')
const agentsClient = require('./agentsClient')
const { addDays, parseISODateUTC } = require('./dateUtils')

const CACHE = 'reminder_messages'
/** Mude quando as instruções da IA mudarem, para regenerar as mensagens já em cache. */
const PROMPT_VERSION = 2
const WEEKDAYS = ['domingo', 'segunda-feira', 'terça-feira', 'quarta-feira', 'quinta-feira', 'sexta-feira', 'sábado']

const FALLBACK_DO = [
  'Cada vez que você cumpre isso, fica mais parecido com quem decidiu ser. Bora? 💪',
  'Não precisa ser perfeito, precisa ser feito. Comece pelo menor passo agora.',
  'Seu objetivo é construído nesses pequenos momentos. Este é um deles.',
  'Lembra por que você começou? Esse é o motivo para fazer agora.',
  'Dois minutos de começo já mudam o dia. Dá o primeiro passo.',
]
const FALLBACK_AVOID = [
  'Quando bater a vontade, respira e lembra do que você quer de verdade. Você escolhe. 🧭',
  'Dizer não a isso hoje é dizer sim para o seu objetivo.',
  'Troca o impulso por algo pequeno e bom: um copo d’água, uma caminhada curta, uma pausa.',
  'Quem você está se tornando não precisa disso. Segura firme.',
]

function messageConfig(task) {
  return task.reminders?.message || { mode: 'ai', text: '', guidance: '' }
}

function fallbackMessages(task, count, seed = '') {
  const bank = task.kind === 'avoid' ? FALLBACK_AVOID : FALLBACK_DO
  const start = parseInt(crypto.createHash('md5').update(`${task.title}${seed}`).digest('hex').slice(0, 6), 16)
  return Array.from({ length: count }, (_, index) => bank[(start + index) % bank.length])
}

function versionOf(task, slots) {
  const config = messageConfig(task)
  return crypto
    .createHash('sha1')
    .update(JSON.stringify([PROMPT_VERSION, task.title, task.notes, task.kind, task.time, slots, config.guidance]))
    .digest('hex')
}

async function buildContext(task, date, { streak = 0 } = {}) {
  const db = getDb()
  const objective = task.objectiveId
    ? await db
        .collection('living_objectives')
        .findOne({ _id: task.objectiveId }, { projection: { title: 1, goal: 1, character: 1 } })
    : null
  const taskDoneDaysLast7 = task._id
    ? await db.collection('calendar_completions').countDocuments({
        taskId: task._id,
        date: { $gte: addDays(date, -7), $lt: date },
      })
    : 0

  return {
    taskTitle: task.title,
    kind: task.kind === 'avoid' ? 'avoid' : 'do',
    notes: task.notes || '',
    taskTime: task.time || null,
    date,
    weekday: WEEKDAYS[parseISODateUTC(date).getUTCDay()],
    objectiveTitle: (objective?.title || '').slice(0, 120),
    objectiveGoal: (objective?.goal || '').slice(0, 1000),
    characterSummary: (objective?.character?.summary || '').slice(0, 320),
    traits: (objective?.character?.traits || []).map((trait) => trait.title).slice(0, 6),
    guidance: messageConfig(task).guidance || '',
    streak,
    taskDoneDaysLast7,
  }
}

async function generateWithAi(task, date, slots, extra) {
  const context = await buildContext(task, date, extra)
  const result = await agentsClient.generateReminderMessages(task.userId.toString(), { ...context, slots })
  if (!Array.isArray(result?.messages) || result.messages.length === 0) throw new Error('IA sem mensagens')
  return slots.map((_, index) => result.messages[index % result.messages.length])
}

/** Mensagens do dia, uma por horário (mesma ordem de `slots`). Nunca lança erro. */
async function getDayMessages(task, date, slots, extra = {}) {
  if (slots.length === 0) return []
  const config = messageConfig(task)
  if (config.mode === 'custom' && config.text) return slots.map(() => config.text)

  const db = getDb()
  const key = `${task._id}:${date}`
  const version = versionOf(task, slots)
  const cached = await db.collection(CACHE).findOne({ key })
  if (cached && cached.version === version) return cached.messages

  try {
    const messages = await generateWithAi(task, date, slots, extra)
    await db.collection(CACHE).updateOne(
      { key },
      { $set: { key, version, messages, slots, createdAt: new Date() } },
      { upsert: true },
    )
    return messages
  } catch (err) {
    console.warn('[reminders] IA indisponível, usando mensagem padrão:', err.message)
    return fallbackMessages(task, slots.length, date)
  }
}

/** Mensagem para um horário específico (inclusive adiamentos, que usam o horário anterior mais próximo). */
function pickMessage(messages, slots, slot) {
  if (messages.length === 0) return ''
  const exact = slots.indexOf(slot)
  if (exact >= 0) return messages[exact]
  let index = 0
  slots.forEach((candidate, position) => {
    if (candidate <= slot) index = position
  })
  return messages[index]
}

/** Exemplo para o modal: até 3 mensagens, sem cache. */
async function previewMessages(task, date, slots, extra = {}) {
  const sample = (slots.length ? slots : ['08:00']).slice(0, 3)
  const config = messageConfig(task)
  if (config.mode === 'custom' && config.text) return { slots: sample, messages: sample.map(() => config.text), source: 'custom' }
  try {
    return { slots: sample, messages: await generateWithAi(task, date, sample, extra), source: 'ai' }
  } catch (err) {
    console.warn('[reminders] prévia sem IA:', err.message)
    return { slots: sample, messages: fallbackMessages(task, sample.length, date), source: 'fallback' }
  }
}

module.exports = { getDayMessages, pickMessage, previewMessages, fallbackMessages }
