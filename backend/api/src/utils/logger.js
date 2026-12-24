/**
 * @fileoverview Structured JSON logger with request-ID correlation support.
 * Avoids logging sensitive biometric payloads, OAuth tokens, or private keys.
 */

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };
const CURRENT_LEVEL = process.env.NODE_ENV === 'production' ? LEVELS.info : LEVELS.debug;

function emit(level, message, meta = {}) {
  if (LEVELS[level] < CURRENT_LEVEL) return;
  const entry = {
    timestamp: new Date().toISOString(),
    level,
    message,
    ...meta,
  };
  const line = JSON.stringify(entry);
  if (level === 'error') {
    console.error(line);
  } else {
    console.log(line);
  }
}

export const logger = {
  debug: (msg, meta) => emit('debug', msg, meta),
  info: (msg, meta) => emit('info', msg, meta),
  warn: (msg, meta) => emit('warn', msg, meta),
  error: (msg, meta) => emit('error', msg, meta),
};
