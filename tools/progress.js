#!/usr/bin/env node
// Draws progress.html from PLAN.md. With --watch it redraws every 30 seconds and the open page reloads itself.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = path.join(import.meta.dirname, '..');
const STATE = { x: 'done', '~': 'started', ' ': 'todo', '?': 'decide' };
const LANGUAGES = ['C++', 'Torque', 'Rust', 'JavaScript', 'TypeScript', 'Setup'];

export function parsePlan(text) {
  const plan = { milestones: [], areas: [], decisions: [] };
  let section = '';
  text.split(/\r?\n/).forEach((line, i) => {
    const fail = (why) => {
      throw new Error(`PLAN.md line ${i + 1}: ${why}`);
    };
    if (line.startsWith('## ')) section = line.slice(3).trim();
    else if (!section || !line.startsWith('- ')) return;
    else if (section === 'Decisions') {
      const m = /^- \[([x?])\] (.+)$/.exec(line),
        [topic, pull, outcome] = (m?.[2] ?? '').split('|').map((s) => s.trim());
      if (!outcome) fail('expected - [x or ?] Topic | the contradiction | the outcome');
      plan.decisions.push({ topic, pull, outcome, open: m[1] === '?' });
    } else if (section === 'Milestones') {
      const [id, name, gate] = line
        .slice(2)
        .split('|')
        .map((s) => s.trim());
      if (!gate) fail('a milestone needs id | name | gate');
      plan.milestones.push({ id, name, gate });
    } else {
      const m = /^- \[(.)\] (.+)$/.exec(line),
        [name, milestone, size, language, detail] = (m?.[2] ?? '').split('|').map((s) => s.trim());
      if (!m || !Object.hasOwn(STATE, m[1]) || !detail)
        fail('expected - [state] Name | milestone | size | language | detail');
      if (!plan.milestones.some((x) => x.id === milestone)) fail(`unknown milestone ${milestone}`);
      if (!/^[1-8]$/.test(size)) fail('size must be 1 to 8');
      const languages = language.split(',').map((x) => x.trim()),
        unknown = languages.find((x) => !LANGUAGES.includes(x));
      if (unknown !== undefined) fail(`unknown language "${unknown}"; use ${LANGUAGES.join(', ')}`);
      let area = plan.areas.find((a) => a.name === section);
      if (!area) plan.areas.push((area = { name: section, items: [] }));
      area.items.push({ name, milestone, size: Number(size), languages, detail, state: STATE[m[1]] });
    }
  });
  return plan;
}

function buildSteps() {
  const src = path.join(process.env.C1_SRC ?? 'C:/src/c1', 'src');
  try {
    const out = execFileSync(
      path.join(src, 'third_party/siso/cipd/siso.exe'),
      ['ps', '-C', path.join(src, 'out/Component'), '-n', '1'],
      { encoding: 'utf8', timeout: 8000, stdio: ['ignore', 'pipe', 'ignore'] },
    );
    const m = /\[(\d+)\/(\d+)/.exec(out);
    return m && { done: Number(m[1]), total: Number(m[2]) };
  } catch {
    return null;
  } // no build running
}

export function render(plan, { build, watch, now = Date.now() } = {}) {
  const page = fs.readFileSync(path.join(import.meta.dirname, 'progress.template.html'), 'utf8');
  const data = JSON.stringify({ ...plan, languages: LANGUAGES, build, drawn: now }).replaceAll('<', '\\u003c');
  return page
    .replace('<!--refresh-->', watch ? '<meta http-equiv="refresh" content="30">' : '')
    .replace('/*data*/null', () => data);
}

if (import.meta.main) {
  const watch = process.argv.includes('--watch');
  const draw = () => {
    const plan = parsePlan(fs.readFileSync(path.join(ROOT, 'PLAN.md'), 'utf8')),
      all = plan.areas.flatMap((a) => a.items);
    fs.writeFileSync(path.join(ROOT, 'progress.html'), render(plan, { build: buildSteps(), watch }));
    console.log(`progress.html: ${all.filter((i) => i.state === 'done').length} of ${all.length} features work`);
  };
  draw();
  if (watch)
    setInterval(() => {
      try {
        draw();
      } catch (e) {
        console.error(e.message);
      }
    }, 30000);
}
