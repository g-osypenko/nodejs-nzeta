/**
 * `npm run local` — the whole product on localhost with one command, for day-to-day development:
 *   1. Postgres in docker compose (port 55432) + pending migrations;
 *   2. the API with auto-reload (tsx watch) on :3000;
 *   3. the site with hot reload (Vite) on :5173, which proxies /api to the API.
 * Logs are printed readably, and every sign-in email (MAILER=console) is shown as a box with the
 * code and the link. Ctrl+C stops everything (the database keeps running: `npm run db:down`).
 * `npm run local -- --mail` sends real letters through Brevo (MAILER=brevo, settings from .env,
 * docs/product/mail.md) with random codes instead of the fixed test code.
 * `npm run local -- --paygate` takes real PayGate payments (PAYMENTS_PROVIDER=paygate, settings from
 * .env) and runs the Cloudflare Tunnel that lets PayGate's callback reach this machine
 * (CLOUDFLARE_TUNNEL_TOKEN, docs/product/payments.md). Both flags may be combined.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseEnv } from 'node:util';

const ROOT = process.cwd();
const SITE = 'http://localhost:5173';
const API = 'http://127.0.0.1:3000';
const REAL_MAIL = process.argv.includes('--mail');
const PAYGATE = process.argv.includes('--paygate');
/** winget installs cloudflared here; the PATH of an already open terminal does not have it yet. */
const CLOUDFLARED_DEFAULT = 'C:\\Program Files (x86)\\cloudflared\\cloudflared.exe';

const color = {
  dim: (s: string): string => `\x1b[2m${s}\x1b[0m`,
  bold: (s: string): string => `\x1b[1m${s}\x1b[0m`,
  red: (s: string): string => `\x1b[31m${s}\x1b[0m`,
  yellow: (s: string): string => `\x1b[33m${s}\x1b[0m`,
  green: (s: string): string => `\x1b[32m${s}\x1b[0m`,
  cyan: (s: string): string => `\x1b[36m${s}\x1b[0m`,
  magenta: (s: string): string => `\x1b[35m${s}\x1b[0m`,
};

function say(msg: string): void {
  process.stdout.write(`${color.bold('[local]')} ${msg}\n`);
}

/** Runs a step to completion with its output visible; stops the script if it fails. */
function step(title: string, cmd: string, args: string[]): void {
  say(title);
  const res = spawnSync(cmd, args, { cwd: ROOT, stdio: 'inherit' });
  if (res.status !== 0) {
    say(color.red(`не вдалося: ${title}. Чи запущений Docker Desktop?`));
    process.exit(1);
  }
}

const HIDDEN = new Set(['level', 'time', 'pid', 'hostname', 'msg', 'reqId', 'processId']);
const LEVELS: Record<number, (s: string) => string> = {
  20: (s) => color.dim(s),
  30: (s) => s,
  40: (s) => color.yellow(s),
  50: (s) => color.red(s),
  60: (s) => color.red(color.bold(s)),
};

function mailBox(line: Record<string, unknown>): string {
  const rows = [
    `📬 Лист для ${String(line['mailTo'])}`,
    `   код:       ${color.bold(String(line['code']))}`,
    `   посилання: ${String(line['link'])}`,
  ];
  const bar = color.magenta('─'.repeat(72));
  return `${bar}\n${rows.join('\n')}\n${bar}`;
}

/** One pino JSON line → one readable line (or the mail box for a sign-in email). */
function pretty(raw: string): string {
  let line: Record<string, unknown>;
  try {
    line = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return raw;
  }
  if (typeof line['code'] === 'string' && typeof line['mailTo'] === 'string') return mailBox(line);
  const time = new Date(Number(line['time'])).toLocaleTimeString('uk-UA');
  const paint = LEVELS[Number(line['level'])] ?? ((s: string): string => s);
  if (line['msg'] === 'request completed') {
    const status = Number(line['statusCode']);
    const statusText = status >= 500 ? color.red : status >= 400 ? color.yellow : color.green;
    return `${color.dim(time)} ${String(line['method'])} ${String(line['route'])} → ${statusText(
      String(status),
    )} ${color.dim(`${String(line['durationMs'])} мс, SQL: ${String(line['dbQueries'])}`)}`;
  }
  const extra = Object.entries(line)
    .filter(([k]) => !HIDDEN.has(k))
    .map(([k, v]) => `${k}=${typeof v === 'string' ? v : JSON.stringify(v)}`)
    .join(' ');
  return `${color.dim(time)} ${paint(String(line['msg']))}${extra ? ` ${color.dim(extra)}` : ''}`;
}

function pipe(child: ChildProcess, label: string, transform: (s: string) => string): void {
  for (const stream of [child.stdout, child.stderr]) {
    let buffer = '';
    stream?.on('data', (chunk: Buffer) => {
      buffer += chunk.toString();
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const l of lines) {
        const out = l.trim() === '' ? '' : transform(l.trimEnd());
        if (out !== '') process.stdout.write(`${label} ${out}\n`);
      }
    });
  }
}

function main(): void {
  step('Postgres (docker compose, порт 55432)…', 'docker', ['compose', 'up', '-d', '--wait', 'db']);
  step('міграції…', process.execPath, [
    join(ROOT, 'node_modules/tsx/dist/cli.mjs'),
    'src/shared/db/migrate.ts',
  ]);

  // Development settings win over .env: dotenv never overrides variables that are already set.
  const api = spawn(
    process.execPath,
    [join(ROOT, 'node_modules/tsx/dist/cli.mjs'), 'watch', '--conditions=source', 'src/index.ts'],
    {
      cwd: ROOT,
      env: {
        ...process.env,
        DATA_SOURCE: 'postgres',
        // --mail: real letters (Brevo) with random codes; otherwise the letter is a box in the log
        // and every sign-in on localhost takes the test code 1111-1111.
        ...(REAL_MAIL
          ? { MAILER: 'brevo' }
          : {
              MAILER: 'console',
              DEV_LOGIN_CODE: process.env['DEV_LOGIN_CODE'] ?? '11111111',
            }),
        COOKIE_SECURE: 'false',
        APP_BASE_URL: SITE,
        DEBUG_HEADERS: 'true',
        ...(PAYGATE ? { PAYMENTS_PROVIDER: 'paygate' } : {}),
        LOG_LEVEL: process.env['LOG_LEVEL'] ?? 'info',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  pipe(api, color.cyan('[api]'), pretty);

  const web = spawn(process.execPath, [join(ROOT, 'web/node_modules/vite/bin/vite.js')], {
    cwd: join(ROOT, 'web'),
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  pipe(web, color.green('[web]'), (s) => s);
  const children: [ChildProcess, string][] = [
    [api, 'API'],
    [web, 'сайт'],
  ];
  if (PAYGATE) children.push([startTunnel(), 'тунель']);

  say(
    `сайт:   ${color.bold(SITE)}   ` +
      (REAL_MAIL
        ? '(вхід — код із листа, лист надсилає Brevo на справжню пошту)'
        : "(вхід — код із листа, лист з'явиться тут, у терміналі)"),
  );
  say(`API:    ${API}   ·   БД: postgres://lch:lch_dev_password@127.0.0.1:55432/lch_lab2`);
  say(
    color.dim(
      'Ctrl+C — зупинити. Оплатити замовлення без провайдера: npm run dev:pay -- <orderId>',
    ),
  );

  // On Windows kill() stops only the direct child; tsx watch and Vite would keep their servers
  // (and ports 3000/5173) alive. taskkill /T takes the whole process tree.
  const kill = (child: ChildProcess): void => {
    if (child.pid === undefined || child.exitCode !== null) return;
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      child.kill();
    }
  };
  const stop = (): void => {
    for (const [child] of children) kill(child);
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  process.once('SIGHUP', stop); // the terminal window was closed
  process.once('exit', stop);
  let alive = children.length;
  for (const [child, name] of children) {
    child.once('exit', (code) => {
      alive -= 1;
      if (code !== 0 && code !== null) say(color.red(`${name} зупинився з кодом ${code}`));
      if (alive === 0) process.exit(0);
      stop();
    });
  }
}

/**
 * Cloudflare Tunnel for PayGate's callback. The token is read from .env and handed over in the
 * environment (TUNNEL_TOKEN), not on the command line where other processes could see it. What the
 * tunnel lets through is configured in Cloudflare: only the callback path (payments.md).
 */
function startTunnel(): ChildProcess {
  const env = existsSync(join(ROOT, '.env'))
    ? parseEnv(readFileSync(join(ROOT, '.env'), 'utf8'))
    : {};
  const token = process.env['CLOUDFLARE_TUNNEL_TOKEN'] ?? env['CLOUDFLARE_TUNNEL_TOKEN'];
  if (token === undefined || token === '') {
    say(color.red('--paygate: у .env немає CLOUDFLARE_TUNNEL_TOKEN (docs/product/payments.md)'));
    process.exit(1);
  }
  const exe =
    process.env['CLOUDFLARED'] ??
    (existsSync(CLOUDFLARED_DEFAULT) ? CLOUDFLARED_DEFAULT : 'cloudflared');
  const tunnel = spawn(exe, ['tunnel', '--no-autoupdate', 'run'], {
    cwd: ROOT,
    env: { ...process.env, TUNNEL_TOKEN: token },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  tunnel.once('error', (err) => {
    say(
      color.red(
        `cloudflared не запустився (${err.message}): winget install Cloudflare.cloudflared`,
      ),
    );
  });
  // cloudflared is chatty: only connections and errors are shown.
  pipe(tunnel, color.magenta('[tunnel]'), (s) =>
    /Registered tunnel connection|ERR|error/i.test(s) ? s : '',
  );
  return tunnel;
}

main();
