// For browsers without our recorder: turns Chromium's own trace into "who did what, and why". No page code is touched
// and the script debugger stays off.
import { GOES_ON } from './cause.js';
import fs from 'node:fs';
import path from 'node:path';
const NAMES = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'web-features.json'), 'utf8'));

// What a site can learn from each feature. The first match wins; features that match nothing are not about the visitor.
const TAKES = [
  ['WebGL and GPU', /WebGL|WebGPU|GPUAdapter/],
  ['Canvas', /Canvas|TextMetrics|MeasureText/],
  ['Audio', /AudioContext|OfflineAudio|Oscillator|Analyser|DynamicsCompressor|AudioWorklet/],
  [
    'Browser and device',
    /^Navigator(?!Vibrate|XR|CookieEnabled)|UAData|DeviceMemory|HardwareConcurrency|^V8Navigator_(GlobalPrivacy|JavaEnabled|GetInstalled)|Gamepad|Keyboard_?GetLayout/,
  ],
  ['Screen and window', /^(V8)?Screen|DevicePixelRatio|WindowInner|WindowOuter|WindowScreen|VisualViewport|MatchMedia/],
  ['Battery', /Battery/],
  ['Network address', /RTCPeerConnection|NetInfo|NetworkInformation/],
  [
    'Permissions and media',
    /Permissions?_?(Query|Request)|MediaDevices|EnumerateDevices|GetUserMedia|MediaCapabilities|EncryptedMedia|SpeechSynthesis|Geolocation|Notification/,
  ],
  [
    'Movement and input',
    /DeviceMotion|DeviceOrientation|PointerEvent|CoalescedEvents|MouseEvent|TouchEvent|KeyboardEvent/,
  ],
  ['Fonts', /^FontFaceConstructor|LocalFonts|FontAccess/],
  [
    'Storage',
    /Cookie|LocalStorage|SessionStorage|IndexedDB|StorageEstimate|StorageManager|CacheStorage|SharedStorage|WebDatabase/,
  ],
  ['Timing', /PerformanceObserver|PerformanceTimeline|MeasureMemory|LongTask|SharedArrayBuffer/],
];
const RUNS = new Set(['FunctionCall', 'EvaluateScript', 'v8.evaluateModule']),
  AROUND = new Set([
    ...RUNS,
    'TimerFire',
    'EventDispatch',
    'HandlePostMessage',
    'FireAnimationFrame',
    'FireIdleCallback',
    'RunMicrotasks',
    'ParseHTML',
  ]);
export const CATEGORIES = [
  'devtools.timeline',
  'disabled-by-default-devtools.timeline',
  'disabled-by-default-devtools.timeline.stack',
  'disabled-by-default-blink.feature_usage',
];
const short = (f) =>
  f && { url: f.url ?? '', line: f.lineNumber ?? 0, column: f.columnNumber ?? 0, fn: f.functionName || '(top level)' };
const DEEPEST = 24;

export class Activity {
  #frames = new Map();
  #threads = new Map();
  #timers = new Map();
  #messages = new Map();
  frame(id, page, pid) {
    this.#frames.set(id, { page, pid });
  }
  pageOf(frame) {
    return this.#frames.get(frame)?.page;
  }

  // One batch of trace events in, a list of activity out, in time order.
  read(events) {
    const out = [],
      runs = new Map(),
      threads = Map.groupBy(
        events.filter((e) => e.ts > 0),
        (e) => `${e.pid}:${e.tid}`,
      );
    for (const e of events) {
      const d = e.args?.data;
      if (e.name === 'CommitLoad' && d?.frame) this.frame(d.frame, d.page ?? d.frame, e.pid);
      if (e.name === 'TracingSessionIdForWorker' && d)
        this.#threads.set(`${e.pid}:${d.workerThreadId}`, { page: this.pageOf(d.frame), worker: d.url });
    }
    // Oldest first, and a surrounding event before what is inside it. Threads are then merged, because a message's
    // sender must be known before its receiver.
    const all = [...threads]
      .flatMap(([thread, list]) => {
        list.sort((a, b) => a.ts - b.ts || (b.dur ?? 0) - (a.dur ?? 0));
        const open = [];
        return list.map((e) => {
          while (open.length && open.at(-1).end < e.ts) open.pop();
          const node = { e, thread, parent: open.at(-1), end: e.ts + (e.dur ?? 0) };
          if (e.ph === 'X' && AROUND.has(e.name)) open.push(node);
          return node;
        });
      })
      .sort((a, b) => a.e.ts - b.e.ts);
    for (const n of all) {
      const { e, thread } = n,
        d = e.args?.data ?? {},
        state = this.#threads.get(thread) ?? {};
      const page = this.pageOf(d.frame) ?? this.#up(n, (x) => this.pageOf(x.e.args?.data?.frame)) ?? state.page,
        base = { at: e.ts / 1000, pid: e.pid, page, worker: state.worker };
      if (page && !state.worker) this.#threads.set(thread, { page });
      if (e.name === 'TimerInstall')
        this.#timers.set(
          `${thread}:${d.timerId}`,
          [
            { what: d.timeout ? `set a ${d.timeout} ms timer` : 'set a timer', who: short(d.stackTrace?.[0]) },
            ...this.#why(n),
          ].slice(0, DEEPEST),
        );
      else if (e.name === 'SchedulePostMessage' && e.ph === 's')
        this.#messages.set(
          e.id,
          [
            { what: state.worker ? 'the worker sent a message' : 'the page sent a message', who: this.#who(n) },
            ...this.#why(n),
          ].slice(0, DEEPEST),
        );
      else if (e.name === 'SchedulePostMessage' && e.ph === 'f') {
        const h = this.#up(n, (x) => x.e.name === 'HandlePostMessage' && x);
        if (h) h.sender = this.#messages.get(e.id);
      } else if (e.name === 'ResourceSendRequest')
        out.push({
          ...base,
          kind: 'cause',
          request: d.requestId,
          who: short(d.stackTrace?.[0]),
          stack: d.stackTrace?.map(short),
          why: this.#why(n),
        });
      else if (e.name === 'FeatureFirstUsed') {
        const name = NAMES[e.args.feature],
          group = name && TAKES.find(([, r]) => r.test(name))?.[0];
        if (group) out.push({ ...base, kind: 'take', group, name, who: this.#who(n), why: this.#why(n) });
      } else if (RUNS.has(e.name) && !this.#up(n, (x) => RUNS.has(x.e.name))) {
        // Repeated calls in one batch become one line, with a count and the time they took.
        const who = short(d),
          key = `${thread}|${who.url}|${who.line}|${who.column}`,
          r = runs.get(key);
        if (r) {
          r.count++;
          r.ms += (e.dur ?? 0) / 1000;
        } else {
          const item = { ...base, kind: 'run', who, count: 1, ms: (e.dur ?? 0) / 1000, why: this.#why(n) };
          runs.set(key, item);
          out.push(item);
        }
      }
    }
    return out;
  }
  #up(n, f) {
    for (let p = n.parent; p; p = p.parent) {
      const v = f(p);
      if (v) return v;
    }
  }
  #who(n) {
    return this.#up(n, (x) => RUNS.has(x.e.name) && short(x.e.args?.data));
  }
  // From the event outwards: the function it happened in, what started that function, and what caused that.
  #why(n) {
    const out = [];
    for (let p = n.parent; p; p = p.parent) {
      const d = p.e.args?.data ?? {};
      if (RUNS.has(p.e.name)) {
        const who = short(d);
        out.push({ what: p.e.name === 'FunctionCall' ? `${who.fn} ran` : 'the script ran for the first time', who });
      } else if (p.e.name === 'TimerFire') {
        out.push(
          { what: 'a timer went off' },
          ...(this.#timers.get(`${p.thread}:${d.timerId}`) ?? [{ gap: 'who set the timer was not seen' }]),
        );
        break;
      } else if (p.e.name === 'HandlePostMessage') {
        out.push({ what: 'a message arrived' }, ...(p.sender ?? [{ gap: 'who sent the message was not seen' }]));
        break;
      } else if (p.e.name === 'EventDispatch') out.push({ what: `the "${d.type}" event fired` });
      else if (p.e.name === 'FireAnimationFrame') out.push({ what: 'the screen was about to redraw' });
      else if (p.e.name === 'FireIdleCallback') out.push({ what: 'the browser was idle' });
      else if (p.e.name === 'RunMicrotasks') out.push({ gap: 'a promise finished; what it waited for was not seen' });
      else if (p.e.name === 'ParseHTML') out.push({ what: 'the page was being read' });
    }
    // A function never starts itself: if nothing around it was seen, say so.
    if (out.at(-1)?.who) out.push({ gap: 'what started this was not seen' });
    return out.length > DEEPEST ? [...out.slice(0, DEEPEST), GOES_ON] : out;
  }
}
