const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const TIME_ZONE = 'America/Sao_Paulo'

function isoDateUTC(date) {
  const y = date.getUTCFullYear()
  const m = String(date.getUTCMonth() + 1).padStart(2, '0')
  const d = String(date.getUTCDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

function parseISODateUTC(iso) {
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d))
}

function isRealISODate(iso) {
  if (typeof iso !== 'string' || !ISO_DATE_RE.test(iso)) return false
  return isoDateUTC(parseISODateUTC(iso)) === iso
}

function mondayOnOrBefore(iso) {
  const date = parseISODateUTC(iso)
  const day = date.getUTCDay()
  const diff = day === 0 ? -6 : 1 - day
  date.setUTCDate(date.getUTCDate() + diff)
  return isoDateUTC(date)
}

function isoDateInTimeZone(date) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date)
}

/** Data (AAAA-MM-DD) e hora (HH:MM) atuais no fuso de São Paulo. */
function nowInTimeZone(date = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: TIME_ZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(date)
      .map((part) => [part.type, part.value]),
  )
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` }
}

function todayISO() {
  return isoDateInTimeZone(new Date())
}

function addDays(iso, days) {
  const date = parseISODateUTC(iso)
  date.setUTCDate(date.getUTCDate() + days)
  return isoDateUTC(date)
}

function weekdayOf(iso) {
  return parseISODateUTC(iso).getUTCDay()
}

function diffDays(fromIso, toIso) {
  return Math.round((parseISODateUTC(toIso) - parseISODateUTC(fromIso)) / 86400000)
}

module.exports = {
  ISO_DATE_RE,
  isoDateUTC,
  parseISODateUTC,
  isRealISODate,
  mondayOnOrBefore,
  isoDateInTimeZone,
  todayISO,
  nowInTimeZone,
  addDays,
  weekdayOf,
  diffDays,
}
