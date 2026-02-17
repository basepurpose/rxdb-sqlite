/**
 * SQLite Storage Logger
 *
 * Centralized logging for the SQLite storage plugin.
 * Logging is disabled by default in production but can be enabled for debugging.
 */

export type LogLevel = 'debug' | 'info' | 'warn' | 'error' | 'none';

interface LoggerConfig {
  level: LogLevel;
  prefix: string;
}

const LOG_LEVELS: Record<LogLevel, number> = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3,
  none: 4,
};

let config: LoggerConfig = {
  level: 'none', // Disabled by default
  prefix: '[SQLite]',
};

/**
 * Configure the logger
 *
 * @example
 * ```typescript
 * import { configureLogger } from '@basepurpose/rxdb-sqlite';
 *
 * // Enable debug logging
 * configureLogger({ level: 'debug' });
 *
 * // Disable all logging
 * configureLogger({ level: 'none' });
 * ```
 */
export function configureLogger(options: Partial<LoggerConfig>): void {
  config = { ...config, ...options };
}

/**
 * Get the current logger configuration
 */
export function getLoggerConfig(): LoggerConfig {
  return { ...config };
}

function shouldLog(level: LogLevel): boolean {
  return LOG_LEVELS[level] >= LOG_LEVELS[config.level];
}

function formatMessage(message: string): string {
  return `${config.prefix} ${message}`;
}

export const logger = {
  debug(message: string, ...args: unknown[]): void {
    if (shouldLog('debug')) {
      console.log(formatMessage(message), ...args);
    }
  },

  info(message: string, ...args: unknown[]): void {
    if (shouldLog('info')) {
      console.log(formatMessage(message), ...args);
    }
  },

  warn(message: string, ...args: unknown[]): void {
    if (shouldLog('warn')) {
      console.warn(formatMessage(message), ...args);
    }
  },

  error(message: string, ...args: unknown[]): void {
    if (shouldLog('error')) {
      console.error(formatMessage(message), ...args);
    }
  },
};

export default logger;
