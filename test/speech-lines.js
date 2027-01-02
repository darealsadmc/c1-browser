// Stands in for the microphone and for the program that writes it down: what the page is told when somebody speaks.
// `none` as the first word is a computer without a microphone, until the person asks for one with "plug in".
import readline from 'node:readline';

const say = (line) => process.stdout.write(`${JSON.stringify(line)}\n`);
let size = 0;
const voice = (state, more) => say({ is: 'voice', state, size, ...more });
const microphones = [
  { id: 'a', name: 'Microphone (USB Audio)', kind: 'microphone' },
  { id: 'b', name: 'Headset Microphone (Arctis 7)', kind: 'headset' },
];
const output = { id: 'c', name: 'Headphones (Arctis 7)', kind: 'headphones' };
const isNone = process.argv[2] === 'none';
const texts = ['where does it come from', ''];
let speaks = 0;
let rest = 'missing';
say({ is: 'began', act: false });
// From an earlier time: nobody waits for it any more.
say({ is: 'heard', text: 'old words' });
readline.createInterface({ input: process.stdin }).on('line', (text) => {
  const line = JSON.parse(text);
  if (line.models) say({ is: 'models', models: [{ name: 'made-up', is_used: true }], providers: [] });
  if (line.voice) {
    size = line.language === 'en' ? 34138702 : 40215077;
    say({ is: 'languages', languages: ['en', 'zh-Hans', 'nl'] });
    say({ is: 'devices', microphones: isNone ? [] : microphones, output: isNone ? null : output });
    voice(speaks ? 'busy' : rest);
  }
  if (line.install_voice) {
    voice('loading', { percent: 34 });
    rest = 'ready';
    setTimeout(voice, 1500, rest);
  }
  if (line.listen === true) {
    const soon = texts[0];
    say({ is: 'asks', id: 'm', tool: 'microphone', about: line.microphone });
    let n = 0;
    speaks = setInterval(() => {
      say({ is: 'hears', level: Math.round(45 + 45 * Math.sin(n++ / 2) * Math.sin(n / 9)) });
      // The newest words can still be wrong.
      if (soon && n === 15) say({ is: 'writes', text: 'wear does' });
      if (soon && n === 30) say({ is: 'writes', text: 'where does it' });
    }, 50);
  } else if ('listen' in line) speaks = clearInterval(speaks);
  if (line.listen === false) setTimeout(say, 900, { is: 'heard', text: texts.shift() });
  if (line.listen === 'drop') voice('ready');
  if (line.ask === 'plug in') say({ is: 'devices', microphones, output });
  else if (line.ask) say({ is: 'asked', text: line.ask });
});
