export const IMAGE_LIMITS = { count: 4, bytes: 5 * 1024 * 1024 };

const SIGNATURES = {
  'image/png': (b) => b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47,
  'image/jpeg': (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  'image/gif': (b) => b.length > 6 && b.subarray(0, 3).toString('latin1') === 'GIF',
  'image/webp': (b) => b.length > 12 && b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP',
};

function failure(message) {
  const error = new Error(message);
  error.status = 400;
  return error;
}

// Accepts [{ name, mimeType, data(base64) }]; the declared type must match the file's real signature.
export function validateImages(input) {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input) || input.length > IMAGE_LIMITS.count) throw failure(`Attach at most ${IMAGE_LIMITS.count} images.`);
  return input.map((image, index) => {
    const check = SIGNATURES[image?.mimeType];
    if (!check) throw failure('Only PNG, JPEG, GIF and WebP images can be attached.');
    if (typeof image.data !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(image.data)) throw failure('The image data is not valid.');
    const bytes = Buffer.from(image.data, 'base64');
    if (bytes.length === 0 || bytes.length > IMAGE_LIMITS.bytes) throw failure(`Each image must be under ${IMAGE_LIMITS.bytes / 1048576} MB.`);
    if (!check(bytes)) throw failure('The file contents do not match the image type.');
    const name = typeof image.name === 'string' ? image.name.replace(/[^\w .()-]/g, '').slice(0, 60).trim() : '';
    return { name: name || `image-${index + 1}`, mimeType: image.mimeType, data: image.data, size: bytes.length };
  });
}

export function toAttachments(images) {
  return images.map((image) => ({ type: 'blob', data: image.data, mimeType: image.mimeType, displayName: image.name }));
}
