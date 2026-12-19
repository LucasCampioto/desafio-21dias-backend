const { ObjectId } = require('mongodb')
const { getDb } = require('../adapters/mongo')
const goalsService = require('./goalsService')

const OBJECTIVE_STATUSES = new Set(['draft', 'active', 'completed', 'archived'])
const EVENT_TYPES = new Set([
  'intake_answer',
  'checkin',
  'deviation',
  'action_done',
  'evidence',
  'ai_realign',
  'milestone',
])
const CHECKIN_STATUSES = new Set(['firme', 'agindo', 'travei', 'desviei', 'escassez'])
const GOAL_MAX = 1000
const ANSWER_MAX = 1500
const HABIT_KINDS = new Set(['do', 'avoid'])
const CHARACTER_LIMITS = { traits: 6, habits: 10 }

function httpError(message, status) {
  const err = new Error(message)
  err.status = status
  return err
}

function toUserId(userId) {
  if (!ObjectId.isValid(userId)) throw httpError('Usuário inválido.', 401)
  return new ObjectId(userId)
}

function toObjectiveId(value) {
  if (!ObjectId.isValid(value)) throw httpError('Objetivo não encontrado.', 404)
  return new ObjectId(value)
}

function normalizeText(value, field, max = 500) {
  const text = typeof value === 'string' ? value.trim() : ''
  if (!text) throw httpError(`${field} é obrigatório.`, 400)
  if (text.length > max) throw httpError(`${field} precisa ter no máximo ${max} caracteres.`, 400)
  return text
}

function optionalText(value, max = 1000) {
  if (value == null || value === '') return ''
  if (typeof value !== 'string') throw httpError('Texto inválido.', 400)
  const text = value.trim()
  if (text.length > max) throw httpError(`Texto precisa ter no máximo ${max} caracteres.`, 400)
  return text
}

function normalizeAnswers(answers) {
  if (!Array.isArray(answers) || answers.length === 0) {
    throw httpError('Responda às perguntas de contexto antes de criar o objetivo.', 400)
  }

  return answers.map((item, index) => {
    const question = normalizeText(item?.question, `Pergunta ${index + 1}`, 360)
    const answer = normalizeText(item?.answer, `Resposta ${index + 1}`, ANSWER_MAX)
    const id = optionalText(item?.id, 80) || `answer-${index + 1}`
    return { id, question, answer }
  })
}

function normalizePlanSteps(steps) {
  if (!Array.isArray(steps) || steps.length === 0) {
    throw httpError('A IA não retornou um plano válido para este objetivo.', 502)
  }

  return steps.map((step, index) => ({
    id: optionalText(step?.id, 80) || `step-${index + 1}`,
    title: normalizeText(step?.title, `Etapa ${index + 1}`, 120),
    detail: optionalText(step?.detail, 260),
    guide: optionalText(step?.guide, 1600),
    done: Boolean(step?.done),
  }))
}

function normalizeCharacter(raw) {
  if (!raw || typeof raw !== 'object') throw httpError('Personagem inválido.', 400)

  const summary = optionalText(raw.summary, 320)
  const rawTraits = Array.isArray(raw.traits) ? raw.traits : []
  const rawHabits = Array.isArray(raw.habits) ? raw.habits : []
  if (rawTraits.length === 0) throw httpError('Descreva pelo menos um traço do personagem.', 400)
  if (rawTraits.length > CHARACTER_LIMITS.traits) {
    throw httpError(`O personagem pode ter no máximo ${CHARACTER_LIMITS.traits} traços.`, 400)
  }
  if (rawHabits.length > CHARACTER_LIMITS.habits) {
    throw httpError(`A rotina pode ter no máximo ${CHARACTER_LIMITS.habits} hábitos.`, 400)
  }

  const usedIds = new Set()
  const uniqueId = (candidate, prefix, index) => {
    let id = optionalText(typeof candidate === 'string' ? candidate : '', 80) || `${prefix}-${index + 1}`
    while (usedIds.has(id)) id = `${id}-${index + 1}`
    usedIds.add(id)
    return id
  }

  const traits = rawTraits.map((trait, index) => ({
    id: uniqueId(trait?.id, 'trait', index),
    title: normalizeText(trait?.title, `Traço ${index + 1}`, 60),
    detail: optionalText(trait?.detail, 200),
  }))
  const traitIds = new Set(traits.map((trait) => trait.id))

  const habits = rawHabits.map((habit, index) => {
    const kind = HABIT_KINDS.has(habit?.kind) ? habit.kind : 'do'
    const traitId = typeof habit?.traitId === 'string' && traitIds.has(habit.traitId) ? habit.traitId : ''
    const addedWeekStart =
      typeof habit?.addedWeekStart === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(habit.addedWeekStart)
        ? habit.addedWeekStart
        : null
    return {
      id: uniqueId(habit?.id, 'habit', index),
      text: normalizeText(habit?.text, `Hábito ${index + 1}`, 160),
      kind,
      traitId,
      addedWeekStart,
    }
  })

  return { summary, traits, habits }
}

function formatCharacter(character) {
  if (!character || !Array.isArray(character.traits)) return null
  return {
    summary: character.summary || '',
    traits: character.traits,
    habits: Array.isArray(character.habits) ? character.habits : [],
    updatedAt: character.updatedAt || null,
  }
}

function formatObjective(objective) {
  if (!objective) return null
  return {
    id: objective._id.toString(),
    title: objective.title,
    goal: objective.goal,
    targetDescription: objective.targetDescription || '',
    currentContext: objective.currentContext || '',
    baselineValue: objective.baselineValue || '',
    targetValue: objective.targetValue || '',
    deadline: objective.deadline || '',
    strategySummary: objective.strategySummary || '',
    summary: objective.summary || '',
    alignmentMessage: objective.alignmentMessage || '',
    nextAction: objective.nextAction || '',
    status: OBJECTIVE_STATUSES.has(objective.status) ? objective.status : 'active',
    clarityAnswers: Array.isArray(objective.clarityAnswers) ? objective.clarityAnswers : [],
    plan: Array.isArray(objective.plan) ? objective.plan : [],
    character: formatCharacter(objective.character),
    lastCheckInAt: objective.lastCheckInAt || null,
    lastStatus: objective.lastStatus || null,
    createdAt: objective.createdAt,
    updatedAt: objective.updatedAt,
  }
}

function formatEvent(event) {
  return {
    id: event._id.toString(),
    objectiveId: event.objectiveId.toString(),
    type: event.type,
    status: event.status || null,
    title: event.title || '',
    note: event.note || '',
    payload: event.payload || {},
    createdAt: event.createdAt,
  }
}

async function getLatestActiveDoc(ownerId) {
  const db = getDb()
  return db
    .collection('living_objectives')
    .find({ userId: ownerId, status: 'active' })
    .sort({ updatedAt: -1, createdAt: -1 })
    .limit(1)
    .next()
}

function formatObjectiveListItem(objective) {
  const plan = Array.isArray(objective.plan) ? objective.plan : []
  const doneCount = plan.filter((step) => step.done).length
  return {
    id: objective._id.toString(),
    title: objective.title,
    goal: objective.goal,
    summary: objective.summary || '',
    nextAction: objective.nextAction || '',
    status: OBJECTIVE_STATUSES.has(objective.status) ? objective.status : 'active',
    lastStatus: objective.lastStatus || null,
    planTotal: plan.length,
    planDone: doneCount,
    createdAt: objective.createdAt,
    updatedAt: objective.updatedAt,
  }
}

async function getObjectiveAggregate(userId, objectiveId) {
  const db = getDb()
  const ownerId = toUserId(userId)
  const objective = await getObjectiveDocForUser(userId, objectiveId)

  const events = await db
    .collection('objective_events')
    .find({ objectiveId: objective._id, userId: ownerId })
    .sort({ createdAt: -1 })
    .limit(60)
    .toArray()

  return {
    objective: formatObjective(objective),
    events: events.map(formatEvent),
  }
}

async function listObjectives(userId) {
  const db = getDb()
  const ownerId = toUserId(userId)
  const objectives = await db
    .collection('living_objectives')
    .find({ userId: ownerId, status: { $in: ['active', 'completed', 'archived'] } })
    .sort({ status: 1, updatedAt: -1, createdAt: -1 })
    .limit(50)
    .toArray()

  return {
    objectives: objectives.map(formatObjectiveListItem),
  }
}

async function getActiveObjective(userId) {
  const db = getDb()
  const ownerId = toUserId(userId)
  const objective = await getLatestActiveDoc(ownerId)

  if (!objective) {
    return { objective: null, events: [] }
  }

  return getObjectiveAggregate(userId, objective._id.toString())
}

async function createObjective(userId, payload) {
  const db = getDb()
  const ownerId = toUserId(userId)
  const now = new Date()
  const answers = normalizeAnswers(payload.answers)
  const plan = normalizePlanSteps(payload.plan)
  let character = null
  if (payload.character) {
    try {
      character = { ...normalizeCharacter(payload.character), updatedAt: now }
    } catch (err) {
      console.warn('[objectives] personagem da IA descartado:', err.message)
    }
  }

  const title = normalizeText(payload.title || payload.goal, 'Título', 120)
  const goal = normalizeText(payload.goal, 'Objetivo', GOAL_MAX)
  const doc = {
    userId: ownerId,
    title,
    goal,
    targetDescription: optionalText(payload.targetDescription || goal, 300),
    currentContext: optionalText(payload.currentContext, 400),
    baselineValue: optionalText(payload.baselineValue, 120),
    targetValue: optionalText(payload.targetValue, 120),
    deadline: optionalText(payload.deadline, 40),
    strategySummary: normalizeText(payload.strategySummary, 'Estratégia', 320),
    summary: normalizeText(payload.summary, 'Resumo', 320),
    alignmentMessage: optionalText(payload.alignmentMessage, 320),
    nextAction: normalizeText(payload.nextAction, 'Próxima ação', 220),
    status: 'active',
    clarityAnswers: answers,
    plan,
    character,
    lastCheckInAt: null,
    lastStatus: null,
    createdAt: now,
    updatedAt: now,
  }

  const result = await db.collection('living_objectives').insertOne(doc)
  const objectiveId = result.insertedId

  await db.collection('objective_events').insertMany([
    {
      userId: ownerId,
      objectiveId,
      type: 'milestone',
      title: 'Objetivo criado',
      note: doc.summary,
      payload: { title: doc.title, nextAction: doc.nextAction },
      createdAt: now,
    },
    {
      userId: ownerId,
      objectiveId,
      type: 'intake_answer',
      title: 'Diagnóstico inicial salvo',
      note: 'A IA transformou o objetivo em um plano inicial.',
      payload: { answers },
      createdAt: now,
    },
  ])

  return getObjectiveAggregate(userId, objectiveId.toString())
}

async function getObjectiveDocForUser(userId, objectiveId) {
  const db = getDb()
  const objective = await db.collection('living_objectives').findOne({
    _id: toObjectiveId(objectiveId),
    userId: toUserId(userId),
  })
  if (!objective) throw httpError('Objetivo não encontrado.', 404)
  return objective
}

async function getRecentEvents(userId, objectiveId, limit = 10) {
  const db = getDb()
  const ownerId = toUserId(userId)
  const objectiveObjectId = toObjectiveId(objectiveId)
  const events = await db
    .collection('objective_events')
    .find({ objectiveId: objectiveObjectId, userId: ownerId })
    .sort({ createdAt: -1 })
    .limit(limit)
    .toArray()
  return events.map(formatEvent)
}

async function addEvent(userId, objectiveId, body) {
  const db = getDb()
  const ownerId = toUserId(userId)
  const objective = await getObjectiveDocForUser(userId, objectiveId)
  const type = optionalText(body?.type, 80)
  if (!EVENT_TYPES.has(type)) throw httpError('Tipo de evento inválido.', 400)

  const note = optionalText(body?.note, 600)
  const title = optionalText(body?.title, 120)
  const payload = body?.payload && typeof body.payload === 'object' ? body.payload : {}

  const doc = {
    userId: ownerId,
    objectiveId: objective._id,
    type,
    title,
    note,
    payload,
    createdAt: new Date(),
  }

  await db.collection('objective_events').insertOne(doc)
  await db.collection('living_objectives').updateOne(
    { _id: objective._id },
    { $set: { updatedAt: new Date() } },
  )
  return getObjectiveAggregate(userId, objectiveId)
}

function findPlanStepIndex(plan, stepId) {
  return Array.isArray(plan) ? plan.findIndex((step) => step.id === stepId) : -1
}

async function setPlanStepDone(userId, objectiveId, stepId, done) {
  if (typeof done !== 'boolean') throw httpError('Informe se a etapa foi concluída.', 400)
  const db = getDb()
  const objective = await getObjectiveDocForUser(userId, objectiveId)
  const nextPlan = Array.isArray(objective.plan)
    ? objective.plan.map((step) => (step.id === stepId ? { ...step, done } : step))
    : []

  if (!nextPlan.some((step) => step.id === stepId)) {
    throw httpError('Etapa não encontrada.', 404)
  }

  await db.collection('living_objectives').updateOne(
    { _id: objective._id },
    { $set: { plan: nextPlan, updatedAt: new Date() } },
  )

  await db.collection('objective_events').insertOne({
    userId: toUserId(userId),
    objectiveId: objective._id,
    type: 'action_done',
    title: done ? 'Etapa concluída' : 'Etapa reaberta',
    note: nextPlan.find((step) => step.id === stepId)?.title || '',
    payload: { stepId, done },
    createdAt: new Date(),
  })

  return getObjectiveAggregate(userId, objectiveId)
}

async function updatePlanStep(userId, objectiveId, stepId, body) {
  const db = getDb()
  const objective = await getObjectiveDocForUser(userId, objectiveId)
  const plan = Array.isArray(objective.plan) ? [...objective.plan] : []
  const index = findPlanStepIndex(plan, stepId)
  if (index < 0) throw httpError('Etapa não encontrada.', 404)

  const current = plan[index]
  const nextTitle =
    body?.title != null ? normalizeText(body.title, 'Título da etapa', 120) : current.title
  const nextDetail = body?.detail != null ? optionalText(body.detail, 260) : current.detail || ''
  const nextGuide = body?.guide != null ? optionalText(body.guide, 1600) : current.guide || ''

  plan[index] = {
    ...current,
    title: nextTitle,
    detail: nextDetail,
    guide: nextGuide,
  }

  await db.collection('living_objectives').updateOne(
    { _id: objective._id },
    { $set: { plan, updatedAt: new Date() } },
  )

  await db.collection('objective_events').insertOne({
    userId: toUserId(userId),
    objectiveId: objective._id,
    type: 'milestone',
    title: 'Ação editada',
    note: nextTitle,
    payload: { stepId, title: nextTitle, detail: nextDetail },
    createdAt: new Date(),
  })

  return getObjectiveAggregate(userId, objectiveId)
}

async function setPlanStepGuide(userId, objectiveId, stepId, guide) {
  const db = getDb()
  const objective = await getObjectiveDocForUser(userId, objectiveId)
  const plan = Array.isArray(objective.plan) ? [...objective.plan] : []
  const index = findPlanStepIndex(plan, stepId)
  if (index < 0) throw httpError('Etapa não encontrada.', 404)

  const nextGuide = normalizeText(guide, 'Guia da etapa', 1600)
  plan[index] = {
    ...plan[index],
    guide: nextGuide,
  }

  await db.collection('living_objectives').updateOne(
    { _id: objective._id },
    { $set: { plan, updatedAt: new Date() } },
  )

  return getObjectiveAggregate(userId, objectiveId)
}

async function deletePlanStep(userId, objectiveId, stepId) {
  const db = getDb()
  const objective = await getObjectiveDocForUser(userId, objectiveId)
  const plan = Array.isArray(objective.plan) ? objective.plan : []
  const target = plan.find((step) => step.id === stepId)
  if (!target) throw httpError('Etapa não encontrada.', 404)
  if (plan.length <= 1) throw httpError('Mantenha pelo menos uma ação no plano.', 400)

  const nextPlan = plan.filter((step) => step.id !== stepId)

  await db.collection('living_objectives').updateOne(
    { _id: objective._id },
    { $set: { plan: nextPlan, updatedAt: new Date() } },
  )

  await db.collection('objective_events').insertOne({
    userId: toUserId(userId),
    objectiveId: objective._id,
    type: 'milestone',
    title: 'Ação removida',
    note: target.title || '',
    payload: { stepId },
    createdAt: new Date(),
  })

  return getObjectiveAggregate(userId, objectiveId)
}

function mergePlanDoneState(previousPlan, nextPlan) {
  const previous = Array.isArray(previousPlan) ? previousPlan : []
  const doneById = new Map(previous.map((step) => [step.id, Boolean(step.done)]))
  const doneByTitle = new Map(
    previous.map((step) => [String(step.title || '').trim().toLowerCase(), Boolean(step.done)]),
  )

  return nextPlan.map((step) => {
    const byId = doneById.get(step.id)
    const byTitle = doneByTitle.get(String(step.title || '').trim().toLowerCase())
    return {
      ...step,
      done: Boolean(byId ?? byTitle ?? step.done),
    }
  })
}

async function applyRegeneratedPlan(userId, objectiveId, answers, aiPlan) {
  const db = getDb()
  const ownerId = toUserId(userId)
  const objective = await getObjectiveDocForUser(userId, objectiveId)
  const clarityAnswers = normalizeAnswers(answers)
  const nextPlan = mergePlanDoneState(objective.plan, normalizePlanSteps(aiPlan.plan))

  const title = normalizeText(aiPlan.title || objective.title || objective.goal, 'Título', 120)
  const targetDescription = optionalText(
    aiPlan.targetDescription || objective.targetDescription || objective.goal,
    300,
  )
  const strategySummary = normalizeText(
    aiPlan.strategySummary || objective.strategySummary,
    'Estratégia',
    320,
  )
  const summary = normalizeText(aiPlan.summary || objective.summary, 'Resumo', 320)
  const nextAction = normalizeText(aiPlan.nextAction || objective.nextAction, 'Próxima ação', 220)
  const alignmentMessage = optionalText(
    aiPlan.alignmentMessage || objective.alignmentMessage,
    320,
  )

  await db.collection('living_objectives').updateOne(
    { _id: objective._id },
    {
      $set: {
        title,
        targetDescription,
        currentContext: optionalText(aiPlan.currentContext || objective.currentContext, 400),
        baselineValue: optionalText(aiPlan.baselineValue || objective.baselineValue, 120),
        targetValue: optionalText(aiPlan.targetValue || objective.targetValue, 120),
        deadline: optionalText(aiPlan.deadline || objective.deadline, 40),
        strategySummary,
        summary,
        alignmentMessage,
        nextAction,
        clarityAnswers,
        plan: nextPlan,
        updatedAt: new Date(),
      },
    },
  )

  await db.collection('objective_events').insertMany([
    {
      userId: ownerId,
      objectiveId: objective._id,
      type: 'intake_answer',
      title: 'Diagnóstico atualizado',
      note: 'As respostas do contexto foram editadas.',
      payload: { answers: clarityAnswers },
      createdAt: new Date(),
    },
    {
      userId: ownerId,
      objectiveId: objective._id,
      type: 'ai_realign',
      title: 'Plano regenerado pela IA',
      note: summary,
      payload: { nextAction, planSize: nextPlan.length },
      createdAt: new Date(Date.now() + 1),
    },
  ])

  return getObjectiveAggregate(userId, objectiveId)
}

// Preserva em quais semanas cada hábito já virou meta, mesmo após regenerar/editar.
function carryHabitWeeks(previousCharacter, nextHabits) {
  const previous = Array.isArray(previousCharacter?.habits) ? previousCharacter.habits : []
  const byId = new Map(previous.map((habit) => [habit.id, habit.addedWeekStart || null]))
  const byText = new Map(
    previous.map((habit) => [String(habit.text || '').trim().toLowerCase(), habit.addedWeekStart || null]),
  )
  return nextHabits.map((habit) => ({
    ...habit,
    addedWeekStart:
      habit.addedWeekStart ||
      byId.get(habit.id) ||
      byText.get(String(habit.text || '').trim().toLowerCase()) ||
      null,
  }))
}

async function setCharacter(userId, objectiveId, rawCharacter, source = 'user') {
  const db = getDb()
  const objective = await getObjectiveDocForUser(userId, objectiveId)
  const normalized = normalizeCharacter(rawCharacter)
  const character = {
    ...normalized,
    habits: carryHabitWeeks(objective.character, normalized.habits),
    updatedAt: new Date(),
  }

  await db.collection('living_objectives').updateOne(
    { _id: objective._id },
    { $set: { character, updatedAt: new Date() } },
  )

  await db.collection('objective_events').insertOne({
    userId: toUserId(userId),
    objectiveId: objective._id,
    type: source === 'ai' ? 'ai_realign' : 'milestone',
    title: source === 'ai' ? 'Personagem gerado pela IA' : 'Personagem editado',
    note: character.summary || character.traits.map((trait) => trait.title).join(', '),
    payload: { traits: character.traits.length, habits: character.habits.length },
    createdAt: new Date(),
  })

  return getObjectiveAggregate(userId, objectiveId)
}

async function addHabitToWeek(userId, objectiveId, habitId) {
  const db = getDb()
  const objective = await getObjectiveDocForUser(userId, objectiveId)
  const habits = Array.isArray(objective.character?.habits) ? objective.character.habits : []
  const habit = habits.find((item) => item.id === habitId)
  if (!habit) throw httpError('Hábito não encontrado.', 404)

  const goal = await goalsService.createGoal(userId, { text: habit.text, kind: habit.kind })
  const nextHabits = habits.map((item) =>
    item.id === habitId ? { ...item, addedWeekStart: goal.weekStart } : item,
  )

  await db.collection('living_objectives').updateOne(
    { _id: objective._id },
    { $set: { 'character.habits': nextHabits, updatedAt: new Date() } },
  )

  await db.collection('objective_events').insertOne({
    userId: toUserId(userId),
    objectiveId: objective._id,
    type: 'milestone',
    title: 'Hábito levado para as metas da semana',
    note: habit.text,
    payload: { habitId, goalId: goal.id, weekStart: goal.weekStart },
    createdAt: new Date(),
  })

  return { ...(await getObjectiveAggregate(userId, objectiveId)), goal }
}

async function deleteObjective(userId, objectiveId) {
  const db = getDb()
  const ownerId = toUserId(userId)
  const objective = await getObjectiveDocForUser(userId, objectiveId)

  await db.collection('objective_events').deleteMany({
    objectiveId: objective._id,
    userId: ownerId,
  })
  await db.collection('living_objectives').deleteOne({
    _id: objective._id,
    userId: ownerId,
  })

  return { ok: true, id: objectiveId }
}

async function applyRealignment(userId, objectiveId, checkIn, aiResult) {
  const db = getDb()
  const ownerId = toUserId(userId)
  const objective = await getObjectiveDocForUser(userId, objectiveId)
  const status = optionalText(checkIn?.status, 40)
  if (!CHECKIN_STATUSES.has(status)) throw httpError('Status de check-in inválido.', 400)

  const note = optionalText(checkIn?.note, 600)
  const nextAction = normalizeText(aiResult?.nextAction, 'Próxima ação', 220)
  const alignmentMessage = normalizeText(aiResult?.alignmentMessage, 'Leitura', 320)
  const summary = optionalText(aiResult?.summary, 320) || objective.summary || ''
  const riskFlags = Array.isArray(aiResult?.riskFlags)
    ? aiResult.riskFlags.map((item) => optionalText(item, 120)).filter(Boolean)
    : []

  await db.collection('living_objectives').updateOne(
    { _id: objective._id },
    {
      $set: {
        nextAction,
        alignmentMessage,
        summary,
        lastStatus: status,
        lastCheckInAt: new Date(),
        updatedAt: new Date(),
      },
    },
  )

  const now = new Date()
  await db.collection('objective_events').insertMany([
    {
      userId: ownerId,
      objectiveId: objective._id,
      type: 'checkin',
      status,
      title: `Check-in: ${status}`,
      note,
      payload: {},
      createdAt: now,
    },
    {
      userId: ownerId,
      objectiveId: objective._id,
      type: 'ai_realign',
      title: 'Realinhamento da IA',
      note: alignmentMessage,
      payload: { nextAction, riskFlags },
      createdAt: new Date(now.getTime() + 1),
    },
  ])

  return getObjectiveAggregate(userId, objectiveId)
}

module.exports = {
  getActiveObjective,
  listObjectives,
  getObjectiveAggregate,
  createObjective,
  getObjectiveDocForUser,
  getRecentEvents,
  addEvent,
  setPlanStepDone,
  updatePlanStep,
  deletePlanStep,
  setPlanStepGuide,
  deleteObjective,
  applyRegeneratedPlan,
  applyRealignment,
  setCharacter,
  addHabitToWeek,
  GOAL_MAX,
  ANSWER_MAX,
}
