const { setTimeout: delay } = require('node:timers/promises')
const { createClient } = require('./database')

const transient = new Set([
  'ECONNRESET',
  'ETIMEDOUT',
  'EPIPE',
  'EAI_AGAIN',
  'UND_ERR_SOCKET',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT'
])

// Retry a complete, ledger-checked operation. A disconnected COMMIT may have
// succeeded, so replaying individual SQL statements is unsafe.
async function withDatabaseRetry(stage, config, operation) {
  for (let attempt = 1; ; attempt++) {
    console.log(`${stage} (attempt ${attempt}/3).`)
    const client = createClient(config)
    try {
      return await operation(client)
    } catch (error) {
      let failure = error
      while (failure.cause instanceof Error && failure.cause !== failure) failure = failure.cause
      const code = failure.code
      const network = transient.has(code) || (!code && failure.message === 'fetch failed')
      if (!network || attempt >= 3) {
        throw new Error(
          `${stage} failed${transient.has(code) ? ' (' + code + ')' : ''}: ${error.message}`,
          { cause: error }
        )
      }
      console.warn(`${stage}: ${code ?? 'fetch failed'}. Reconnecting and checking database state.`)
    } finally {
      client.close()
    }
    await delay(attempt * 1500)
  }
}

module.exports = { withDatabaseRetry }
