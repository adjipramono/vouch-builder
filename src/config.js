/**
 * config.js
 * Single source of truth for all environment-driven configuration.
 * Read once at startup; never import process.env elsewhere.
 */

export const config = {
  port: Number(process.env.PORT) || 3000,
  nodeEnv: process.env.NODE_ENV || 'development',

  anthropic: {
    apiKey: process.env.ANTHROPIC_API_KEY || '',
    model: process.env.ANTHROPIC_MODEL || 'claude-sonnet-4-6',
  },

  log: {
    level: process.env.LOG_LEVEL || 'info',
    pretty: process.env.NODE_ENV !== 'production',
  },

  data: {
    dir: process.env.DATA_DIR || './data',
    stateFile: process.env.STATE_FILE || './data/state.json',
  },

  logs: {
    dir: process.env.LOGS_DIR || './logs',
  },
};
