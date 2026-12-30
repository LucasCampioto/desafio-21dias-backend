const dns = require('dns')
const { MongoClient } = require('mongodb')
const config = require('../config')

const globalCache = global

let client = null
let db = null
let connectPromise = null

/** No Windows, o DNS local (roteador) às vezes recusa querySrv do Node para mongodb+srv. */
function ensureSrvFriendlyDns() {
  if (process.platform !== 'win32') return
  if (!String(config.mongodbUri || '').startsWith('mongodb+srv://')) return

  const preferred = ['8.8.8.8', '1.1.1.1']
  const current = dns.getServers()
  const merged = [...preferred, ...current.filter((s) => !preferred.includes(s))]
  dns.setServers(merged)
}

async function ensureIndexes(database) {
  try {
    await database.collection('users').createIndex({ email: 1 }, { unique: true })
    await database.collection('sessions').createIndex({ userId: 1, status: 1 })
    await database.collection('session_progress').createIndex({ sessionId: 1 }, { unique: true })
    await database.collection('day_answers').createIndex({ sessionId: 1, dayId: 1 }, { unique: true })
    await database.collection('mural_cards').createIndex({ userId: 1 })
    await database.collection('weekly_goals').createIndex({ userId: 1, weekStart: 1 })
    await database.collection('day_signals').createIndex({ sessionId: 1, dayId: 1 }, { unique: true })
    await database.collection('session_metrics').createIndex({ sessionId: 1 }, { unique: true })
    await database.collection('evolution_reports').createIndex({ userId: 1 }, { unique: true })
    await database.collection('user_daily_reminders').createIndex({ userId: 1, date: 1 }, { unique: true })
    await database.collection('living_objectives').createIndex({ userId: 1, status: 1, updatedAt: -1 })
    await database.collection('objective_events').createIndex({ objectiveId: 1, createdAt: -1 })
    await database.collection('objective_events').createIndex({ userId: 1, createdAt: -1 })
    await database.collection('calendar_tasks').createIndex({ userId: 1, archived: 1, objectiveId: 1 })
    await database.collection('calendar_completions').createIndex({ taskId: 1, date: 1 }, { unique: true })
    await database.collection('calendar_completions').createIndex({ userId: 1, date: 1 })
    await database.collection('telegram_links').createIndex({ userId: 1 }, { unique: true })
    await database.collection('telegram_links').createIndex({ chatId: 1 }, { unique: true })
    await database.collection('telegram_link_codes').createIndex({ code: 1 }, { unique: true })
    await database.collection('telegram_link_codes').createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 })
    await database.collection('reminder_log').createIndex({ key: 1 }, { unique: true })
    await database.collection('reminder_log').createIndex({ createdAt: 1 }, { expireAfterSeconds: 7 * 24 * 3600 })
    await database.collection('reminder_snoozes').createIndex({ userId: 1, date: 1 })
    await database.collection('reminder_messages').createIndex({ key: 1 }, { unique: true })
    await database.collection('reminder_messages').createIndex({ createdAt: 1 }, { expireAfterSeconds: 3 * 24 * 3600 })
    await database.collection('reminder_snoozes').createIndex({ createdAt: 1 }, { expireAfterSeconds: 2 * 24 * 3600 })
  } catch (err) {
    console.warn('ensureIndexes:', err.message)
  }
}

async function connectMongo() {
  if (db) return db

  if (globalCache.__qjMongoDb) {
    db = globalCache.__qjMongoDb
    client = globalCache.__qjMongoClient
    return db
  }

  if (!connectPromise) {
    connectPromise = (async () => {
      if (process.env.VERCEL && (!config.mongodbUri || config.mongodbUri.includes('localhost'))) {
        throw new Error(
          'MONGODB_URI inválida ou ausente. Configure a URI do MongoDB Atlas nas envs da Vercel.',
        )
      }

      const timeoutMs = process.env.VERCEL ? 5000 : 15000
      ensureSrvFriendlyDns()

      const mongoClient = new MongoClient(config.mongodbUri, {
        maxPoolSize: 10,
        serverSelectionTimeoutMS: timeoutMs,
        connectTimeoutMS: timeoutMs,
      })

      await mongoClient.connect()
      const database = mongoClient.db()

      await ensureIndexes(database)

      client = mongoClient
      db = database
      globalCache.__qjMongoClient = mongoClient
      globalCache.__qjMongoDb = database

      return database
    })().catch((err) => {
      connectPromise = null
      throw err
    })
  }

  return connectPromise
}

function getDb() {
  if (!db) {
    throw new Error('MongoDB não conectado. Chame connectMongo() primeiro.')
  }
  return db
}

async function closeMongo() {
  if (client) {
    await client.close()
    client = null
    db = null
    connectPromise = null
    globalCache.__qjMongoClient = null
    globalCache.__qjMongoDb = null
  }
}

module.exports = { connectMongo, getDb, closeMongo }
