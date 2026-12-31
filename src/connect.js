// Registers C1's MCP server with the Claude apps of this user: Claude Code through its own command, the desktop app
// through its settings file.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const NAME = 'c1-browser';
const CLI = path.join(import.meta.dirname, 'cli.js');

// On Windows `claude` is a batch file, which only runs through the command prompt.
function claude(args) {
  const line = ['claude', ...args].map((a) => (/[\s&()^|<>]/.test(a) ? `"${a}"` : a)).join(' ');
  return process.platform === 'win32'
    ? spawnSync('cmd.exe', ['/d', '/s', '/c', `"${line}"`], { windowsVerbatimArguments: true, encoding: 'utf8' })
    : spawnSync('claude', args, { encoding: 'utf8' });
}
const serverArgs = (data) => [CLI, 'mcp', ...(data ? ['--data', path.resolve(data)] : [])];

function code(data) {
  if (claude(['--version']).status !== 0) return false;
  claude(['mcp', 'remove', '--scope', 'user', NAME]); // From an earlier time, perhaps out of another folder.
  const { status, stderr } = claude([
    'mcp',
    'add',
    '--scope',
    'user',
    NAME,
    '--',
    process.execPath,
    ...serverArgs(data),
  ]);
  if (status !== 0) throw new Error(`Claude Code did not take it: ${stderr.trim()}`);
  return true;
}

// Changes only our own entry. A file that cannot be read is left alone: it holds the person's other servers.
export function changeDesktop(folder, server) {
  if (!folder || !fs.existsSync(folder)) return false;
  const file = path.join(folder, 'claude_desktop_config.json');
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '{}';
  let all;
  try {
    all = JSON.parse(text.trim() || '{}');
  } catch {
    throw new Error(`${file} is not valid JSON, so it was not changed`);
  }
  const { [NAME]: before, ...others } = all.mcpServers ?? {};
  if (!server && !before) return false;
  fs.writeFileSync(
    `${file}.new`,
    JSON.stringify({ ...all, mcpServers: { ...others, ...(server && { [NAME]: server }) } }, null, 2),
  );
  fs.renameSync(`${file}.new`, file);
  return true;
}
const desktopFolder = () => process.env.APPDATA && path.join(process.env.APPDATA, 'Claude');

export function connect({ data }) {
  const apps = [
    code(data) && 'Claude Code has C1 in every new conversation. Type /mcp there to see it.',
    changeDesktop(desktopFolder(), { command: process.execPath, args: serverArgs(data) }) &&
      'The Claude desktop app has C1 after you close it completely and open it again.',
  ].filter(Boolean);
  if (!apps.length)
    throw new Error(
      'No Claude app was found. Install Claude Code, or give another MCP client this command: node src/cli.js mcp',
    );
  return [...apps, 'What it may do is set in C1 under Agents. Begin with: "start with C1".'].join('\n');
}
// Which apps have it now. `ok` is false when none has.
export function connected() {
  const file = path.join(desktopFolder() ?? '', 'claude_desktop_config.json');
  let desktop = false;
  try {
    desktop = !!JSON.parse(fs.readFileSync(file, 'utf8')).mcpServers?.[NAME];
  } catch {}
  const apps = [claude(['mcp', 'get', NAME]).status === 0 && 'Claude Code', desktop && 'the Claude desktop app'].filter(
    Boolean,
  );
  return {
    ok: apps.length > 0,
    text: apps.length ? `Connected to ${apps.join(' and ')}.` : 'Not connected to a Claude app.',
  };
}
// The answer comes from asking after the removal. Each app that still has C1 is named with its reason.
export function disconnect() {
  const { status, stderr } = claude(['mcp', 'remove', '--scope', 'user', NAME]);
  const still = [];
  if (claude(['mcp', 'get', NAME]).status === 0) {
    const elsewhere = `it is registered for a project too. "claude mcp remove ${NAME}" in the folder of that project removes it`;
    still.push(`Claude Code still has C1: ${status === 0 ? elsewhere : stderr.trim() || 'it gave no reason'}`);
  }
  let wasInDesktop = false;
  try {
    wasInDesktop = changeDesktop(desktopFolder(), null);
  } catch (e) {
    still.push(`The Claude desktop app can still have C1: ${e.message}`);
  }
  if (still.length) throw new Error(still.join('\n'));
  return status === 0 || wasInDesktop ? 'C1 was removed from your Claude apps.' : 'No Claude app had C1.';
}
