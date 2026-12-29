/** What became of a place on the other side: `places` there, and whether they are exactly what was chosen. */
export function besideText({ places, isExact, isMade }) {
  if (!places.length) return isMade ? 'written by C1' : 'nothing left of it';
  const what = isMade ? 'written by C1 for what stands there' : !isExact && 'nearest part';
  return [places.length > 1 && `${places.length} copies`, what].filter(Boolean).join(', ');
}
