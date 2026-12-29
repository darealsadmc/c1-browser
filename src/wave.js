// The outline of a sound: the lowest and the highest value of each stretch, between -1 and 1.
const PCM = 1;
const FLOAT = 3;
const EXTENSIBLE = 0xfffe; // The real code stands further in

export function outlineOf(at, length, parts) {
  const low = new Float32Array(Math.min(parts, length));
  const high = new Float32Array(low.length);
  for (let part = 0; part < low.length; part++) {
    const [from, to] = [Math.floor((part * length) / low.length), Math.floor(((part + 1) * length) / low.length)];
    let [least, most] = [Infinity, -Infinity];
    for (let n = from; n < to; n++) {
      const value = at(n);
      if (value < least) least = value;
      if (value > most) most = value;
    }
    [low[part], high[part]] = [least, most];
  }
  return { low, high };
}

const READERS = {
  [`${PCM} 8`]: (v, at) => (v.getUint8(at) - 128) / 128,
  [`${PCM} 16`]: (v, at) => v.getInt16(at, true) / 2 ** 15,
  [`${PCM} 24`]: (v, at) => (v.getUint16(at, true) + v.getInt8(at + 2) * 65_536) / 2 ** 23,
  [`${PCM} 32`]: (v, at) => v.getInt32(at, true) / 2 ** 31,
  [`${FLOAT} 32`]: (v, at) => v.getFloat32(at, true),
  [`${FLOAT} 64`]: (v, at) => v.getFloat64(at, true),
};

/**
 * A WAV file without a decoder: { rate, channels, bits, seconds, low, high } of its first channel, without `low` and
 * `high` when its samples are packed. Nothing when the bytes are cut before the samples.
 */
export function waveOf(bytes, parts) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let form;
  for (let at = 12; at + 8 <= bytes.length;) {
    const name = v.getUint32(at);
    const size = v.getUint32(at + 4, true);
    const from = at + 8;
    if (name === 0x666d7420 && from + 16 <= bytes.length) {
      const code = v.getUint16(from, true);
      const isLong = code === EXTENSIBLE && size >= 26 && from + 26 <= bytes.length;
      const [channels, rate] = [v.getUint16(from + 2, true), v.getUint32(from + 4, true)];
      const each = v.getUint32(from + 8, true);
      const [block, bits] = [v.getUint16(from + 12, true), v.getUint16(from + 14, true)];
      form = { code: isLong ? v.getUint16(from + 24, true) : code, channels, rate, each, block, bits };
    }
    if (name === 0x64617461 && form?.block && form.each) {
      const { channels, rate, each, block, bits } = form;
      const head = { rate, channels, bits, seconds: size / each };
      const read = READERS[`${form.code} ${bits}`];
      const length = Math.floor(Math.min(size, bytes.length - from) / block);
      if (!read || !length || (bits / 8) * channels > block) return head;
      return { ...head, ...outlineOf((n) => read(v, from + n * block), length, parts) };
    }
    at = from + size + (size % 2);
  }
  return undefined;
}
