/**
 * @fileoverview Image validation and thumbnail generation using sharp.
 * Prevents blank/corrupt payloads and pixel-bomb DoS before DB storage or ML decoding.
 */
import sharp from 'sharp';

const ALLOWED_FORMATS = new Set(['jpeg', 'png', 'webp', 'heif']);
const MAX_INPUT_PIXELS = 25_000_000;
const MAX_IMAGE_BYTES = 6 * 1024 * 1024;

export function stripBase64Prefix(b64) {
  if (typeof b64 !== 'string') return '';
  const trimmed = b64.trim();
  if (trimmed.startsWith('data:') && trimmed.includes(',')) {
    return trimmed.split(',', 2)[1];
  }
  return trimmed;
}

/**
 * Decodes a base64 image, verifies format and minimum dimensions via sharp.
 * @param {string} imageBase64
 * @param {{ minWidth?: number, minHeight?: number }} [opts]
 */
export async function validateUploadedImageBase64(
  imageBase64,
  { minWidth = 480, minHeight = 480 } = {}
) {
  const rawB64 = stripBase64Prefix(imageBase64);
  if (!rawB64 || rawB64.length < 100) {
    return { ok: false, reason: 'Invalid photo' };
  }

  const buf = Buffer.from(rawB64, 'base64');
  if (buf.length === 0 || buf.length > MAX_IMAGE_BYTES) {
    return { ok: false, reason: 'Invalid photo size' };
  }

  const meta = await sharp(buf, { limitInputPixels: MAX_INPUT_PIXELS })
    .metadata()
    .catch(() => null);

  if (
    !meta ||
    !meta.format ||
    !ALLOWED_FORMATS.has(meta.format) ||
    !meta.width ||
    !meta.height ||
    meta.width < minWidth ||
    meta.height < minHeight
  ) {
    return { ok: false, reason: 'Invalid photo' };
  }

  return { ok: true, rawB64, buffer: buf, meta };
}

/**
 * Generates a lightweight JPEG thumbnail base64 string for teacher evidence gallery.
 * @param {string} rawBase64
 * @param {{ width?: number, quality?: number }} [opts]
 */
export async function createThumbnailBase64(
  rawBase64,
  { width = 360, quality = 68 } = {}
) {
  const buf = Buffer.from(stripBase64Prefix(rawBase64), 'base64');
  const thumbBuf = await sharp(buf, { limitInputPixels: MAX_INPUT_PIXELS })
    .rotate()
    .resize({ width, withoutEnlargement: true })
    .jpeg({ quality, mozjpeg: true })
    .toBuffer();
  return thumbBuf.toString('base64');
}
