// A conversation with an agent beside the page, on the Claude Code that the person has installed and signed in to. C1
// starts that program and reads what it says, line by line; it never sees a key or a login. Used by `c1 chat`.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { HOW_TO_POINT, pointsIn } from './points.js';

const SERVER = 'c1';
const CLI = path.join(import.meta.dirname, 'cli.js');
const LONGEST = 100_000; // Letters of one question
const isWindows = process.platform === 'win32';

/** What the agent may do: `read` only looks, `act` also uses the browser and writes down what it found. */
export const RIGHTS = ['read', 'act'];

/**
 * The arguments for Claude Code. It gets C1's tools and nothing else: no files, no commands, no servers, hooks or
 * settings of the person's own. Without somebody to ask, whatever is not allowed here is refused. The texts are in
 * files, because on Windows the program can be a batch file, which breaks quotes in its arguments.
 */
export function argumentsFor({ servers, words, tools, hidden = [], session }) {
  const named = (list) => list.map((tool) => `mcp__${SERVER}__${tool}`).join();
  return [
    ...['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'],
    ...['--include-partial-messages', '--restricted', '--strict-mcp-config', '--mcp-config', servers],
    ...['--append-system-prompt-file', words, '--permission-mode', 'dontAsk', '--permission-prompts', 'none'],
    ...['--disable-slash-commands', '--no-chrome', '--allowedTools', named(tools)],
    ...(hidden.length ? ['--disallowedTools', named(hidden)] : []),
    ...(session ? ['--resume', session] : []),
    '--tools=',
  ];
}

const shown = (input) => JSON.stringify(input ?? {}).slice(1, -1).slice(0, 300); // prettier-ignore
const numberOr = (x) => (Number.isFinite(x) ? x : undefined);

const nameOf = (tool) => String(tool).replace(`mcp__${SERVER}__`, '');

const HEARD = {
  system(m) {
    if (m.subtype === 'api_retry') return [{ is: 'waits', why: String(m.error) }];
    if (m.subtype !== 'init') return [];
    const server = m.mcp_servers?.find((s) => s.name === SERVER);
    const isThere = server && !['failed', 'needs-auth', 'disabled'].includes(server.status);
    return isThere ? [{ is: 'ready', model: m.model }] : [{ is: 'failed', why: 'The tools of C1 did not start' }];
  },
  stream_event: ({ event }) => (event?.delta?.type === 'text_delta' ? [{ is: 'part', text: event.delta.text }] : []),
  assistant: (m) =>
    (m.message?.content ?? []).flatMap((block) => {
      if (block.type === 'text') return [{ is: 'said', pieces: pointsIn(block.text) }];
      return block.type === 'tool_use' ? [{ is: 'asks', tool: nameOf(block.name), about: shown(block.input) }] : [];
    }),
  result(m) {
    const cost = numberOr(m.total_cost_usd);
    if (m.is_error) return [{ is: 'failed', why: String(m.result ?? m.errors?.join('; ') ?? m.subtype), cost }];
    const refused = [...new Set((m.permission_denials ?? []).map((d) => nameOf(d.tool_name)))];
    return [{ is: 'done', cost, ms: numberOr(m.duration_ms), ...(refused.length && { refused }) }];
  },
};
/** Turns one message of Claude Code into what the page shows; [] for what it need not know. */
export function heard(m) {
  return m.parent_tool_use_id || !Object.hasOwn(HEARD, m.type) ? [] : HEARD[m.type](m);
}

// Ends the program with everything it started, by its own number.
function end(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  if (isWindows) spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true });
  else child.kill('SIGTERM');
}

/**
 * One conversation. `tell(line)` gets { is: ready | part | said | asks | waits | done | stopped | failed, … }.
 * `tools` is { read, write }: the names of the tools that only look and of those that change something.
 */
export class Chat {
  #child;
  #session;
  #isBusy = false;
  #errors = '';
  /** `folder` is for its files, `data` is the store its tools read. */
  constructor({ folder, data, tools, right = 'read', tell, program = 'claude' }) {
    if (!RIGHTS.includes(right)) throw new Error(`The rights are ${RIGHTS.join(' or ')}`);
    this.tell = tell;
    this.program = program;
    // An empty folder of its own, so that no CLAUDE.md of another project gets in.
    this.folder = path.join(folder, 'chat');
    fs.mkdirSync(this.folder, { recursive: true });
    const files = { servers: path.join(folder, 'chat-servers.json'), words: path.join(folder, 'chat-words.txt') };
    const server = { type: 'stdio', command: process.execPath, args: [CLI, 'mcp', '--data', data] };
    fs.writeFileSync(files.servers, JSON.stringify({ mcpServers: { [SERVER]: server } }));
    fs.writeFileSync(files.words, `You talk to a person who looks at a recording in C1. ${HOW_TO_POINT}`);
    const mayAct = right === 'act';
    this.setup = {
      ...files,
      tools: mayAct ? [...tools.read, ...tools.write] : tools.read,
      hidden: mayAct ? [] : tools.write,
    };
  }

  #start() {
    const args = argumentsFor({ ...this.setup, session: this.#session });
    const options = { cwd: this.folder, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] };
    const line = [this.program, ...args].map((a) => `"${a}"`).join(' ');
    const child = isWindows
      ? spawn('cmd.exe', ['/d', '/s', '/c', `"${line}"`], { ...options, windowsVerbatimArguments: true })
      : spawn(this.program, args, options);
    this.#child = child;
    this.#errors = '';
    child.stderr.on('data', (bytes) => (this.#errors = `${this.#errors}${bytes}`.slice(-2000)));
    child.stdin.on('error', () => {}); // It has ended; `close` says why.
    child.on('error', (e) => this.#over(child, e.message));
    child.on('close', () => this.#over(child, this.#errors.trim() || 'Claude Code ended'));
    createInterface({ input: child.stdout }).on('line', (text) => this.#line(child, text));
  }
  #line(child, text) {
    if (child !== this.#child) return; // The end of one that was stopped
    let message;
    try {
      message = JSON.parse(text);
    } catch {
      return; // Something else printed into it
    }
    if (typeof message.session_id === 'string') this.#session = message.session_id;
    for (const line of heard(message)) this.tell(line);
    if (message.type === 'result') this.#isBusy = false;
  }
  #over(child, why) {
    if (child !== this.#child) return;
    this.#child = undefined;
    if (this.#isBusy) this.tell({ is: 'failed', why });
    this.#isBusy = false;
  }

  ask(text) {
    if (typeof text !== 'string' || !text.trim()) throw new Error('Nothing was asked');
    if (text.length > LONGEST) throw new Error(`A question takes up to ${LONGEST} letters`);
    if (this.#isBusy) throw new Error('It is still answering; stop it first');
    if (!this.#child) this.#start();
    this.#isBusy = true;
    const message = { type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null };
    this.#child.stdin.write(`${JSON.stringify(message)}\n`);
  }
  /** Ends the answer. The next question goes on with the same conversation. */
  stop() {
    const child = this.#child;
    if (!child || !this.#isBusy) return;
    this.#child = undefined;
    this.#isBusy = false;
    end(child);
    this.tell({ is: 'stopped' });
  }
  close() {
    const child = this.#child;
    this.#child = undefined;
    if (child) end(child);
  }
}

/** `c1 chat`: lines { ask } and { stop: true } come in, lines of `tell` go out, until the input ends. */
export async function serveChat(options, { input = process.stdin, output = process.stdout } = {}) {
  const tell = (line) => output.write(`${JSON.stringify(line)}\n`);
  const chat = new Chat({ ...options, tell });
  try {
    for await (const text of createInterface({ input })) {
      try {
        const line = JSON.parse(text);
        if (line.stop) chat.stop();
        else chat.ask(line.ask);
      } catch (e) {
        tell({ is: 'refused', why: e.message });
      }
    }
  } finally {
    chat.close();
  }
}
