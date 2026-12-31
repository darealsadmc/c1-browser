// The verbs that act in the browser a person has open. Part of the harness in verbs.js.
import { KEY_NAMES } from './control.js';
import { fromPage, raw } from './untrusted.js';

const urlOf = (text) => {
  const url = new URL(text);
  if (!/^https?:$/.test(url.protocol)) throw new Error('Only http and https addresses can be opened');
  return url.href;
};
// Where a tab is now. The address and the title were chosen by the site.
function place({ tab, url, title, dialog, ...rest }) {
  return {
    tab,
    ...(url !== undefined && { page: fromPage('page', { url, title }) }),
    ...(dialog && { dialog: fromPage('dialog', dialog) }),
    ...rest,
  };
}
function outline({ lines = [], left, ...where }) {
  const shown = lines.map(({ role, depth, text, value, element, ...is }) => {
    const states = Object.keys(is);
    const facts = `${element ? `[${element}] ` : ''}${role}${states.length ? ` (${states.join(', ')})` : ''}`;
    return `${'  '.repeat(Math.min(depth, 12))}${facts}${text ? ` ${JSON.stringify(text)}` : ''}${value ? ` = ${JSON.stringify(value)}` : ''}`;
  });
  return {
    ...place(where),
    outline: fromPage('page', { text: shown.join('\n') }),
    ...(left && { more: `${left} lines were left out; use all` }),
  };
}

// `open` gives the Control of the browser, or says why there is none.
export function controlVerbs({ str, int, flag }, open) {
  const tab = int('Tab number from tabs; not needed when only one is open');
  const element = int('Element number from the last look at this tab');
  const act = (about, args, need, props, run) => ({
    about,
    args,
    need,
    props,
    acts: true,
    run: async (input) => run(await open(), input),
  });
  return {
    tabs: {
      ...act('The tabs of the C1 browser that is open, with their numbers.', [], [], {}, async (c) =>
        (await c.tabs()).map(place),
      ),
      acts: false,
    },
    look: {
      ...act(
        'The page of a tab as an outline: what it says and, with a number in brackets, everything that can be used. Runs no script in the page. Numbers are valid until the next look.',
        ['tab'],
        [],
        {
          tab,
          all: flag('Also the lines that are left out of a long page'),
        },
        async (c, o) => outline(await c.look(o.tab, o)),
      ),
      acts: false,
    },
    picture: {
      ...act(
        'A picture of a tab.',
        ['tab'],
        [],
        {
          tab,
          whole: flag(
            'The whole page instead of the part in sight. A page longer than its window gets another size for that, which it can notice (resize)',
          ),
        },
        async (c, o) => raw(await c.picture(o.tab, o)),
      ),
      acts: false,
    },
    show_aim: {
      ...act(
        'Show the person what you are about to press: a picture of the page in the chat with a frame around the element. They press it there or say no, so wait for their answer. Use it for anything that sends, buys, deletes or signs in.',
        ['element', 'tab'],
        ['element'],
        { element, tab },
        async (c, o) => {
          const { picture, url, title, frame, about, tab: t } = await c.aim(o.tab, o.element);
          const shown = {
            tab: t,
            element: o.element,
            about: fromPage('dom', { text: about }),
            site: fromPage('page', { url, title }),
          };
          return {
            told: { ...shown, note: 'The person sees this framed in a picture and decides. Do not press it yourself' },
            panel: { view: 'aim', act: 'click', frame, ...shown },
            unseen: { 'c1/picture': raw(picture) },
          };
        },
      ),
      panel: true,
    },
    go: act(
      'Open an address, in a new tab or in the one that is named.',
      ['url', 'tab'],
      ['url'],
      { url: str('http or https address'), tab: int('Tab number from tabs; without it a new tab is opened') },
      async (c, o) => place(await (o.tab ? c.go(o.tab, urlOf(o.url)) : c.open(urlOf(o.url)))),
    ),
    move: act(
      'Go back or forward in a tab, load it again, bring it to the front or close it.',
      ['tab', 'how'],
      ['how'],
      {
        tab,
        how: { type: 'string', enum: ['back', 'forward', 'reload', 'front', 'close'], description: 'What to do' },
      },
      async (c, { tab: t, how }) =>
        place(
          await (how === 'front'
            ? c.front(t)
            : how === 'close'
              ? c.close(t)
              : c.history(t, { back: -1, forward: 1, reload: 0 }[how])),
        ),
    ),
    click: act(
      'Click something in a tab, by its number from look or at a place in the picture.',
      ['element', 'tab'],
      [],
      {
        element,
        tab,
        x: int('Instead of element: pixels from the left', 0),
        y: int('Pixels from the top', 0),
        button: { type: 'string', enum: ['left', 'right', 'middle'], description: 'Default left' },
        count: int('2 for a double click', 1, 3),
      },
      async (c, { tab: t, ...o }) => place(await c.click(t, o)),
    ),
    type: act(
      'Type text into a field, or with clear alone empty it.',
      ['text', 'element', 'tab'],
      [],
      {
        text: str('What to type'),
        element,
        tab,
        clear: flag('Remove what is in the field first'),
        enter: flag('Press Enter afterwards'),
      },
      async (c, { tab: t, ...o }) => place(await c.type(t, o)),
    ),
    press: act(
      'Press one key.',
      ['key', 'tab'],
      ['key'],
      { key: { type: 'string', enum: KEY_NAMES, description: 'Name of the key' }, tab },
      async (c, o) => place(await c.press(o.tab, o.key)),
    ),
    scroll: act(
      'Scroll a page by pixels, or to an element.',
      ['by', 'tab'],
      [],
      { by: int('Pixels, negative is up', -100000, 100000), element, tab },
      (c, { tab: t, by = 600, ...o }) => c.scroll(t, { by, ...o }),
    ),
    answer: act(
      'Answer a dialog of the page: alert, confirm or prompt.',
      ['accept', 'tab'],
      ['accept'],
      { accept: flag('OK or Cancel'), text: str('For a prompt'), tab },
      (c, { tab: t, ...o }) => c.dialog(t, o),
    ),
    run: act(
      'Run JavaScript in a page and give back its value as JSON. The page can notice what it changes.',
      ['code', 'tab'],
      ['code'],
      { code: str('An expression; a promise is waited for'), tab },
      async (c, o) => {
        const { tab: t, type, value, threw } = await c.run(o.tab, o.code);
        return { tab: t, result: fromPage('script', { type, value, threw }) };
      },
    ),
    wait: {
      ...act(
        'Wait until a text can be read on the page, or is gone.',
        ['text', 'tab'],
        ['text'],
        { text: str('Part of a line of look'), gone: flag('Until it is gone'), seconds: int('Default 10', 1, 60), tab },
        (c, { tab: t, ...o }) => c.wait(t, o),
      ),
      acts: false,
    },
  };
}
