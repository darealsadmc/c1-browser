// Reads the text of a page the way a person sees it. Blink has already worked out sizes, colours and layers for
// drawing, and reports them to us; no script runs in the page. Text nobody could see is kept, but apart, with the
// reason.
import { codesOf } from './hidden-message.js';
import { clean } from './untrusted.js';

const STYLES = [
  'display',
  'opacity',
  'visibility',
  'position',
  'overflow-x',
  'overflow-y',
  'clip',
  'clip-path',
  'mask-image',
  'filter',
  'transform',
  'translate',
  'scale',
  'rotate',
  'perspective',
  'will-change',
  'contain',
  'background-color',
  'background-image',
  'background-clip',
  '-webkit-text-fill-color',
];
const TRANSPARENT = 0.1,
  CONTRAST = 1.25,
  SMALL = 5,
  SHOWN = 0.5,
  MOST = 5000,
  LONG = 20000;
const WHITE = [255, 255, 255],
  UNCHECKED = { why: 'inside a frame that could not be checked', back: WHITE };
const EVERYWHERE = [-1e7, -1e7, 2e7, 2e7],
  PICTURES = new Set(['IMG', 'VIDEO', 'CANVAS', 'SVG', 'OBJECT', 'EMBED']);
const SKIP = new Set(['SCRIPT', 'STYLE']),
  SPOKEN = new Set([
    'title',
    'alt',
    'aria-label',
    'aria-description',
    'aria-roledescription',
    'placeholder',
    'summary',
    'label',
  ]),
  MARKUP = /^(class|style|d|src|srcset|href|sizes|points|viewbox|transform|integrity|on.*)$/i;

const colour = (s) => {
  const m = /^rgba?\(([\d.]+), ([\d.]+), ([\d.]+)(?:, ([\d.]+))?\)$/.exec(s ?? '');
  return m && [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
};
const over = (top, back) => [0, 1, 2].map((i) => top[i] * top[3] + back[i] * (1 - top[3]));
const light = ([r, g, b]) => {
  const f = (v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
};
export function contrast(text, alpha, back) {
  const seen = text.slice(0, 3).map((v, i) => v * alpha + back[i] * (1 - alpha)),
    a = light(seen),
    b = light(back);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}
const overlap = ([x, y, w, h], [X, Y, W, H]) => {
  const a = Math.max(x, X),
    b = Math.max(y, Y);
  return [a, b, Math.max(0, Math.min(x + w, X + W) - a), Math.max(0, Math.min(y + h, Y + H) - b)];
};

// One document of a snapshot; `size` is the size of its window or frame.
function reader(doc, strings, size) {
  const S = (i) => (i < 0 ? '' : (strings[i] ?? '')),
    N = doc.nodes,
    L = doc.layout,
    at = new Map(L.nodeIndex.map((n, i) => [n, i]).reverse()),
    name = (n) => S(N.nodeName[n]).toUpperCase();
  const style = (i) => Object.fromEntries(STYLES.map((s, k) => [s, S(L.styles[i][k] ?? -1)])),
    styles = new Map(),
    styleOf = (n) => {
      if (!styles.has(n)) styles.set(n, at.has(n) ? style(at.get(n)) : null);
      return styles.get(n);
    };
  const html = N.nodeName.findIndex((_, n) => N.nodeType[n] === 1 && name(n) === 'HTML'),
    body = N.nodeName.findIndex((_, n) => name(n) === 'BODY' && N.parentIndex[n] === html);
  const view = [
    doc.scrollOffsetX ?? 0,
    doc.scrollOffsetY ?? 0,
    size?.[0] ?? doc.contentWidth,
    size?.[1] ?? doc.contentHeight,
  ];
  const stuck = (axis) => [html, body].some((n) => /hidden|clip/.test(styleOf(n)?.[`overflow-${axis}`] ?? '')),
    all = [
      0,
      0,
      stuck('x') ? view[0] + view[2] : Math.max(doc.contentWidth, view[2]),
      stuck('y') ? view[1] + view[3] : Math.max(doc.contentHeight, view[3]),
    ];

  // What the elements around a node do to it: how see-through it is, where it is cut off, and any reason it cannot be
  // seen.
  const states = new Map(),
    first = { opacity: 1, clips: [{ rect: all, stays: true }], moved: false };
  const state = (n) => {
    if (n < 0 || N.nodeType[n] === 9) return first;
    if (states.has(n)) return states.get(n);
    const up = state(N.parentIndex[n]),
      i = at.get(n);
    let s = up;
    // An element without a box of its own (display: contents) changes nothing for what is inside.
    if (N.nodeType[n] === 1 && i !== undefined) {
      const c = styleOf(n),
        b = L.bounds[i],
        faded = Number(/opacity\(([\d.]+)\)/.exec(c.filter)?.[1] ?? 1),
        moves =
          ['transform', 'translate', 'scale', 'rotate', 'perspective', 'filter'].some((k) => c[k] && c[k] !== 'none') ||
          /transform|filter|perspective/.test(c['will-change']) ||
          /paint|layout|strict|content/.test(c.contain),
        placed = c.position && c.position !== 'static';
      s = {
        opacity: up.opacity * (c.opacity === '' ? 1 : Number(c.opacity)) * faded,
        clips: up.clips,
        moved: up.moved || moves,
        why: up.why,
        scrolls: up.scrolls,
      };
      if (c.position === 'fixed' && !up.moved) s.clips = [{ rect: view, stays: true }];
      else if (c.position === 'absolute') s.clips = up.clips.filter((k) => k.stays);
      if (placed || moves) s.clips = s.clips.map((k) => ({ ...k, stays: true }));
      const cut = [c['overflow-x'], c['overflow-y']],
        root = n === html || n === body;
      if (!root && cut.some((o) => /auto|scroll/.test(o))) {
        // What is below or to the right in a scrolling box can be scrolled into view, if the box itself can be seen.
        // How far it has been scrolled is not known without a slow question, so what lies above or to the left is kept
        // apart.
        const part = visible(b, s.clips);
        if (b[2] < 8 || b[3] < 8) s.why ??= 'inside a box with no size';
        else if (part < SHOWN) s.why ??= 'inside a box that is cut off or outside the page';
        else {
          s.clips = [{ rect: [b[0], b[1], 1e7, 1e7], stays: true }];
          s.scrolls = true;
        }
      } else if (!root && cut.some((o) => /hidden|clip/.test(o)))
        s.clips = [
          ...s.clips,
          {
            rect: [
              cut[0] === 'visible' ? -1e7 : b[0],
              cut[1] === 'visible' ? -1e7 : b[1],
              cut[0] === 'visible' ? 2e7 : b[2],
              cut[1] === 'visible' ? 2e7 : b[3],
            ],
            stays: placed || moves,
          },
        ];
      if (c.clip && c.clip !== 'auto' && /absolute|fixed/.test(c.position)) {
        const [t, r, bottom, l] = c.clip.match(/-?[\d.]+px|auto/g) ?? [],
          px = (v, other) => (v === undefined || v === 'auto' ? other : parseFloat(v)),
          x = px(l, 0),
          y = px(t, 0);
        s.clips = [
          ...s.clips,
          { rect: [b[0] + x, b[1] + y, Math.max(0, px(r, b[2]) - x), Math.max(0, px(bottom, b[3]) - y)], stays: true },
        ];
      }
      if (c['clip-path'] && c['clip-path'] !== 'none') s.why ??= 'cut to a shape that cannot be checked';
      if (c['mask-image'] && c['mask-image'] !== 'none') s.why ??= 'behind a mask that cannot be checked';
    }
    states.set(n, s);
    return s;
  };
  const visible = (rect, clips) => {
    const area = rect[2] * rect[3];
    if (!(area > 0)) return 0;
    const r = clips.reduce((a, k) => overlap(a, k.rect), rect);
    return (r[2] * r[3]) / area;
  };
  // Everything painted with a colour or a picture, found by height, in the order it is painted.
  const rows = new Map(),
    wide = [],
    ROW = 200,
    rootColour = [html, body].find((n) => colour(styleOf(n)?.['background-color'])?.[3] > 0);
  L.nodeIndex.forEach((n, i) => {
    if (N.nodeType[n] !== 1) return;
    const c = styleOf(n),
      b = L.bounds[i],
      picture = PICTURES.has(name(n)),
      paint = colour(c['background-color']),
      image = c['background-image'] && c['background-image'] !== 'none';
    if (
      (n !== rootColour && (b[2] < 4 || b[3] < 4)) ||
      c.visibility !== 'visible' ||
      !(picture || image || paint?.[3] > 0)
    )
      return;
    const s = state(n);
    if (s.why) return;
    // The colour of the page itself has no edges. A fixed box over the whole window hides the rest of the page too; a
    // smaller one, such as a menu bar, can be scrolled away from and covers nothing for good.
    let r = n === rootColour ? EVERYWHERE : s.clips.reduce((a, k) => overlap(a, k.rect), b),
      fixed = false;
    if (!(r[2] * r[3])) return;
    for (let p = n; p >= 0 && !fixed; p = N.parentIndex[p]) fixed = /fixed|sticky/.test(styleOf(p)?.position ?? '');
    const whole = fixed && r[2] * r[3] >= 0.95 * view[2] * view[3];
    if (whole) r = EVERYWHERE;
    // A gradient names its colours, so text on it can be checked against each of them.
    const stops =
      image &&
      /^(?:repeating-)?(?:linear|radial|conic)-gradient\([^]*\)$/.test(c['background-image']) &&
      !/url\(/.test(c['background-image'])
        ? (c['background-image'].match(/rgba?\([^)]*\)/g) ?? [])
            .map(colour)
            .filter(Boolean)
            .map((k) => [...k.slice(0, 3), k[3] * s.opacity])
        : [];
    const item = {
      n,
      stops,
      rect: r,
      order: L.paintOrders?.[i] ?? 0,
      picture: picture || (image && !stops.length),
      solid: name(n) === 'IMG' || name(n) === 'VIDEO' ? s.opacity > 0.97 : paint?.[3] * s.opacity > 0.97,
      paint: paint && [...paint.slice(0, 3), paint[3] * s.opacity],
      covers: !fixed || whole,
    };
    if (r === EVERYWHERE || r[3] > 20 * ROW) wide.push(item);
    else
      for (let k = Math.floor(r[1] / ROW); k <= Math.floor((r[1] + r[3]) / ROW); k++)
        if (rows.has(k)) rows.get(k).push(item);
        else rows.set(k, [item]);
  });
  const under = (rect) =>
    [...wide, ...(rows.get(Math.floor((rect[1] + rect[3] / 2) / ROW)) ?? [])].filter((c) => {
      const r = overlap(rect, c.rect);
      return r[2] * r[3] > 0.9 * rect[2] * rect[3];
    });
  const covered = (rect, order) => {
    const c = under(rect).find((c) => c.covers && c.solid && c.order > order);
    return c && (c.picture ? 'covered by a picture' : 'covered by something else');
  };
  // The colour behind a piece of text, and whether a picture is there, whose colours we do not know.
  function behind(n, rect, order, back) {
    const below = under(rect)
        .filter((c) => c.order < order || (c.order === order && c.n <= n))
        .sort((a, b) => a.order - b.order || a.n - b.n),
      from = below.findLastIndex((c) => c.paint?.[3] > 0.99);
    const backs = below.slice(Math.max(0, from)).reduce(
      (all, c) => {
        const painted = c.paint ? all.map((b) => over(c.paint, b)) : all;
        return c.stops.length
          ? c.stops
              .slice(0, 8)
              .flatMap((k) => painted.map((b) => over(k, b)))
              .slice(0, 64)
          : painted;
      },
      [back],
    );
    return { back: backs[0], backs, picture: below.slice(Math.max(0, from)).some((c) => c.picture) };
  }
  // Why a rectangle of an element cannot be seen, or undefined.
  function hides(n, rect, order) {
    const s = state(n),
      c = styleOf(n);
    if (s.why) return s.why;
    if (c && c.visibility && c.visibility !== 'visible') return 'visibility: hidden';
    if (s.opacity < TRANSPARENT) return 'transparent';
    if (!(rect[2] > 0 && rect[3] > 0)) return 'no size';
    if (visible(rect, s.clips) < SHOWN)
      return s.scrolls ? 'scrolled past, cut off or out of reach in its box' : 'cut off or outside the page';
    return covered(rect, order);
  }
  return { N, L, S, at, name, state, styleOf, hides, behind };
}

// `frames` holds the documents of iframes that run in another process: [{ documents, strings, owner }], `owner` being
// the iframe element in an earlier one, as `<its key>:<backend node id>`; the main document has key 0. Ids repeat
// between processes. A frame whose element is not known counts as hidden. `size` is the width and height of the window.
export function readSnapshot(main, frames = [], size) {
  const out = {
      frames: [],
      visible: [],
      hidden: [],
      comments: [],
      attributes: [],
      invisible_characters: 0,
      left_out: 0,
    },
    backend = new Map();
  const put = (list, item, most = MOST) => {
    if (list.length < most) list.push({ ...item, text: item.text.slice(0, LONG) });
    else out.left_out++;
  };
  for (const [k, snap] of [main, ...frames].entries()) {
    // For each document: why its frame cannot be seen, and the colour behind the frame.
    const around = new Map([[0, k ? (backend.get(snap.owner) ?? UNCHECKED) : { back: WHITE, size }]]);
    snap.documents.forEach((doc, index) => read(doc, snap, index, around));
  }
  function read(doc, snap, index, around) {
    const { N, L, S, at, name, state, styleOf, hides, behind } = reader(doc, snap.strings, around.get(index)?.size),
      frame = out.frames.length,
      { why: outside, back: base } = around.get(index) ?? UNCHECKED;
    out.frames.push({ url: S(doc.documentURL), title: S(doc.title), ...(outside && { why: outside }) });
    const inner = new Map(N.contentDocumentIndex?.index.map((n, i) => [n, N.contentDocumentIndex.value[i]]) ?? []),
      boxes = Map.groupBy(
        doc.textBoxes.layoutIndex.map((l, i) => i),
        (i) => doc.textBoxes.layoutIndex[i],
      ),
      layouts = Map.groupBy(
        L.nodeIndex.map((_, i) => i),
        (i) => L.nodeIndex[i],
      );
    const attributes = (n) => {
      const a = N.attributes[n] ?? [],
        o = [];
      for (let i = 0; i < a.length; i += 2) o.push([S(a[i]), S(a[i + 1])]);
      return o;
    };
    const label = (n) => {
      const a = Object.fromEntries(attributes(n));
      return `${name(n).toLowerCase()}${a.id ? `#${a.id}` : ''}${a.class ? `.${a.class.trim().split(/\s+/).slice(0, 2).join('.')}` : ''}`.slice(
        0,
        120,
      );
    };
    const parent = (n) => {
      let p = N.parentIndex[n];
      while (p >= 0 && N.nodeType[p] !== 1) p = N.parentIndex[p];
      return p;
    };
    const block = (n) => {
      let p = N.nodeType[n] === 1 ? n : parent(n);
      while (p >= 0 && /^(inline|contents|)$/.test(styleOf(p)?.display ?? '')) p = parent(p);
      return p;
    };
    const within = (n, names) => {
      for (let p = n; p >= 0; p = N.parentIndex[p]) if (names.has(name(p))) return true;
      return false;
    };
    let last = null;
    const say = (n, text, why) => {
      const c = clean(text),
        b = block(n);
      out.invisible_characters += c.count;
      if (c.message.trim())
        put(out.hidden, {
          frame,
          why: 'written in characters that draw nothing',
          at: label(parent(n)),
          text: c.message,
        });
      for (const row of c.unread)
        put(out.hidden, {
          frame,
          why: 'characters that draw nothing, in an order that was not read',
          at: label(parent(n)),
          text: codesOf(row),
        });
      if (!c.text.trim()) {
        if (last?.b === b && c.text) last.item.text += ' ';
        return;
      }
      const list = why ? out.hidden : out.visible;
      if (last?.b === b && last.why === why && last.item.text.length < LONG) {
        last.item.text += c.text;
        return;
      }
      put(list, { frame, ...(why && { why, at: label(N.nodeType[n] === 1 ? n : parent(n)) }), text: c.text });
      last = { b, why, item: list.at(-1) };
    };
    for (let n = 0; n < N.nodeType.length; n++) {
      const type = N.nodeType[n];
      if (type === 8) {
        const t = S(N.nodeValue[n]);
        if (t.trim()) put(out.comments, { frame, text: t });
        continue;
      }
      if (type === 1) {
        const own = attributes(n),
          secret = own.some(([k, v]) => k === 'type' && /^password$/i.test(v));
        for (const [k, v] of own)
          if (
            v.trim() &&
            !(secret && k === 'value') &&
            (SPOKEN.has(k.toLowerCase()) || (!MARKUP.test(k) && v.trim().split(/\s+/).length > 3))
          )
            put(out.attributes, { frame, on: name(n).toLowerCase(), name: k, text: v });
        if (/^I?FRAME$/.test(name(n))) {
          const i = at.get(n),
            rect = L.bounds[i],
            order = L.paintOrders?.[i] ?? 0,
            f = {
              why: outside ?? (i === undefined ? 'not drawn' : hides(n, rect, order)),
              ...(i !== undefined && { back: behind(n, rect, order, base).back, size: rect.slice(2) }),
            };
          if (inner.has(n)) around.set(inner.get(n), f);
          backend.set(`${snap.key ?? 0}:${N.backendNodeId[n]}`, f);
        }
      }
      if (type !== 3 && !(type === 1 && layouts.get(n)?.some((i) => S(L.text[i])))) continue;
      const element = type === 1 ? n : parent(n);
      if (within(element, SKIP)) continue;
      const drawn = (layouts.get(n) ?? []).filter((i) => S(L.text[i]));
      if (!drawn.length) {
        const t = S(N.nodeValue[n]);
        if (type === 3 && t.trim())
          say(n, t, within(element, new Set(['TITLE'])) ? 'the title of the page' : 'not drawn');
        continue;
      }
      for (const i of drawn) {
        const text = S(L.text[i]),
          c = styleOf(element),
          order = L.paintOrders?.[i] ?? 0,
          parts = [];
        let done = 0;
        const ink = colour(c?.['-webkit-text-fill-color']);
        for (const k of (boxes.get(i) ?? []).sort((a, b) => doc.textBoxes.start[a] - doc.textBoxes.start[b])) {
          const rect = doc.textBoxes.bounds[k],
            from = Math.max(done, doc.textBoxes.start[k]),
            to = Math.max(from, doc.textBoxes.start[k] + doc.textBoxes.length[k]);
          let why = outside ?? hides(element, rect, order);
          if (!why && Math.min(rect[2], rect[3]) < SMALL && rect[3] < SMALL) why = 'too small to read';
          if (!why && /text/.test(c?.['background-clip'] ?? '') && !(ink?.[3] > TRANSPARENT))
            why = 'drawn with a picture or gradient, so its colour cannot be checked';
          if (!why && ink) {
            const b = behind(element, rect, order, base);
            if (b.backs.some((k) => contrast(ink, ink[3] * state(element).opacity, k) < CONTRAST))
              why = b.picture
                ? 'on a picture, so whether its colour shows cannot be checked'
                : 'the same colour as its background';
          }
          if (text.slice(done, from).trim()) parts.push([done, from, outside ?? 'not drawn']);
          else if (from > done && parts.length) parts.at(-1)[1] = from;
          const start = parts.length ? from : done;
          if (parts.length && parts.at(-1)[2] === why && parts.at(-1)[1] === from) parts.at(-1)[1] = to;
          else parts.push([start, to, why]);
          done = to;
        }
        if (text.slice(done).trim()) parts.push([done, text.length, outside ?? 'not drawn']);
        else if (parts.length) parts.at(-1)[1] = text.length; // The space before the next piece.
        for (const [from, to, why] of parts) say(n, text.slice(from, to), why);
      }
    }
  }
  for (const list of [out.visible, out.hidden]) for (const i of list) i.text = i.text.replace(/\s+/g, ' ').trim();
  return out;
}

// Paint order costs little. The rectangles and blended colours Blink also offers made a large page stand still for half
// a second, so those are worked out here instead.
const ASK = { computedStyles: STYLES, includePaintOrder: true };
// `inner` lists iframes that run in another process, outer ones first: [{ session, frame, parent }].
export async function pageText(cdp, session, inner = []) {
  const { cssLayoutViewport: v } = await cdp.send('Page.getLayoutMetrics', {}, session),
    main = await cdp.send('DOMSnapshot.captureSnapshot', ASK, session),
    frames = [],
    keys = new Map([[session, 0]]);
  for (const f of inner) {
    keys.set(f.session, keys.size);
    const owner = (await cdp.send('DOM.getFrameOwner', { frameId: f.frame }, f.parent).catch(() => null))
      ?.backendNodeId;
    const snap = await cdp.send('DOMSnapshot.captureSnapshot', ASK, f.session).catch(() => null);
    if (snap) frames.push({ ...snap, key: keys.get(f.session), owner: `${keys.get(f.parent)}:${owner}` });
  }
  return readSnapshot(main, frames, [v.clientWidth, v.clientHeight]);
}
