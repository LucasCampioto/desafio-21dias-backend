const { ObjectId } = require('mongodb')
const { getDb } = require('../adapters/mongo')
const objectiveService = require('./objectiveService')
const { isRealISODate, todayISO, addDays, weekdayOf, diffDays } = require('./dateUtils')
const { normalizeReminders, defaultReminders, computeSlots } = require('./reminderSchedule')

const TASKS = 'calendar_tasks'
const COMPLETIONS = 'calendar_completions'

const KINDS = new Set(['do', 'avoid'])
const SOURCE_TYPES = new Set(['habit', 'step', 'manual'])
const RECURRENCE_TYPES = new Set(['once', 'daily', 'weekly'])
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/
const MAX_RANGE_DAYS = 42
const HISTORY_DAYS = 400
const ADHERENCE_WINDOW = 21

const XP_PER_TASK = 10
const XP_PER_STEP = 50
const LEVELS = [
  { level: 1, name: 'Iniciante', minXp: 0 },
  { level: 2, name: 'Em movimento', minXp: 100 },
  { level: 3, name: 'Consistente', minXp: 300 },
  { level: 4, name: 'Disciplinado', minXp: 700 },
  { level: 5, name: 'Nova identidade', minXp: 1500 },
]

function httpError(message, status) {
  const err = new Error(message)
  err.status = status
  return err
}

function toUserId(userId) {
  if (!ObjectId.isValid(userId)) throw httpError('Usuário inválido.', 401)
  return new ObjectId(userId)
}

function toTaskId(taskId) {
  if (!ObjectId.isValid(taskId)) throw httpError('Tarefa não encontrada.', 404)
  return new ObjectId(taskId)
}

function requireDate(value, label = 'Data') {
  if (!isRealISODate(value)) throw httpError(`${label} inválida. Use o formato AAAA-MM-DD.`, 400)
  return value
}

function cleanText(value, label, max, required) {
  if (value == null) value = ''
  if (typeof value !== 'string') throw httpError(`${label} inválido.`, 400)
  const text = value.trim()
  if (required && !text) throw httpError(`${label} é obrigatório.`, 400)
  if (text.length > max) throw httpError(`${label} precisa ter no máximo ${max} caracteres.`, 400)
  return text
}

function normalizeTime(value) {
  if (value == null || value === '') return null
  if (typeof value !== 'string' || !TIME_RE.test(value)) {
    throw httpError('Horário inválido. Use HH:MM.', 400)
  }
  return value
}

function normalizeRecurrence(raw) {
  if (!raw || typeof raw !== 'object') throw httpError('Informe a repetição da tarefa.', 400)
  const type = raw.type
  if (!RECURRENCE_TYPES.has(type)) throw httpError('Tipo de repetição inválido.', 400)

  if (type === 'once') {
    const date = requireDate(raw.date || raw.startDate, 'Data da tarefa')
    return { type, date, days: [], startDate: date, endDate: date }
  }

  const startDate = requireDate(raw.startDate || todayISO(), 'Data de início')
  let endDate = null
  if (raw.endDate) {
    endDate = requireDate(raw.endDate, 'Data de fim')
    if (endDate < startDate) throw httpError('A data de fim precisa ser depois do início.', 400)
  }

  let days = []
  if (type === 'weekly') {
    const list = Array.isArray(raw.days) ? raw.days : []
    days = [...new Set(list.map(Number))].filter((day) => Number.isInteger(day) && day >= 0 && day <= 6)
    if (days.length === 0) throw httpError('Escolha pelo menos um dia da semana.', 400)
    days.sort((a, b) => a - b)
  }

  return { type, date: null, days, startDate, endDate }
}

function occursOn(task, iso) {
  const rec = task.recurrence
  if (!rec) return false
  if (iso < rec.startDate) return false
  if (rec.endDate && iso > rec.endDate) return false
  if (Array.isArray(task.skippedDates) && task.skippedDates.includes(iso)) return false
  if (rec.type === 'once') return iso === rec.date
  if (rec.type === 'daily') return true
  return rec.days.includes(weekdayOf(iso))
}

function formatTask(task) {
  return {
    id: task._id.toString(),
    objectiveId: task.objectiveId ? task.objectiveId.toString() : null,
    source: {
      type: task.source?.type || 'manual',
      refId: task.source?.refId || null,
    },
    title: task.title,
    notes: task.notes || '',
    kind: task.kind === 'avoid' ? 'avoid' : 'do',
    time: task.time || null,
    recurrence: task.recurrence,
    reminders: task.reminders || defaultReminders(),
    skippedDates: Array.isArray(task.skippedDates) ? task.skippedDates : [],
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
  }
}

function completionXp(sourceType) {
  return sourceType === 'step' ? 0 : XP_PER_TASK
}

async function getTaskDoc(userId, taskId) {
  const task = await getDb()
    .collection(TASKS)
    .findOne({ _id: toTaskId(taskId), userId: toUserId(userId), archived: { $ne: true } })
  if (!task) throw httpError('Tarefa não encontrada.', 404)
  return task
}

async function resolveSource(userId, objectiveIdInput, sourceInput) {
  const type = sourceInput?.type || 'manual'
  if (!SOURCE_TYPES.has(type)) throw httpError('Origem da tarefa inválida.', 400)

  if (!objectiveIdInput) {
    if (type !== 'manual') throw httpError('Informe o objetivo da sugestão.', 400)
    return { objectiveId: null, source: { type: 'manual', refId: null } }
  }

  const objective = await objectiveService.getObjectiveDocForUser(userId, objectiveIdInput)
  if (type === 'manual') return { objectiveId: objective._id, source: { type, refId: null } }

  const refId = typeof sourceInput.refId === 'string' ? sourceInput.refId : ''
  const exists =
    type === 'habit'
      ? (objective.character?.habits || []).some((habit) => habit.id === refId)
      : (objective.plan || []).some((step) => step.id === refId)
  if (!exists) throw httpError('Sugestão não encontrada no objetivo.', 404)

  return { objectiveId: objective._id, source: { type, refId } }
}

async function listTasks(userId, { objectiveId } = {}) {
  const filter = { userId: toUserId(userId), archived: { $ne: true } }
  if (objectiveId) {
    if (!ObjectId.isValid(objectiveId)) throw httpError('Objetivo não encontrado.', 404)
    filter.objectiveId = new ObjectId(objectiveId)
  }
  const tasks = await getDb().collection(TASKS).find(filter).sort({ createdAt: 1 }).toArray()
  return { tasks: tasks.map(formatTask) }
}

async function getCalendar(userId, from, to) {
  requireDate(from, 'Data inicial')
  requireDate(to, 'Data final')
  if (to < from) throw httpError('A data final precisa ser depois da inicial.', 400)
  if (diffDays(from, to) > MAX_RANGE_DAYS) {
    throw httpError(`O intervalo pode ter no máximo ${MAX_RANGE_DAYS} dias.`, 400)
  }

  const db = getDb()
  const ownerId = toUserId(userId)
  const tasks = await db
    .collection(TASKS)
    .find({
      userId: ownerId,
      archived: { $ne: true },
      'recurrence.startDate': { $lte: to },
      $or: [{ 'recurrence.endDate': null }, { 'recurrence.endDate': { $gte: from } }],
    })
    .toArray()

  const completions = await db
    .collection(COMPLETIONS)
    .find({ userId: ownerId, date: { $gte: from, $lte: to } })
    .toArray()
  const doneKeys = new Set(completions.map((item) => `${item.taskId}|${item.date}`))

  const occurrences = []
  for (let iso = from; iso <= to; iso = addDays(iso, 1)) {
    for (const task of tasks) {
      if (!occursOn(task, iso)) continue
      const formatted = formatTask(task)
      occurrences.push({
        taskId: formatted.id,
        date: iso,
        title: formatted.title,
        notes: formatted.notes,
        kind: formatted.kind,
        time: formatted.time,
        objectiveId: formatted.objectiveId,
        source: formatted.source,
        recurrence: formatted.recurrence,
        reminders: formatted.reminders,
        done: doneKeys.has(`${formatted.id}|${iso}`),
      })
    }
  }

  occurrences.sort((a, b) => {
    if (a.date !== b.date) return a.date < b.date ? -1 : 1
    const aTime = a.time || ''
    const bTime = b.time || ''
    if (aTime !== bTime) return aTime < bTime ? -1 : 1
    return a.title.localeCompare(b.title, 'pt-BR')
  })

  return { from, to, today: todayISO(), occurrences }
}

async function createTask(userId, body = {}) {
  const ownerId = toUserId(userId)
  const { objectiveId, source } = await resolveSource(userId, body.objectiveId, body.source)

  if (source.refId) {
    const existing = await getDb().collection(TASKS).findOne({
      userId: ownerId,
      objectiveId,
      'source.type': source.type,
      'source.refId': source.refId,
      archived: { $ne: true },
    })
    if (existing) throw httpError('Essa sugestão já está na agenda.', 409)
  }

  const kind = body.kind === undefined ? 'do' : body.kind
  if (!KINDS.has(kind)) throw httpError('Tipo de tarefa inválido.', 400)

  const now = new Date()
  const doc = {
    userId: ownerId,
    objectiveId,
    source,
    title: cleanText(body.title, 'Título', 160, true),
    notes: cleanText(body.notes, 'Notas', 500, false),
    kind,
    time: normalizeTime(body.time),
    recurrence: normalizeRecurrence(body.recurrence),
    reminders: normalizeReminders(body.reminders),
    skippedDates: [],
    archived: false,
    createdAt: now,
    updatedAt: now,
  }

  const result = await getDb().collection(TASKS).insertOne(doc)
  return formatTask({ _id: result.insertedId, ...doc })
}

async function updateTask(userId, taskId, body = {}) {
  const task = await getTaskDoc(userId, taskId)
  const updates = {}

  if (body.title !== undefined) updates.title = cleanText(body.title, 'Título', 160, true)
  if (body.notes !== undefined) updates.notes = cleanText(body.notes, 'Notas', 500, false)
  if (body.time !== undefined) updates.time = normalizeTime(body.time)
  if (body.kind !== undefined) {
    if (!KINDS.has(body.kind)) throw httpError('Tipo de tarefa inválido.', 400)
    updates.kind = body.kind
  }
  if (body.recurrence !== undefined) {
    updates.recurrence = normalizeRecurrence(body.recurrence)
    updates.skippedDates = (task.skippedDates || []).filter(
      (iso) => iso >= updates.recurrence.startDate,
    )
  }
  if (body.reminders !== undefined) updates.reminders = normalizeReminders(body.reminders)
  if (body.objectiveId !== undefined && task.source?.type === 'manual') {
    const resolved = await resolveSource(userId, body.objectiveId || null, { type: 'manual' })
    updates.objectiveId = resolved.objectiveId
  }

  if (Object.keys(updates).length === 0) throw httpError('Nada para atualizar.', 400)
  updates.updatedAt = new Date()

  const db = getDb()
  await db.collection(TASKS).updateOne({ _id: task._id }, { $set: updates })
  if (updates.objectiveId !== undefined) {
    await db
      .collection(COMPLETIONS)
      .updateMany({ taskId: task._id }, { $set: { objectiveId: updates.objectiveId } })
  }
  return formatTask({ ...task, ...updates })
}

async function deleteTask(userId, taskId, { scope, date } = {}) {
  const task = await getTaskDoc(userId, taskId)
  const db = getDb()

  if (scope === 'occurrence') {
    requireDate(date)
    if (!occursOn(task, date)) throw httpError('Essa tarefa não acontece nesse dia.', 400)
    if (task.recurrence.type === 'once') {
      await db.collection(TASKS).updateOne(
        { _id: task._id },
        { $set: { archived: true, updatedAt: new Date() } },
      )
    } else {
      await db.collection(TASKS).updateOne(
        { _id: task._id },
        { $addToSet: { skippedDates: date }, $set: { updatedAt: new Date() } },
      )
    }
    await db.collection(COMPLETIONS).deleteOne({ taskId: task._id, date })
    return
  }

  if (scope === 'following') {
    requireDate(date)
    if (date <= task.recurrence.startDate) {
      await db.collection(TASKS).updateOne(
        { _id: task._id },
        { $set: { archived: true, updatedAt: new Date() } },
      )
    } else {
      const endDate = addDays(date, -1)
      await db.collection(TASKS).updateOne(
        { _id: task._id },
        {
          $set: {
            'recurrence.endDate': endDate,
            skippedDates: (task.skippedDates || []).filter((iso) => iso <= endDate),
            updatedAt: new Date(),
          },
        },
      )
    }
    await db.collection(COMPLETIONS).deleteMany({ taskId: task._id, date: { $gte: date } })
    return
  }

  if (scope !== 'series') throw httpError('Escolha o que excluir: o dia, os próximos ou a série toda.', 400)
  await db.collection(TASKS).updateOne(
    { _id: task._id },
    { $set: { archived: true, updatedAt: new Date() } },
  )
}

async function deleteTasks(userId, taskIds) {
  if (!Array.isArray(taskIds) || taskIds.length === 0) throw httpError('Escolha as tarefas para excluir.', 400)
  if (taskIds.length > 200) throw httpError('Exclua no máximo 200 tarefas por vez.', 400)
  const ids = taskIds.map(toTaskId)
  const result = await getDb()
    .collection(TASKS)
    .updateMany(
      { _id: { $in: ids }, userId: toUserId(userId), archived: { $ne: true } },
      { $set: { archived: true, updatedAt: new Date() } },
    )
  return { deleted: result.modifiedCount }
}

/** Exemplo das mensagens de lembrete para o que está no modal (ainda não salvo). */
async function previewReminder(userId, body = {}) {
  const reminderMessageService = require('./reminderMessageService')
  const ownerId = toUserId(userId)
  let objectiveId = null
  if (body.objectiveId) {
    const objective = await objectiveService.getObjectiveDocForUser(userId, body.objectiveId)
    objectiveId = objective._id
  }
  const reminders = normalizeReminders({ ...(body.reminders || {}), enabled: true })
  const draft = {
    _id: body.taskId && ObjectId.isValid(body.taskId) ? new ObjectId(body.taskId) : null,
    userId: ownerId,
    objectiveId,
    title: cleanText(body.title, 'Título', 160, true),
    notes: cleanText(body.notes, 'Notas', 500, false),
    kind: KINDS.has(body.kind) ? body.kind : 'do',
    time: normalizeTime(body.time),
    reminders,
  }
  let streak = 0
  try {
    streak = (await getProgress(userId))?.streak?.current || 0
  } catch {
    streak = 0
  }
  return reminderMessageService.previewMessages(draft, todayISO(), computeSlots(draft.time, reminders), { streak })
}

async function syncPlanStep(userId, task, done) {
  if (task.source?.type !== 'step' || !task.objectiveId) return
  try {
    await objectiveService.setPlanStepDone(userId, task.objectiveId.toString(), task.source.refId, done)
  } catch (err) {
    console.warn('[calendar] não foi possível sincronizar a etapa:', err.message)
  }
}

async function setOccurrenceDone(userId, taskId, date, done) {
  const task = await getTaskDoc(userId, taskId)
  requireDate(date)
  if (!occursOn(task, date)) throw httpError('Essa tarefa não acontece nesse dia.', 400)
  if (done && date > todayISO()) throw httpError('Não dá para concluir uma tarefa do futuro.', 400)

  const db = getDb()
  const sourceType = task.source?.type || 'manual'

  if (done) {
    await db.collection(COMPLETIONS).updateOne(
      { taskId: task._id, date },
      {
        $setOnInsert: {
          userId: task.userId,
          taskId: task._id,
          objectiveId: task.objectiveId || null,
          sourceType,
          date,
          xp: completionXp(sourceType),
          completedAt: new Date(),
        },
      },
      { upsert: true },
    )
  } else {
    await db.collection(COMPLETIONS).deleteOne({ taskId: task._id, date })
  }

  if (sourceType === 'step') {
    const remaining = done ? 1 : await db.collection(COMPLETIONS).countDocuments({ taskId: task._id })
    await syncPlanStep(userId, task, remaining > 0)
  }

  return { taskId: task._id.toString(), date, done, xp: done ? completionXp(sourceType) : 0 }
}

async function getSuggestions(userId, objectiveId) {
  if (!objectiveId) throw httpError('Informe o objetivo.', 400)
  const objective = await objectiveService.getObjectiveDocForUser(userId, objectiveId)
  const tasks = await getDb()
    .collection(TASKS)
    .find({ userId: toUserId(userId), objectiveId: objective._id, archived: { $ne: true } })
    .project({ source: 1 })
    .toArray()
  const scheduled = new Set(tasks.map((task) => `${task.source?.type}|${task.source?.refId}`))

  const traits = new Map((objective.character?.traits || []).map((trait) => [trait.id, trait.title]))
  const habits = (objective.character?.habits || [])
    .filter((habit) => !scheduled.has(`habit|${habit.id}`))
    .map((habit) => ({
      type: 'habit',
      refId: habit.id,
      title: habit.text,
      kind: habit.kind === 'avoid' ? 'avoid' : 'do',
      detail: traits.get(habit.traitId) || '',
    }))
  const steps = (objective.plan || [])
    .filter((step) => !step.done && !scheduled.has(`step|${step.id}`))
    .map((step) => ({
      type: 'step',
      refId: step.id,
      title: step.title,
      kind: 'do',
      detail: step.detail || '',
    }))

  return {
    objectiveId: objective._id.toString(),
    objectiveTitle: objective.title,
    suggestions: [...habits, ...steps],
  }
}

function levelFor(xp) {
  let current = LEVELS[0]
  for (const level of LEVELS) if (xp >= level.minXp) current = level
  const next = LEVELS.find((level) => level.minXp > xp) || null
  const span = next ? next.minXp - current.minXp : 0
  return {
    level: current.level,
    name: current.name,
    xp,
    currentLevelXp: current.minXp,
    nextLevelXp: next ? next.minXp : null,
    nextLevelName: next ? next.name : null,
    percentToNext: next ? Math.round(((xp - current.minXp) / span) * 100) : 100,
  }
}

function computeStreak(tasks, doneKeys, today) {
  if (tasks.length === 0) return { current: 0, best: 0 }
  const earliest = tasks.reduce(
    (min, task) => (task.recurrence.startDate < min ? task.recurrence.startDate : min),
    today,
  )
  const start = diffDays(earliest, today) > HISTORY_DAYS ? addDays(today, -HISTORY_DAYS) : earliest

  let running = 0
  let best = 0
  for (let iso = start; iso <= today; iso = addDays(iso, 1)) {
    const scheduled = tasks.filter((task) => occursOn(task, iso))
    if (scheduled.length === 0) continue
    const allDone = scheduled.every((task) => doneKeys.has(`${task._id}|${iso}`))
    if (allDone) {
      running += 1
      best = Math.max(best, running)
    } else if (iso !== today) {
      running = 0
    }
  }
  return { current: running, best }
}

function computeAdherence(tasks, doneKeys, today) {
  const habitTasks = tasks.filter((task) => task.source?.type !== 'step')
  let scheduled = 0
  let done = 0
  for (let offset = ADHERENCE_WINDOW - 1; offset >= 0; offset -= 1) {
    const iso = addDays(today, -offset)
    for (const task of habitTasks) {
      if (!occursOn(task, iso)) continue
      const isDone = doneKeys.has(`${task._id}|${iso}`)
      if (iso === today && !isDone) continue
      scheduled += 1
      if (isDone) done += 1
    }
  }
  return { scheduled, done, rate: scheduled > 0 ? done / scheduled : null }
}

async function getProgress(userId, objectiveId) {
  const db = getDb()
  const ownerId = toUserId(userId)
  const today = todayISO()

  let objectives
  if (objectiveId) {
    objectives = [await objectiveService.getObjectiveDocForUser(userId, objectiveId)]
  } else {
    objectives = await db
      .collection('living_objectives')
      .find({ userId: ownerId, status: { $in: ['active', 'completed'] } })
      .project({ plan: 1 })
      .toArray()
  }

  const taskFilter = { userId: ownerId, archived: { $ne: true } }
  const completionFilter = { userId: ownerId }
  if (objectiveId) {
    taskFilter.objectiveId = objectives[0]._id
    completionFilter.objectiveId = objectives[0]._id
  }

  const [tasks, completions] = await Promise.all([
    db.collection(TASKS).find(taskFilter).toArray(),
    db.collection(COMPLETIONS).find(completionFilter).toArray(),
  ])
  const doneKeys = new Set(completions.map((item) => `${item.taskId}|${item.date}`))

  const steps = objectives.flatMap((objective) => (Array.isArray(objective.plan) ? objective.plan : []))
  const stepsDone = steps.filter((step) => step.done).length
  const taskXp = completions.reduce((sum, item) => sum + (Number(item.xp) || 0), 0)
  const xp = taskXp + stepsDone * XP_PER_STEP

  const adherence = computeAdherence(tasks, doneKeys, today)
  const planRate = steps.length > 0 ? stepsDone / steps.length : null
  let advance = 0
  if (planRate !== null && adherence.rate !== null) advance = 0.6 * planRate + 0.4 * adherence.rate
  else if (planRate !== null) advance = planRate
  else if (adherence.rate !== null) advance = adherence.rate

  const todayScheduled = tasks.filter((task) => occursOn(task, today))
  const todayDone = todayScheduled.filter((task) => doneKeys.has(`${task._id}|${today}`)).length

  return {
    objectiveId: objectiveId || null,
    today,
    xp: levelFor(xp),
    streak: computeStreak(tasks, doneKeys, today),
    advance: {
      percent: Math.round(advance * 100),
      plan: { done: stepsDone, total: steps.length },
      adherence: {
        done: adherence.done,
        scheduled: adherence.scheduled,
        percent: adherence.rate === null ? null : Math.round(adherence.rate * 100),
        windowDays: ADHERENCE_WINDOW,
      },
    },
    todayTasks: { done: todayDone, total: todayScheduled.length },
    levels: LEVELS,
  }
}

module.exports = {
  occursOn,
  getTaskDoc,
  listTasks,
  getCalendar,
  createTask,
  updateTask,
  deleteTask,
  deleteTasks,
  previewReminder,
  setOccurrenceDone,
  getSuggestions,
  getProgress,
  XP_PER_TASK,
  XP_PER_STEP,
}
