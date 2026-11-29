// Segment bytes some streaming hosts disguise, put right before the downloader looks at them.
// From vid-downloader: its ffmpeg build's skip_png_bytes ("Skip PNG wrapper at start of each
// segment") and its worker's XOR de-obfuscation of MPEG-TS (offscreen/libav-entry.js R(): the TS
// sync byte 0x47 at offsets 0/188/376/564 reads 0xB8 when every byte is XORed with 0xFF).
// Both checks look for the MPEG-TS packet pattern, so real fMP4/TS segments pass unchanged.

const TS_PACKET = 188;

function tsAt(b, k) {
  return b[k] === 0x47 && b[k + TS_PACKET] === 0x47 && b[k + 2 * TS_PACKET] === 0x47;
}

function looksLikeImage(b) {
  return (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) // PNG
    || (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) // JPEG
    || (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) // GIF8
    || (b[0] === 0x42 && b[1] === 0x4d); // BMP
}

// Returns the bytes as the player/muxer should see them (the same array when nothing applies)
export function unwrapSegment(b) {
  if (!b || b.length < 4 * TS_PACKET) return b;
  if ([0, 188, 376, 564].every(k => b[k] === 0xb8)) {
    const out = new Uint8Array(b.length);
    for (let i = 0; i < b.length; i++) out[i] = b[i] ^ 0xff;
    return out;
  }
  if (!tsAt(b, 0) && looksLikeImage(b)) {
    const limit = Math.min(b.length - 3 * TS_PACKET, 1024 * 1024);
    for (let k = 1; k < limit; k++) if (tsAt(b, k)) return b.subarray(k);
  }
  return b;
}
