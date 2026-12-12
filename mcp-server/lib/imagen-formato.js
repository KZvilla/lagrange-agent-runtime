/**
 * FEAT-246 — Qué imagen es (JPEG, PNG o WebP) y cuánto mide, mirando sus bytes. Lo usan `agy_image` (FEAT-189, de donde
 * salió) y el taller, que lee fotos del disco para restaurarlas.
 */
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function formatoDeImagen(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpeg';
  if (buf.slice(0, 8).equals(PNG_SIG)) return 'png';
  if (buf.slice(0, 4).toString('ascii') === 'RIFF' && buf.slice(8, 12).toString('ascii') === 'WEBP') return 'webp';
  return null;
}

function dimensionesJpeg(buf) {
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) { i++; continue; }
    const marcador = buf[i + 1];
    if (marcador === 0xd8 || marcador === 0xd9) { i += 2; continue; }
    if (marcador >= 0xd0 && marcador <= 0xd7) { i += 2; continue; }
    const largo = buf.readUInt16BE(i + 2);
    if (largo < 2) return null;
    // SOF0..SOF15, salvo DHT (C4), JPG (C8) y DAC (CC).
    if (marcador >= 0xc0 && marcador <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marcador)) {
      if (i + 8 >= buf.length) return null;
      return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
    }
    i += 2 + largo;
  }
  return null;
}

function dimensionesWebp(buf) {
  if (buf.length < 30) return null;
  const fourcc = buf.slice(12, 16).toString('ascii');
  if (fourcc === 'VP8X') {
    return {
      width: 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16)),
      height: 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16))
    };
  }
  if (fourcc === 'VP8L' && buf.length >= 25 && buf[20] === 0x2f) {
    const bits = buf.readUInt32LE(21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
  }
  if (fourcc === 'VP8 ' && buf.length >= 30
    && buf[23] === 0x9d && buf[24] === 0x01 && buf[25] === 0x2a) {
    return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
  }
  return null;
}

function dimensionesDeImagen(buf, formato) {
  if (formato === 'jpeg') return dimensionesJpeg(buf);
  if (formato === 'png' && buf.length >= 24) {
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }
  if (formato === 'webp') return dimensionesWebp(buf);
  return null;
}

module.exports = { PNG_SIG, formatoDeImagen, dimensionesDeImagen };
