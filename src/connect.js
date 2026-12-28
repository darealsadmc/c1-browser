// Registers C1's MCP server with Claude Code, for every folder of this user. Uses Claude Code's own command, so its settings stay its own.
import { spawnSync } from 'node:child_process';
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

export function connect({ data }) {
  if (claude(['--version']).status !== 0) throw new Error('Claude Code was not found. Install it, or add this server to another MCP client: node src/cli.js mcp');
  claude(['mcp', 'remove', '--scope', 'user', NAME]); // From an earlier time, perhaps out of another folder.
  const { status, stderr } = claude(['mcp', 'add', '--scope', 'user', NAME, '--', process.execPath, CLI, 'mcp', ...(data ? ['--data', path.resolve(data)] : [])]);
  if (status !== 0) throw new Error(`Claude Code did not take it: ${stderr.trim()}`);
  return 'Claude Code has C1 now, in every new conversation. What it may do is set in C1 under Agents.';
}
export function disconnect() {
  const { status } = claude(['mcp', 'remove', '--scope', 'user', NAME]);
  return status === 0 ? 'Claude Code no longer has C1.' : 'Claude Code did not have C1.';
}
