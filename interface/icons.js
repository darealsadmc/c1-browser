// The drawings of the page, made for it: 16 by 16, in lines. They take the colour of the text around them.
const ICONS = {
  Overview: 'M2.5 13.5v-5M6.2 13.5v-11M9.8 13.5v-8M13.5 13.5V10',
  Network: 'M5 13.5v-11M2.5 5 5 2.5 7.5 5M11 2.5v11M8.5 11l2.5 2.5 2.5-2.5',
  API: 'M8 1.5v4M8 10.5v4M1.5 8h4M10.5 8h4M8 7.9v.2',
  Fingerprint:
    'M4 13c-1-3-1.4-9 4-9s5 6 4 9M6.5 13.5c-.6-3-1-7 1.5-7s2 4 1.7 7.2M8 9v5M2.6 6.2C4.2 1.2 11.8 1.2 13.4 6.2',
  Scripts: 'M3.5 1.5h6l3 3v10h-9zM9.5 1.5v3h3',
  Code: 'M5.5 4 1.5 8l4 4M10.5 4l4 4-4 4',
  Execution: 'M3 1.5v11h4M3 6.5h4M9.5 6.5h4.5M9.5 12.5h4.5M5.5 2.5H11',
  Trace: 'M2 3.5h1.5M6 3.5h8M2 8h1.5M6 8h5M2 12.5h1.5M6 12.5h7',
  Timeline: 'M1.5 3.5H8M5 8h7M9 12.5h5.5M1.5 8h1M1.5 12.5h1M5 12.5h1M11 3.5h1',
  VM: 'M4.5 4.5h7v7h-7zM6.5 1.5v3M9.5 1.5v3M6.5 11.5v3M9.5 11.5v3M1.5 6.5h3M1.5 9.5h3M11.5 6.5h3M11.5 9.5h3',
  Console: 'M1.5 2.5h13v11h-13zM4 6l2.5 2.2L4 10.4M8.5 10.5H12',
  Diff: 'M5 2.5v6M2 5.5h6M8.5 12.5H14',
  Search: 'M11 6.7a4.3 4.3 0 1 1-8.6 0 4.3 4.3 0 0 1 8.6 0M9.9 9.9l4 4',
  Recordings: 'M1.5 3.5h4.5l1.5 2h7v7.5h-13z',
  Bytes: 'M2.5 3.5v3.5M2 13h1M2.5 9.5v3.5M6 3.5h2.5V7H6zM11.5 3.5V7M6.5 9.5V13M9.5 9.5H12V13H9.5z',
  Breakpoints: 'M5.5 2h5L14 5.5v5L10.5 14h-5L2 10.5v-5zM5.5 8h5',
  Agents: 'M3 5.5h10V13H3zM8 5.5V2.5M6 8.5V10M10 8.5V10M1 8.5V10M15 8.5V10',
  Chat: 'M2 2.5h12v8.5H8l-3.5 3V11H2zM5 5.5h6M5 8h4',
  Fold: 'M2 3h12v10H2zM6.5 3v10',
  Microphone: 'M5.7 4.3a2.3 2.3 0 0 1 4.6 0v3.4a2.3 2.3 0 0 1-4.6 0zM3.3 7.3a4.7 4.7 0 0 0 9.4 0M8 12v2.5M5.5 14.5h5',
  'No microphone':
    'M5.7 6V4.3a2.3 2.3 0 0 1 4.6 0v3.4M9.3 9.6a2.3 2.3 0 0 1-3.6-1.9M3.3 7.3a4.7 4.7 0 0 0 7.6 3.7M8 12v2.5M5.5 14.5h5M2 2l12 12',
  Headset: 'M2.5 9.5V8a5.5 5.5 0 0 1 11 0v1.5M2.5 9h2.3v3.6H2.5zM11.2 9h2.3v3.6h-2.3zM12.4 12.6c0 1.3-1.2 1.9-3.4 1.9',
  Headphones: 'M2.5 9.5V8a5.5 5.5 0 0 1 11 0v1.5M2.5 9h2.3v4.2H2.5zM11.2 9h2.3v4.2h-2.3z',
  Speakers: 'M2 6h2.6L8 3v10l-3.4-3H2zM10.3 5.6a3.4 3.4 0 0 1 0 4.8M12.3 3.6a6.2 6.2 0 0 1 0 8.8',
  Send: 'M8 13.5v-11M3.5 7 8 2.5 12.5 7',
  Stop: 'M4.5 4.5h7v7h-7z',
  Done: 'M2.5 8.5l3.5 3.5 7.5-8',
  Delete: 'M2.5 4h11M6 4V2.3h4V4M4 4l.7 9.7h6.6L12 4M6.7 6.7v4.3M9.3 6.7v4.3',
  New: 'M8 2.5v11M2.5 8h11',
};
const SVG = 'http://www.w3.org/2000/svg';
export function icon(name) {
  const node = document.createElementNS(SVG, 'svg');
  const path = document.createElementNS(SVG, 'path');
  node.setAttribute('viewBox', '0 0 16 16');
  node.setAttribute('aria-hidden', 'true');
  path.setAttribute('d', ICONS[name]);
  node.append(path);
  return node;
}
