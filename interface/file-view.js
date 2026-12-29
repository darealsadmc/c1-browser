// A file as what it is: a picture, a font as its letters, a sound as its outline, a module as its sections. The rules
// of this page let no address of a file be loaded, so everything is made from the bytes.
import { whyNotDrawn } from './file-kind.js';
import { measuredCharacters } from './font-characters.js';
import { bytes as sizeOf, count, el, plural } from './format.js';
import { outlineOf } from './wave.js';

const PARTS = 600;
const LONGEST = 240; // Seconds of a sound that is unpacked: 80 MB
const OTHERS = 240; // Characters of a font besides the common ones
const COMMON = ['ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz', '0123456789 .,:;!?&@#%()[]{}<>+-*/="\'$'];
const SVG = 'http://www.w3.org/2000/svg';

/** Draws a picture, or throws an error that says why not. */
export async function drawPicture(canvas, data, file) {
  const reason = whyNotDrawn(file);
  if (reason) throw new Error(reason);
  let image;
  try {
    image = await createImageBitmap(new Blob([data], { type: file.type }));
  } catch {
    throw new Error(`cut, or a ${file.format} this browser cannot draw`);
  }
  canvas.width = image.width;
  canvas.height = image.height;
  canvas.getContext('2d').drawImage(image, 0, 0);
  image.close();
}

// It fits into its pane, and a click shows every pixel of it.
function pictureNodes({ bytes, file }, say) {
  const canvas = el('canvas', { class: 'picture', hidden: true });
  const refuse = (e) => {
    canvas.remove();
    say(e.message);
  };
  const saySize = () => {
    const share = canvas.clientWidth / canvas.width;
    const isWhole = canvas.classList.contains('actual');
    if (canvas.clientWidth) say(share < 0.995 || isWhole ? `${Number((share * 100).toPrecision(2))} %` : undefined);
    canvas.classList.toggle('turns', share < 0.995 || isWhole);
  };
  const show = () => {
    canvas.hidden = false;
    new ResizeObserver(saySize).observe(canvas);
  };
  canvas.onclick = () => {
    canvas.classList.toggle('actual', canvas.clientWidth < canvas.width);
    saySize();
  };
  drawPicture(canvas, bytes, file).then(show, refuse);
  return [canvas];
}

// The browser keeps a font for as long as the page is open, so the last one goes when the next one comes.
let shown;
let fonts = 0;
function linesOf(characters) {
  const own = new Set(characters);
  const inFont = (text) => [...text].filter((c) => own.has(c.codePointAt(0))).join('');
  const common = new Set(COMMON.join('').split(''));
  const others = characters.filter((c) => c > 32 && !common.has(String.fromCodePoint(c)));
  const lines = [...COMMON.map(inFont), String.fromCodePoint(...others.slice(0, OTHERS))];
  return { lines: lines.filter((line) => line.trim()), left: Math.max(0, others.length - OTHERS) };
}
async function drawFont(box, { bytes, file, font }) {
  const name = `c1 shown ${++fonts}`;
  const face = new FontFace(name, bytes);
  try {
    await face.load();
  } catch {
    return `cut, or a ${file.format} this browser cannot load`;
  }
  if (shown) document.fonts.delete(shown);
  shown = face;
  document.fonts.add(face);
  const characters = font.characters ?? (await measuredCharacters(name));
  const { lines, left } = linesOf(characters);
  box.style.fontFamily = `"${name}"`;
  box.append(...lines.map((line) => el('p', {}, line)));
  return [
    font.family,
    font.glyphs && plural(font.glyphs, 'glyph'),
    plural(characters.length, 'character'),
    left > 0 && `${count(left)} not shown`,
  ]
    .filter(Boolean)
    .join('  ');
}
function fontNodes(body, say) {
  const box = el('div', { class: 'letters' });
  drawFont(box, body).then(say);
  return [box];
}

// One shape: along the highest values, and back along the lowest.
function outline({ low, high }) {
  const node = document.createElementNS(SVG, 'svg');
  const path = document.createElementNS(SVG, 'path');
  const y = (value) => (-Math.max(-1, Math.min(1, value))).toFixed(3);
  const there = Array.from(high, (value, n) => `${n} ${y(value)}`);
  const back = Array.from(low, (value, n) => `${n} ${y(value)}`).reverse();
  path.setAttribute('d', `M${[...there, ...back].join('L')}Z`);
  node.setAttribute('viewBox', `0 -1 ${Math.max(1, high.length - 1)} 2`);
  node.setAttribute('preserveAspectRatio', 'none');
  node.setAttribute('class', 'wave');
  node.setAttribute('role', 'img');
  node.setAttribute('aria-label', 'Outline of the first channel');
  node.append(path);
  return node;
}
const sayTime = (seconds) => (seconds < 60 ? `${seconds.toFixed(2)} s` : `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')} min`); // prettier-ignore
const saySound = ({ seconds, rate, channels, bits }) =>
  [sayTime(seconds), rate && `${rate.toLocaleString('en')} Hz`, channels && `${channels} ch`, bits && `${bits} bit`].filter(Boolean).join('  '); // prettier-ignore

function soundNodes({ bytes, file, wave, sound }, say) {
  const about = wave ?? sound;
  if (!about) say(`the length of this ${file.format} cannot be read`);
  else if (wave) say(`${saySound(wave)}${wave.low ? '' : '  packed samples'}`);
  if (wave) return wave.low ? [el('div', {}, outline(wave))] : [];
  if (!sound) return [];
  if (sound.seconds > LONGEST) {
    say(`${saySound(sound)}  longer than ${LONGEST} s, not unpacked`);
    return [];
  }
  const box = el('div');
  say(saySound(sound));
  // Unpacks a copy: the browser takes the bytes away from whoever gave them.
  new OfflineAudioContext(1, 1, sound.rate >= 8000 ? sound.rate : 48_000).decodeAudioData(bytes.slice().buffer).then(
    (whole) => {
      const values = whole.getChannelData(0);
      box.append(outline(outlineOf((n) => values[n], values.length, PARTS)));
    },
    () => say(`${saySound(sound)}  cut, or a ${file.format} this browser cannot unpack`),
  );
  return [box];
}

const hex = (n) => `0x${n.toString(16)}`;
function sectionNodes({ sections: { rows, problems } }, say) {
  say(plural(rows.length, 'section'));
  const cells = (tag, list) => el('tr', {}, ...list.map((text, n) => el(tag, { class: n === 1 || n === 2 ? 'num' : undefined }, text))); // prettier-ignore
  const holds = ({ own, count: n, of }) => own ?? (n === undefined ? '' : plural(n, of));
  const table = el('table', { class: 'sections' },
    el('thead', {}, cells('th', ['Section', 'Offset', 'Size', 'Holds'])),
    el('tbody', {}, ...rows.map((s) => cells('td', [s.name, hex(s.at), sizeOf(s.size), holds(s)])))); // prettier-ignore
  return [...problems.map((text) => el('p', { class: 'bad' }, text)), ...(rows.length ? [table] : [])];
}

const FORMS = { Picture: pictureNodes, Font: fontNodes, Sound: soundNodes, Sections: sectionNodes };
/** Whether a form of src/body-forms.js is one of a file. */
export const isOfFile = (form) => form in FORMS;
/** The nodes of a body in such a form. say(text) is told what the bytes say, or why nothing is there. */
export const fileNodes = (body, say) => FORMS[body.as](body, say);
