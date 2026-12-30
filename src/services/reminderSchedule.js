/**
 * Regras puras dos lembretes por tarefa: validação da configuração e cálculo
 * dos horários ("slots" HH:MM) em que um lembrete deve sair num dia.
 */

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/
const MINUTES_BEFORE = [0, 5, 10, 15, 30, 60]
const INTERVALS = [30, 60, 120, 180, 240]
const MAX_FIXED_TIMES = 6
const MAX_SLOTS_PER_DAY = 24

function httpError(message, status) {
  const err = new Error(message)
  err.status = status
  return err
}

function toMinutes(hhmm) {
  const [h, m] = hhmm.split(':').map(Number)
  return h * 60 + m
}

function toHHMM(minutes) {
  const h = String(Math.floor(minutes / 60)).padStart(2, '0')
  const m = String(minutes % 60).padStart(2, '0')
  return `${h}:${m}`
}

function defaultReminders() {
  return {
    enabled: false,
    atTask: { enabled: true, minutesBefore: 0 },
    times: [],
    interval: { enabled: false, everyMinutes: 60, from: '08:00', to: '22:00' },
    stopWhenDone: true,
    message: { mode: 'ai', text: '', guidance: '' },
  }
}

function normalizeMessage(raw) {
  const base = { mode: 'ai', text: '', guidance: '' }
  if (raw == null) return base
  if (typeof raw !== 'object') throw httpError('Mensagem do lembrete inválida.', 400)
  const mode = raw.mode === 'custom' ? 'custom' : 'ai'
  const text = typeof raw.text === 'string' ? raw.text.trim() : ''
  const guidance = typeof raw.guidance === 'string' ? raw.guidance.trim() : ''
  if (text.length > 500) throw httpError('A mensagem do lembrete pode ter no máximo 500 caracteres.', 400)
  if (guidance.length > 300) throw httpError('A instrução para a IA pode ter no máximo 300 caracteres.', 400)
  if (mode === 'custom' && !text) throw httpError('Escreva a mensagem do lembrete.', 400)
  return { mode, text, guidance }
}

function requireTime(value, label) {
  if (typeof value !== 'string' || !TIME_RE.test(value)) throw httpError(`${label} inválido. Use HH:MM.`, 400)
  return value
}

/** Valida a configuração recebida da API. `null`/`undefined` → padrão desligado. */
function normalizeReminders(raw) {
  const base = defaultReminders()
  if (raw == null) return base
  if (typeof raw !== 'object') throw httpError('Configuração de lembretes inválida.', 400)

  const atTaskRaw = raw.atTask || {}
  const minutesBefore = Number(atTaskRaw.minutesBefore ?? 0)
  if (!MINUTES_BEFORE.includes(minutesBefore)) throw httpError('Antecedência do lembrete inválida.', 400)

  const timesRaw = Array.isArray(raw.times) ? raw.times : []
  const times = [...new Set(timesRaw.map((time) => requireTime(time, 'Horário do lembrete')))].sort()
  if (times.length > MAX_FIXED_TIMES) {
    throw httpError(`Use no máximo ${MAX_FIXED_TIMES} horários fixos de lembrete.`, 400)
  }

  const intervalRaw = raw.interval || {}
  const interval = {
    enabled: Boolean(intervalRaw.enabled),
    everyMinutes: Number(intervalRaw.everyMinutes ?? base.interval.everyMinutes),
    from: intervalRaw.from ?? base.interval.from,
    to: intervalRaw.to ?? base.interval.to,
  }
  if (!INTERVALS.includes(interval.everyMinutes)) throw httpError('Intervalo de lembrete inválido.', 400)
  requireTime(interval.from, 'Início da janela de lembretes')
  requireTime(interval.to, 'Fim da janela de lembretes')
  if (interval.enabled && toMinutes(interval.to) <= toMinutes(interval.from)) {
    throw httpError('A janela de lembretes precisa terminar depois de começar.', 400)
  }

  return {
    enabled: Boolean(raw.enabled),
    atTask: { enabled: atTaskRaw.enabled !== false, minutesBefore },
    times,
    interval,
    stopWhenDone: raw.stopWhenDone !== false,
    message: normalizeMessage(raw.message),
  }
}

/** Horários (HH:MM, ordenados, sem repetição) em que a tarefa avisa num dia. */
function computeSlots(taskTime, reminders) {
  if (!reminders?.enabled) return []
  const slots = new Set()

  if (reminders.atTask?.enabled && taskTime && TIME_RE.test(taskTime)) {
    const minutes = toMinutes(taskTime) - (reminders.atTask.minutesBefore || 0)
    if (minutes >= 0) slots.add(toHHMM(minutes))
  }

  for (const time of reminders.times || []) {
    if (TIME_RE.test(time)) slots.add(time)
  }

  const interval = reminders.interval
  if (interval?.enabled && TIME_RE.test(interval.from) && TIME_RE.test(interval.to) && interval.everyMinutes > 0) {
    for (let minutes = toMinutes(interval.from); minutes <= toMinutes(interval.to); minutes += interval.everyMinutes) {
      slots.add(toHHMM(minutes))
    }
  }

  return [...slots].sort().slice(0, MAX_SLOTS_PER_DAY)
}

/**
 * Horários vencidos agora: `slot <= agora` e com no máximo `graceMinutes` de atraso,
 * para um cron atrasado ainda entregar sem disparar alertas antigos.
 */
function dueSlots(slots, nowHHMM, graceMinutes = 30) {
  const now = toMinutes(nowHHMM)
  return slots.filter((slot) => {
    const minutes = toMinutes(slot)
    return minutes <= now && now - minutes <= graceMinutes
  })
}

module.exports = {
  TIME_RE,
  MINUTES_BEFORE,
  INTERVALS,
  MAX_FIXED_TIMES,
  MAX_SLOTS_PER_DAY,
  toMinutes,
  toHHMM,
  defaultReminders,
  normalizeReminders,
  normalizeMessage,
  computeSlots,
  dueSlots,
}
