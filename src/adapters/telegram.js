const config = require('../config')

class TelegramError extends Error {
  constructor(message, status, body) {
    super(message)
    this.name = 'TelegramError'
    this.status = status
    this.body = body
  }
}

function isConfigured() {
  return Boolean(config.telegramBotToken)
}

async function call(method, payload) {
  if (!isConfigured()) throw new TelegramError('Telegram não configurado.', 503)
  const response = await fetch(`${config.telegramApiUrl}/bot${config.telegramBotToken}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  let data = null
  try {
    data = await response.json()
  } catch {
    // resposta sem JSON
  }
  if (!response.ok || !data?.ok) {
    throw new TelegramError(data?.description || `Telegram ${method} falhou (${response.status})`, response.status, data)
  }
  return data.result
}

function keyboard(buttons) {
  if (!Array.isArray(buttons) || buttons.length === 0) return undefined
  return {
    inline_keyboard: buttons.map((row) =>
      row.map((button) => (button.url ? { text: button.text, url: button.url } : { text: button.text, callback_data: button.data })),
    ),
  }
}

/** Escapa texto para parse_mode HTML. */
function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function sendMessage(chatId, text, { buttons } = {}) {
  return call('sendMessage', {
    chat_id: chatId,
    text,
    parse_mode: 'HTML',
    disable_web_page_preview: true,
    reply_markup: keyboard(buttons),
  })
}

function editMessageText(chatId, messageId, text, { buttons } = {}) {
  return call('editMessageText', {
    chat_id: chatId,
    message_id: messageId,
    text,
    parse_mode: 'HTML',
    disable_web_page_preview: true,
    reply_markup: keyboard(buttons),
  })
}

function answerCallbackQuery(callbackQueryId, text) {
  return call('answerCallbackQuery', { callback_query_id: callbackQueryId, text })
}

function setWebhook(url, secretToken) {
  return call('setWebhook', {
    url,
    secret_token: secretToken || undefined,
    allowed_updates: ['message', 'callback_query'],
    drop_pending_updates: true,
  })
}

function setMyCommands(commands) {
  return call('setMyCommands', { commands })
}

module.exports = {
  TelegramError,
  isConfigured,
  call,
  escapeHtml,
  sendMessage,
  editMessageText,
  answerCallbackQuery,
  setWebhook,
  setMyCommands,
}
