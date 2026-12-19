const express = require('express')
const { authMiddleware } = require('../middleware/auth')
const objectiveService = require('../services/objectiveService')
const {
  generateObjectiveIntake,
  generateObjectivePlan,
  generateObjectiveRealignment,
  generateObjectiveStepGuide,
  generateObjectiveCharacter,
} = require('../services/agentsClient')

const router = express.Router()

function characterInput(objective, answers) {
  return {
    goal: objective.goal,
    objectiveTitle: objective.title || '',
    targetDescription: objective.targetDescription || '',
    answers: Array.isArray(answers) ? answers : [],
  }
}

function realignSnapshot(objective) {
  return {
    title: objective.title,
    goal: objective.goal,
    targetDescription: objective.targetDescription,
    strategySummary: objective.strategySummary,
    nextAction: objective.nextAction,
    alignmentMessage: objective.alignmentMessage,
    plan: objective.plan,
    lastStatus: objective.lastStatus,
    characterSummary: objective.character?.summary || '',
  }
}

router.use(authMiddleware)

router.get('/', async (req, res, next) => {
  try {
    const data = await objectiveService.listObjectives(req.userId)
    res.json(data)
  } catch (err) {
    next(err)
  }
})

router.get('/active', async (req, res, next) => {
  try {
    const data = await objectiveService.getActiveObjective(req.userId)
    res.json(data)
  } catch (err) {
    next(err)
  }
})

router.post('/intake', async (req, res, next) => {
  try {
    const goal = typeof req.body?.goal === 'string' ? req.body.goal.trim() : ''
    if (!goal) return res.status(400).json({ error: 'goal é obrigatório' })
    if (goal.length > objectiveService.GOAL_MAX) {
      return res.status(400).json({
        error: `Descreva o objetivo em até ${objectiveService.GOAL_MAX} caracteres. Os detalhes você conta nas próximas perguntas.`,
      })
    }
    const result = await generateObjectiveIntake(req.userId, goal)
    res.json(result)
  } catch (err) {
    next(err)
  }
})

router.post('/', async (req, res, next) => {
  try {
    const goal = typeof req.body?.goal === 'string' ? req.body.goal.trim() : ''
    const answers = Array.isArray(req.body?.answers) ? req.body.answers : []
    if (!goal) return res.status(400).json({ error: 'goal é obrigatório' })

    // O personagem roda em paralelo com o plano; se falhar, o objetivo nasce sem ele
    // e a pessoa pode gerar depois pelo painel.
    const [plan, character] = await Promise.all([
      generateObjectivePlan(req.userId, goal, answers),
      generateObjectiveCharacter(req.userId, characterInput({ goal }, answers)).catch((err) => {
        console.warn('[objectives] falha ao gerar personagem:', err.message)
        return null
      }),
    ])
    const data = await objectiveService.createObjective(req.userId, {
      goal,
      answers,
      ...plan,
      character,
    })
    res.status(201).json(data)
  } catch (err) {
    next(err)
  }
})

router.get('/:id', async (req, res, next) => {
  try {
    const data = await objectiveService.getObjectiveAggregate(req.userId, req.params.id)
    res.json(data)
  } catch (err) {
    next(err)
  }
})

router.delete('/:id', async (req, res, next) => {
  try {
    const data = await objectiveService.deleteObjective(req.userId, req.params.id)
    res.json(data)
  } catch (err) {
    next(err)
  }
})

router.post('/:id/check-ins', async (req, res, next) => {
  try {
    const objective = await objectiveService.getObjectiveDocForUser(req.userId, req.params.id)
    const recentEvents = await objectiveService.getRecentEvents(req.userId, req.params.id, 12)
    const checkIn = {
      status: req.body?.status,
      note: req.body?.note,
    }
    const aiResult = await generateObjectiveRealignment(
      req.userId,
      realignSnapshot(objective),
      recentEvents,
      checkIn,
    )
    const data = await objectiveService.applyRealignment(req.userId, req.params.id, checkIn, aiResult)
    res.status(201).json(data)
  } catch (err) {
    next(err)
  }
})

router.post('/:id/events', async (req, res, next) => {
  try {
    const data = await objectiveService.addEvent(req.userId, req.params.id, req.body || {})
    res.status(201).json(data)
  } catch (err) {
    next(err)
  }
})

router.patch('/:id/plan-step/:stepId', async (req, res, next) => {
  try {
    if (typeof req.body?.done === 'boolean') {
      const data = await objectiveService.setPlanStepDone(
        req.userId,
        req.params.id,
        req.params.stepId,
        req.body.done,
      )
      return res.json(data)
    }

    const data = await objectiveService.updatePlanStep(
      req.userId,
      req.params.id,
      req.params.stepId,
      req.body || {},
    )
    res.json(data)
  } catch (err) {
    next(err)
  }
})

router.delete('/:id/plan-step/:stepId', async (req, res, next) => {
  try {
    const data = await objectiveService.deletePlanStep(req.userId, req.params.id, req.params.stepId)
    res.json(data)
  } catch (err) {
    next(err)
  }
})

router.post('/:id/plan-step/:stepId/guide', async (req, res, next) => {
  try {
    const objective = await objectiveService.getObjectiveDocForUser(req.userId, req.params.id)
    const step = Array.isArray(objective.plan)
      ? objective.plan.find((item) => item.id === req.params.stepId)
      : null
    if (!step) return res.status(404).json({ error: 'Etapa não encontrada.' })

    if (typeof step.guide === 'string' && step.guide.trim().length >= 40) {
      return res.json(await objectiveService.getObjectiveAggregate(req.userId, req.params.id))
    }

    const aiResult = await generateObjectiveStepGuide(req.userId, {
      goal: objective.goal,
      objectiveTitle: objective.title || '',
      answers: Array.isArray(objective.clarityAnswers) ? objective.clarityAnswers : [],
      step: {
        id: step.id,
        title: step.title,
        detail: step.detail || '',
        guide: step.guide || '',
        done: Boolean(step.done),
      },
    })

    const data = await objectiveService.setPlanStepGuide(
      req.userId,
      req.params.id,
      req.params.stepId,
      aiResult.guide,
    )
    res.json(data)
  } catch (err) {
    next(err)
  }
})

router.post('/:id/character', async (req, res, next) => {
  try {
    const objective = await objectiveService.getObjectiveDocForUser(req.userId, req.params.id)
    const character = await generateObjectiveCharacter(
      req.userId,
      characterInput(objective, objective.clarityAnswers),
    )
    const data = await objectiveService.setCharacter(req.userId, req.params.id, character, 'ai')
    res.json(data)
  } catch (err) {
    next(err)
  }
})

router.put('/:id/character', async (req, res, next) => {
  try {
    const data = await objectiveService.setCharacter(req.userId, req.params.id, req.body || {}, 'user')
    res.json(data)
  } catch (err) {
    next(err)
  }
})

router.post('/:id/character/habits/:habitId/goal', async (req, res, next) => {
  try {
    const data = await objectiveService.addHabitToWeek(req.userId, req.params.id, req.params.habitId)
    res.status(201).json(data)
  } catch (err) {
    next(err)
  }
})

router.put('/:id/answers', async (req, res, next) => {
  try {
    const objective = await objectiveService.getObjectiveDocForUser(req.userId, req.params.id)
    const answers = Array.isArray(req.body?.answers) ? req.body.answers : []
    if (answers.length === 0) {
      return res.status(400).json({ error: 'answers é obrigatório' })
    }

    const plan = await generateObjectivePlan(req.userId, objective.goal, answers)
    const data = await objectiveService.applyRegeneratedPlan(
      req.userId,
      req.params.id,
      answers,
      plan,
    )
    res.json(data)
  } catch (err) {
    next(err)
  }
})

router.post('/:id/realign', async (req, res, next) => {
  try {
    const objective = await objectiveService.getObjectiveDocForUser(req.userId, req.params.id)
    const recentEvents = await objectiveService.getRecentEvents(req.userId, req.params.id, 12)
    const checkIn = {
      status: req.body?.status || 'agindo',
      note: req.body?.note,
    }
    const aiResult = await generateObjectiveRealignment(
      req.userId,
      realignSnapshot(objective),
      recentEvents,
      checkIn,
    )
    const data = await objectiveService.applyRealignment(req.userId, req.params.id, checkIn, aiResult)
    res.json(data)
  } catch (err) {
    next(err)
  }
})

module.exports = router
