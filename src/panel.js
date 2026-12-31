// The panels a chat can show, each as one page that needs nothing else (MCP Apps, io.modelcontextprotocol/ui).
import fs from 'node:fs';
import path from 'node:path';

export const APPS = 'io.modelcontextprotocol/ui';
export const PANEL = 'ui://c1-browser/site';
const TYPE = 'text/html;profile=mcp-app';

const part = (name) => fs.readFileSync(path.join(import.meta.dirname, 'panel', name), 'utf8');
// One page out of many files: they all become one script, so what they import from each other is there already.
const SCRIPTS = ['parts.js', 'chat.js', 'site.js', 'request.js', 'compare.js', 'aim.js', 'start.js'];
const joined = () =>
  SCRIPTS.map(part)
    .join('\n')
    .replace(/^import .*$/gm, '')
    .replace(/^export /gm, '');
export const panelHtml = () =>
  part('panel.html')
    .replace('/* panel.css */', () => part('panel.css'))
    .replace('/* panel.js */', joined);

const about = {
  uri: PANEL,
  name: 'site',
  title: 'C1',
  description: 'What a page does, one request, two recordings, or what is about to be pressed, as a panel',
  mimeType: TYPE,
};
export const panels = () => [about];
export function readPanel(uri) {
  if (uri !== PANEL) throw Object.assign(new Error(`There is no resource ${uri}`), { code: -32602 });
  // Nothing is loaded from anywhere, so the chat can shut every door.
  return [
    {
      ...about,
      text: panelHtml(),
      _meta: { ui: { csp: { connectDomains: [], resourceDomains: [] }, prefersBorder: true } },
    },
  ];
}
