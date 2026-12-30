// What recording costs: the same browser with and without it, on ordinary page work, taking turns.
//   node scripts/speed.js [rounds]        C1_BROWSER names the browser
import http from 'node:http';
import { start } from '../test/c1-page.js';

// Each part takes some 100 ms and does what sites do all the time.
const PARTS = {
  elements: `for(let i=0;i<4000;i++){const e=document.createElement('div');e.className='a'+i;e.textContent='row '+i;e.style.color='red';document.body.append(e)}document.body.offsetHeight;document.body.replaceChildren()`,
  layout: `const e=document.createElement('div');e.textContent='x'.repeat(400);document.body.append(e);for(let i=0;i<4000;i++){e.style.width=100+i%300+'px';e.getBoundingClientRect()}e.remove()`,
  calculation: `let x=1;for(let i=0;i<4e7;i++)x=(x*31+i)|0;window.x=x`,
  text: `const o=Array.from({length:3000},(_,i)=>({i,n:'name '+i,d:[i,i+1]}));for(let i=0;i<40;i++)JSON.parse(JSON.stringify(o))`,
  promises: `for(let i=0;i<120000;i++)await i`,
  timers: `await new Promise(r=>{const c=new MessageChannel();let n=0;c.port1.onmessage=()=>++n<6000?c.port2.postMessage(n):r();c.port2.postMessage(0)})`,
  requests: `for(let i=0;i<120;i++)await(await fetch('/x?'+i)).text()`,
  readings: `for(let i=0;i<60000;i++){navigator.userAgent;screen.width;performance.now()}`,
  // 40,000 elements that come from the network: the parser stops often to let other code run.
  'large document': `for(let i=0;i<2;i++){const f=document.createElement('iframe');f.src='/large?'+i;await new Promise(r=>{f.onload=r;document.body.append(f)});f.remove()}`,
  // Properties that a script names without calling a function.
  'named properties': `let n=0;const s=document.body.style;for(let i=0;i<20000;i++){localStorage.last=i;n+=localStorage.last.length+s.color.length+(navigator.plugins.none?1:0)}window.x=n`,
  // A module with one function, add(a, b).
  'wasm calls': `const {add}=new WebAssembly.Instance(new WebAssembly.Module(new Uint8Array([0,97,115,109,1,0,0,0,1,7,1,96,2,127,127,1,127,3,2,1,0,7,7,1,3,97,100,100,0,0,10,9,1,7,0,32,0,32,1,106,11]))).exports;let x=0;for(let i=0;i<500000;i++)x=add(x,i);window.x=x`,
};
const page = `<!doctype html><title>speed</title><body><script>
const parts={${Object.entries(PARTS)
  .map(([n, code]) => `'${n}':async()=>{${code}}`)
  .join(',')}};
async function run(){const out={};for(const[n,f]of Object.entries(parts)){const all=[];for(let i=0;i<5;i++){const t=performance.now();await f();all.push(performance.now()-t)}out[n]=all.sort((a,b)=>a-b)[2]}return out}
</script>`;
const large = `<!doctype html><title>large</title><body>${'<div class=row><b>name</b> <i>text</i></div>'.repeat(13334)}`;
const site = http.createServer((q, r) => {
  const html = q.url === '/' ? page : q.url.startsWith('/large') ? large : null;
  r.setHeader('content-type', html ? 'text/html' : 'text/plain');
  r.end(html ?? 'ok');
});
await new Promise((r) => {
  site.listen(0, '127.0.0.1', r);
});

async function measure(args) {
  const after = [];
  const browser = await start({ after: (f) => after.push(f) }, { args });
  const run = await browser.open(`http://127.0.0.1:${site.address().port}/`);
  await new Promise((r) => {
    setTimeout(r, 1500);
  });
  const out = await run('run()');
  for (const f of after) await f();
  return out;
}

const rounds = Number(process.argv[2] ?? 3);
const all = { with: [], without: [] };
for (let i = 0; i < rounds; i++) {
  all.without.push(await measure(['--c1-no-record']));
  all.with.push(await measure([]));
  // So that something is left when it is stopped early.
  console.error(`round ${i + 1}`, JSON.stringify({ without: all.without[i], with: all.with[i] }));
}
site.close();
site.closeAllConnections();
const middle = (list, part) => list.map((r) => r[part]).sort((a, b) => a - b)[list.length >> 1];
for (const part of Object.keys(PARTS)) {
  const [a, b] = [middle(all.without, part), middle(all.with, part)];
  console.log(
    `${part.padEnd(12)} ${a.toFixed(0).padStart(5)} ms without, ${b.toFixed(0).padStart(5)} ms with recording  ${(b / a).toFixed(2)}x`,
  );
}
