/**
 * server.js
 * Entry point. Binds the Express app to a port.
 * Nothing else lives here — keep it thin.
 */

import 'dotenv/config';

import app from './app.js';
import { config } from './config.js';
import { logger } from './logger.js';

app.listen(config.port, () => {
  logger.info({ port: config.port, env: config.nodeEnv }, 'Server started');
});
