const express = require('express')
const calendarService = require('../services/calendarService')
const { authMiddleware } = require('../middleware/auth')

const router = express.Router()

router.use(authMiddleware)

const handle = (fn) => async (req, res, next) => {
  try {
    await fn(req, res)
  } catch (err) {
    next(err)
  }
}

router.get(
  '/',
  handle(async (req, res) => {
    res.json(await calendarService.getCalendar(req.userId, req.query.from, req.query.to))
  }),
)

router.get(
  '/tasks',
  handle(async (req, res) => {
    res.json(await calendarService.listTasks(req.userId, { objectiveId: req.query.objectiveId }))
  }),
)

router.post(
  '/tasks',
  handle(async (req, res) => {
    res.status(201).json(await calendarService.createTask(req.userId, req.body || {}))
  }),
)

router.patch(
  '/tasks/:id',
  handle(async (req, res) => {
    res.json(await calendarService.updateTask(req.userId, req.params.id, req.body || {}))
  }),
)

router.post(
  '/reminder-preview',
  handle(async (req, res) => {
    res.json(await calendarService.previewReminder(req.userId, req.body || {}))
  }),
)

router.post(
  '/tasks/bulk-delete',
  handle(async (req, res) => {
    res.json(await calendarService.deleteTasks(req.userId, req.body?.ids))
  }),
)

router.delete(
  '/tasks/:id',
  handle(async (req, res) => {
    await calendarService.deleteTask(req.userId, req.params.id, {
      scope: req.query.scope,
      date: req.query.date,
    })
    res.status(204).send()
  }),
)

router.post(
  '/tasks/:id/occurrences/:date/complete',
  handle(async (req, res) => {
    res.json(await calendarService.setOccurrenceDone(req.userId, req.params.id, req.params.date, true))
  }),
)

router.delete(
  '/tasks/:id/occurrences/:date/complete',
  handle(async (req, res) => {
    res.json(await calendarService.setOccurrenceDone(req.userId, req.params.id, req.params.date, false))
  }),
)

router.get(
  '/suggestions',
  handle(async (req, res) => {
    res.json(await calendarService.getSuggestions(req.userId, req.query.objectiveId))
  }),
)

router.get(
  '/progress',
  handle(async (req, res) => {
    res.json(await calendarService.getProgress(req.userId, req.query.objectiveId))
  }),
)

module.exports = router
