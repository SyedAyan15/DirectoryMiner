type Level = 'debug' | 'info' | 'warn' | 'error' | 'success';

const paint: Record<Level, string> = {
  debug: '\x1b[90m',
  info: '\x1b[36m',
  warn: '\x1b[33m',
  error: '\x1b[31m',
  success: '\x1b[32m',
};
const RESET = '\x1b[0m';
const DIM = '\x1b[2m';

const quiet = process.env.LOG_LEVEL === 'silent';
const verbose = process.env.LOG_LEVEL === 'debug';

function stamp() {
  return new Date().toISOString().slice(11, 19);
}

function emit(level: Level, scope: string, msg: string, extra?: unknown) {
  if (quiet) return;
  if (level === 'debug' && !verbose) return;
  const line = `${DIM}${stamp()}${RESET} ${paint[level]}${level.padEnd(7)}${RESET} ${DIM}[${scope}]${RESET} ${msg}`;
  const stream = level === 'error' || level === 'warn' ? process.stderr : process.stdout;
  stream.write(line + '\n');
  if (extra !== undefined) {
    stream.write(`${DIM}        ${typeof extra === 'string' ? extra : JSON.stringify(extra)}${RESET}\n`);
  }
}

export function logger(scope: string) {
  return {
    debug: (m: string, e?: unknown) => emit('debug', scope, m, e),
    info: (m: string, e?: unknown) => emit('info', scope, m, e),
    warn: (m: string, e?: unknown) => emit('warn', scope, m, e),
    error: (m: string, e?: unknown) => emit('error', scope, m, e),
    success: (m: string, e?: unknown) => emit('success', scope, m, e),
  };
}
export type Logger = ReturnType<typeof logger>;
