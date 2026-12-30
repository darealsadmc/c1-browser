// What the two halves of the MCP server both say: src/mcp.js, which answers, and src/mcp-front.js, which holds the
// connection while the first one computes.
import { json, RULE } from './untrusted.js';

export const STATELESS = '2026-07-28'; // Each request says its version; there is no beginning to agree on one.
export const META = 'io.modelcontextprotocol/';
export const ME = { name: 'c1-browser', title: 'C1 Browser', version: '0.1.0' };
/** The result of a request in the form its version wants. */
export const inVersion = (result, isStateless, more) =>
  isStateless ? { resultType: 'complete', ...more, ...result, _meta: { [`${META}serverInfo`]: ME } } : result;
/** What a tool answers. */
export const toolResult = (result) => ({ content: [{ type: 'text', text: json({ about: RULE, result }) }] });
