// Photos are made small before they are kept: a phone's are several megabytes,
// the guide shows them a few hundred pixels wide, and every one ends up in the
// repository for good. Redrawing also drops where and when it was taken.

const maxSide = 1400;
const maxBytes = 600_000;

/** @returns {Promise<string>} a JPEG as a data: URL; rejects if it can't be read */
export async function shrinkImage(file) {
  const bitmap = await createImageBitmap(file);
  try {
    let scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
    for (;;) {
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const pen = canvas.getContext('2d');
      // A JPEG has no transparency, which would otherwise come out black.
      pen.fillStyle = '#fff';
      pen.fillRect(0, 0, canvas.width, canvas.height);
      pen.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const url = canvas.toDataURL('image/jpeg', 0.82);
      if (url.length * 0.75 <= maxBytes) return url;
      scale *= 0.8;
    }
  } finally {
    bitmap.close();
  }
}
