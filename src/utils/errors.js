/**
 * errors.js
 * Custom error classes. Always throw typed errors — never plain strings or generic Error.
 * HTTP errors carry a statusCode so the Express error handler can respond correctly.
 */

export class AppError extends Error {
  /**
   * @param {string} message
   * @param {{ statusCode?: number, cause?: Error }} [options]
   */
  constructor(message, { statusCode = 500, cause } = {}) {
    super(message, { cause });
    this.name = this.constructor.name;
    this.statusCode = statusCode;
  }
}

export class ValidationError extends AppError {
  constructor(message, cause) {
    super(message, { statusCode: 400, cause });
  }
}

export class NotFoundError extends AppError {
  constructor(message, cause) {
    super(message, { statusCode: 404, cause });
  }
}

export class PipelineError extends AppError {
  /**
   * @param {string} stage - Pipeline stage where the error occurred
   * @param {string} message
   * @param {Error} [cause]
   */
  constructor(stage, message, cause) {
    super(`[${stage}] ${message}`, { statusCode: 500, cause });
    this.stage = stage;
  }
}
