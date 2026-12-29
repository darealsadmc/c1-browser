// Small files of every kind that C1 shows as what it is. All of them were made for these tests.
import zlib from 'node:zlib';

const letters = (text) => Buffer.from(text, 'latin1');
const chunk = (name, data) => {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length);
  out.write(name, 4);
  data.copy(out, 8);
  out.writeUInt32BE(zlib.crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
};
/** A picture of one colour. `says`: the size it claims to have. */
export function png(width, height, [red, green, blue] = [200, 40, 40], says = [width, height]) {
  const head = Buffer.alloc(13);
  head.writeUInt32BE(says[0]);
  head.writeUInt32BE(says[1], 4);
  head.set([8, 2], 8);
  const line = Buffer.from([0, ...Array.from({ length: width }, () => [red, green, blue]).flat()]);
  const rows = Buffer.concat(Array.from({ length: height }, () => line));
  const begin = Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]);
  return Buffer.concat([begin, chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', letters(''))]); // prettier-ignore
}
// 16 × 8 pixels of one green each: 30, 160, 60 or a little beside it.
const green = (...parts) => Buffer.from(parts.join(''), 'base64');
export const JPEG = green(
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDABsSFBcUERsXFhceHBsgKEIrKCUlKFE6PTBCYFVlZF9VXVtqeJmBanGQc1tdhbWGkJ6jq62rZ4C8ybqm',
  'x5moq6T/2wBDARweHigjKE4rK06kbl1upKSkpKSkpKSkpKSkpKSkpKSkpKSkpKSkpKSkpKSkpKSkpKSkpKSkpKSkpKSkpKSkpKT/wAARCAAIABAD',
  'ASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAP/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAABAX/xAAUEQEA',
  'AAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCQA6e//9k=',
);
export const WEBP = green('UklGRjIAAABXRUJQVlA4ICYAAABwAQCdASoQAAgABABoJaACdAFAAAD+15Xqqnr8bv62+ivyZXQAAA==');
export const GIF = green('R0lGODdhEAAIAIEAAB6gPAAAAAAAAAAAACwAAAAAEAAIAAAIFQABCBxIsKDBgwgTKlzIsKHDhwgDAgA7');
/** A sound without packing, of one channel. samples: numbers of 16 bits. */
export function wav(samples, rate = 8000) {
  const head = Buffer.alloc(44);
  head.write('RIFF');
  head.writeUInt32LE(36 + samples.length * 2, 4);
  head.write('WAVEfmt ', 8);
  head.writeUInt32LE(16, 16);
  head.set([1, 0, 1, 0], 20);
  head.writeUInt32LE(rate, 24);
  head.writeUInt32LE(rate * 2, 28);
  head.set([2, 0, 16, 0], 32);
  head.write('data', 36);
  head.writeUInt32LE(samples.length * 2, 40);
  return Buffer.concat([head, Buffer.from(Int16Array.from(samples).buffer)]);
}

// A font named Boxes with 1, A, B, a and U+E001, in the three ways fonts are written.
// TrueType
export const TTF = Buffer.from(
  [
    'AAEAAAAKAIAAAwAgT1MvMkEpMy0AAAEoAAAAYGNtYXDADyFYAAABmAAAAExnbHlmbOP3iQAAAfQAAACWaGVhZDF/ioYAAACsAAAANmhoZWEHPA',
    'PqAAAA5AAAACRobXR4BH4AlgAAAYgAAAAObG9jYQCVAG4AAAHkAAAADm1heHAACAAGAAABCAAAACBuYW1lQg811wAAAowAAABacG9zdAADAAAA',
    'AALoAAAAIAABAAAAAQAAyY53718PPPUAAwPoAAAAAOdZoxEAAAAA51mjEQAyAAADhAOEAAAAAwACAAAAAAAAAAEAAAOE/5wAAAPoADIAZAOEAA',
    'EAAAAAAAAAAAAAAAAAAAABAAEAAAAGAAQAAQAAAAAAAgAAAAAAAAAAAAAAAAAAAAAAAwPoAZAABQAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
    'AAAAAAAAAAAAAAABEAAAAAAAAAAAAAAAPz8/PwAAADHgAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgAAAD6AAyADIAMgAyADIAMgAAAAAAAg',
    'AAAAMAAAAUAAMAAQAAABQABAA4AAAACgAIAAIAAgAxAEIAYeAB//8AAAAxAEEAYeAB////0//A/6IgBAABAAAAAAAAAAAAAAAAAAsAGAAlADIA',
    'PgBLAAAAAQAyAAAAZABkAAMAADM1MxUyMmRkAAEAMgAAAfQCvAADAAAzESERMgHCArz9RAAAAQAyAAACWAK8AAMAADMRIREyAiYCvP1EAAABAD',
    'IAAAGQAZAAAwAAMxEhETIBXgGQ/nAAAAEAMgAAASwCvAADAAAzETMRMvoCvP1EAAEAMgAAA4QDhAADAAAzESERMgNSA4T8fAAAAAAAAAQANgAB',
    'AAAAAAABAAUAAAABAAAAAAACAAcABQADAAEECQABAAoADAADAAEECQACAA4AFkJveGVzUmVndWxhcgBCAG8AeABlAHMAUgBlAGcAdQBsAGEAcg',
    'AAAAMAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
  ].join(''),
  'base64',
);
// Each table packed by itself
export const WOFF = Buffer.from(
  [
    'd09GRgABAAAAAAK0AAoAAAAAAwgAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAABPUy8yAAABaAAAACgAAABgQSkzLWNtYXAAAAGgAAAAQgAAAEzADy',
    'FYZ2x5ZgAAAfQAAABhAAAAlmzj94loZWFkAAAA9AAAADYAAAA2MX+KhmhoZWEAAAEsAAAAIAAAACQHPAPqaG10eAAAAZAAAAANAAAADgR+AJZs',
    'b2NhAAAB5AAAAA4AAAAOAJUAbm1heHAAAAFMAAAAGQAAACAACAAGbmFtZQAAAlgAAABNAAAAWkIPNddwb3N0AAACqAAAAAwAAAAgAAMAAAABAA',
    'AAAQAAyY53718PPPUAAwPoAAAAAOdZoxEAAAAA51mjEQAyAAADhAOEAAAAAwACAAAAAAAAeJxjYGRgYG75P4eBgfkFgxFDCnMLAyMDKmAEAG3z',
    'BC54nGNgZGBgYGNgYQDRDAxMYBIJAAABfgAPAAAAeJxjYGZ+wTiBgZWBhYEwYBRA4tjb29szMDAYPmDEqV6BgQEA1XEDyHicY37BYISAABMIAh',
    'gAAAB4nC3LPRGAMBTA4K8/A8eMACx0YwUnWENJPWAAJ4+7QpZkCTIKFkUarjbMJlnWHM4nRaDZv447elxrHcfPC1KNDUAAAAAAAAsAGAAlADIA',
    'PgBLAAB4nGNgZDBiYGBIYUhhYGZgMDY1FjUySklhAIsyfmHaAxYVVBQ0YjzEtOevCwNEhikCSYZJDUmGcQLjBISeOMYJ/wpgMjowPcaCRr/AWs',
    'DizC3MLXAdzEHMLX9qGAD+8xm9AAAAeJwtxkEKgCAUANH5poQRLTtKB/AI3sDFx40gKILHD6O3GAawPAiL4L4uhh3HhliPcHD+b7i4Q53ao+ZR',
    'UiNQmSidiJIZFBLtBfUBClYAAAB4nGNgZsALAAB9AAQ=',
  ].join(''),
  'base64',
);
// All tables packed together
export const WOFF2 = Buffer.from(
  [
    'd09GMgABAAAAAAFUAAoAAAAAAxAAAAELAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAABmAATAqBIHABNgIkAw4LDgAEIAVaByAbHQIgLgpjY9nkyX',
    'rjWaNFYIgfVnEhHuqv7PXvn/ugVECTPe0iDuGUB2EMYjsgy3nbENeX75iN6esUDukERRH0RqvdGdGdNSEPZPl6GM3/aQBbnvaaSAASaOAFVhfI',
    'AG0yHeDEdh64DUFBqt4df/SizC7ueqqSWIIvLVwe4cwZFCS2UmCr+sTYUFFc/NIHPMXFDw6ya5+rAAD0wRR9HHECVBDLtS6TmJj0ZtW08JwV0S',
    'QHq/71psLtaxsU9zDA39IIIBC0pz7qf5jZwZ+/ytwr2SSkAoJsnovsXN2SAABEdq6+J9BXBSgAAKjeBQg9BCgGelLUkTA2xS7m9td+9onq55xi',
    'Mp0wyZCpBg0AAA==',
  ].join(''),
  'base64',
);

// A tone of 0.4 seconds.
// 16,000 Hz
export const MP3 = Buffer.from(
  [
    'SUQzBAAAAAAACgAAAAAAAAAAAAD/81jAAAAAAAAAAAAASW5mbwAAAA8AAAAOAAAEpAA2NjY2NjY2RUVFRUVFRVVVVVVVVVVkZGRkZGRkdHR0dH',
    'R0dIODg4ODg4OTk5OTk5OToqKioqKioqKysrKysrKywcHBwcHBwdHR0dHR0dHg4ODg4ODg8PDw8PDw8P////////8AAAAATGF2ZiBsYW1lAAAA',
    'AAAAAAAAAAAAJARAAAAAAAAABKTAlhOTAAAAAAAAAAAAAAD/8yjEAAuwPrh/QxgCKclA22ADu7u5xAMDAwMDFh9EoCFYPg+D9QIOy4f///gN+k',
    'EOAz+kEOA38MdPu6VAUWi26HJeYhJhqwL/8yjEDA/Y6oABnFAAZiAIme2oGGIQQ0yWFCyQcFIfW3QAGgCQCv4ggvguiH/HoqkQ+H3/mmkKA1+J',
    'QkDTfyp1StOE16HgoAn/8yjEBwzIVjwB3gAAmBIBiYLAXJgHiMmCwAEYCQhJpYKdGt2P8YiYbBhQghIfmAAAaHAMrud10pFVir3r0QPCA4Y1A5',
    'rIvHP/8yjEDg+gWiAA5/hAkOHQVIYFGGBGDLuARhXgdwYZjpKhhwklgTCoRCgAUsW++V/5//q//0/p//r6O7T+tX2bGooKhQscMHf/8yjECg/A',
    'WiAA17gkzAsHsMGckIwIglzFyBMOZuE4+lA3j6IbCLoLL8SNAQNwMEEEjI45v7P+r//Z//R+vo/K9uuNQ6/TLUf/8yjEBg0AWjAA37ZA4wwJNR',
    'kjktA7yFMM4bEzbfBzUgH/OjlDPEExkcMECS/z6y5+Zdz7v///2f//667sLDl/DAoNMPDgz3T/8yjEDQ/wWiQA5/hAU29YwimmBHg85jIidCZN',
    'GFCnHFgZnJZiwRGFQiYIAwCAaRbBIvz7/+r///o/X+vp/X+thl9m4rBCgHD/8yjECA6AWiwA57hASLjEkrMk3U02ljEfE8NiqcY5URUjlBlM6i',
    'oxwDwEMhYGrPeN9qXL7v+r//b///r//+uzI4EZOiIDic3/8yjECQ0wWjAA3/ZAeLDrwQ7NWMBVBvjA50JwwZQIqMDnSqhEA+WApDmrY4j30Xft',
    '/////p//r6GtJXgX2MAALiMwQ8jFMeP/8yjEDwyQVjQA57ZAAhBMLIBo090SDeOBmPlARqkIkceGBoDToaxE6n////////tVppbFndXUYEAmbt',
    'RtU0cUvmEwKOZTtyL/8yjEFwwYWjgA37RAZ9gwZ99RqFZjSAEAqZRGeitrn////////WoOL7qBqDqnkYXAUwaDEuGYFBIarWya3kyYlhyYWgqh',
    'XDT/8yjEIRPgnlwJXRgAsSKWoxGIYjF6vT9DgYGBi4iaAAgMCc+D4PqDBQEHCd4Pn5woGOD/KHOJ35Q5wfqEMBAYIYYAABaCF6n/8yjEDA/48p',
    'B1k4AARthG4GnxijgeSCO2XgBQWBDGiLeMyLOHLJ7/JkoGpeM//SLpxi8d/KsCv8qwKoZ/x6GD0UxBTUUzLjH/8yjEBwAAA0gBwAAAMDBVVVVV',
    'VVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVU=',
  ].join(''),
  'base64',
);
// In an Ogg file
export const OPUS = Buffer.from(
  [
    'T2dnUwACAAAAAAAAAAAAAAAAAAAAAAIotXIBE09wdXNIZWFkAQE4AYC7AAAAAABPZ2dTAAAAAAAAAAAAAAAAAAABAAAASZW+VAEuT3B1c1RhZ3',
    'MGAAAAZmZtcGVnAQAAABQAAABlbmNvZGVyPUxhdmMgbGlib3B1c09nZ1MABDhMAAAAAAAAAAAAAAIAAAAni3a+FRkVEBMREhISFBESERIRExQR',
    'EBIRDwiCiDP3oeqH/9lxR9TF4Y3xkv4aIahBmKAIoLI7JjQ/OZIrckHJlK5bem2D4EAInI+rMAvSEgd8MLE4lHMcCJyMPlC/ODpAmzLLqnqzHo',
    'mhIAicj6swC9IR8Jz03iyOkWuMCJyMPlC/NlCJtIXZ6XWTuNWUCJyMPlC/X6o+qRdKoJSbyq2oCJyMPlC/NlCIRhR8f6D/pZOACJyMPlC/NlCI',
    'bHwgqOTkzkDAJyAInI+rMAvSEfCfOmt5mqVN+AicjD5QvzZQiGaMBszfTvyiYAicj6swC9ISB3s+nc7uQVW0CJyPqzAL0hHwoZQLhoQrHn3gCJ',
    'yPqzAL0hHwoYGBM9N8n6kInIw+UL82UIhm2PAesv0n0QhgCJyMPlC/NlCHHqKs03RHr9XMljgInI+rMAvSEfCc4HqYpw+j2Aicj6swC9IR8J8y',
    'VNJgWgwInIw+UL82UIm0XMhpuzkFZ6gInIw+UL/Jq6ovWrRmirojsAgGA3CkZ5CEy1oAihAPzg==',
  ].join(''),
  'base64',
);
