import { appendFileSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export const DEFAULT_LOG_DIR = join(homedir(), '.youku-downloader', 'logs');

const LEVELS = Object.freeze({
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
  silent: 100,
});

const SENSITIVE_RE = /(cookie|authorization|token|secret|password)=?[^;\s]*/gi;

function redact(value) {
  return String(value).replace(SENSITIVE_RE, (match, key) => `${key}=<redacted>`);
}

export class Logger {
  constructor(options = {}) {
    this.level = LEVELS[options.level] ? options.level : 'info';
    this.toFile = Boolean(options.toFile);
    this.logFile = options.logFile || join(options.logDir || DEFAULT_LOG_DIR, 'downloader.log');
  }

  debug(message, meta) { this.#write('debug', message, meta); }
  info(message, meta) { this.#write('info', message, meta); }
  warn(message, meta) { this.#write('warn', message, meta); }
  error(message, meta) { this.#write('error', message, meta); }

  #write(level, message, meta) {
    if (LEVELS[level] < LEVELS[this.level]) return;
    const timestamp = new Date().toISOString();
    const line = redact(`${timestamp} ${level.toUpperCase()} ${message}${meta ? ` ${JSON.stringify(meta)}` : ''}`);

    const sink = level === 'error' ? console.error : level === 'warn' ? console.warn : console.log;
    sink(line);

    if (this.toFile) {
      mkdirSync(dirname(this.logFile), { recursive: true });
      appendFileSync(this.logFile, `${line}\n`, 'utf8');
    }
  }
}
