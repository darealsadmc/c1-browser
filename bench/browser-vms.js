// Programs for bench/compile.js that use objects of a browser, and stand-ins for those, for "What the VM is for".
export const page = `var sent=[];var navigator={userAgent:'Mozilla/5.0',platform:'Win32',hardwareConcurrency:8,languages:['en','de'],
webdriver:false,sendBeacon(u,b){sent.push(b);return true}};var screen={width:1920,height:1080,colorDepth:24};
var context={fillStyle:'',fillRect(){return 0},getImageData(){return {data:[0,1,2]}}};
var keys={up:0,down:1};var document={createElement(){return {getContext(){return context},toDataURL(){return 'data:abc'}}},
addEventListener(n,f){return 0},title:'x'};var performance={now(){return 12.5}};\n`;
const HASH = 'h = Math.imul(h ^ s.charCodeAt(i), 16777619);';

export const browserVms = {
  // Reads what tells browsers apart, mixes it and sends it.
  protection: {
    code: `function f(n) { const s = navigator.userAgent + navigator.platform + navigator.hardwareConcurrency
      + navigator.webdriver + navigator.languages.join() + screen.width + screen.height + screen.colorDepth + performance.now();
      let h = 2166136261; for (let i = 0; i < s.length; i++) { ${HASH} } navigator.sendBeacon('/v', h ^ n); return h >>> 0; }`,
    args: [7],
  },
  // The same readings, which go nowhere that was seen.
  readings: {
    code: `function f(n) { const s = navigator.userAgent + navigator.platform + navigator.hardwareConcurrency
      + navigator.webdriver + screen.width + screen.height + screen.colorDepth; let h = n; let i = 0;
      while (i < s.length) { h = (h * 31 + s.charCodeAt(i)) % 65521; i++; } return h; }`,
    args: [7],
  },
  game: {
    code: `function f(n) { const c = document.createElement('canvas'); const g = c.getContext('2d'); let x = 0; let v = 3;
      document.addEventListener('keydown', 0); for (let i = 0; i < n; i++) { x = x + v; if (x > 20) { v = -v; }
      g.fillStyle = 'red'; g.fillRect(x, 5, 9, 9); } return x; }`,
    args: [14],
  },
  calculation: {
    code: 'function f(n) { let a = 1; for (let i = 2; i <= n; i++) { a = (a * i) % 1000003; if (a > 500000) { a = a - 7; } } return a; }',
    args: [14],
  },
};
