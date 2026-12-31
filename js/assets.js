// Obsidian-style attachment helpers: images, audio, video, PDF, and arbitrary files.
// Stored cleanly under assets/ in IndexedDB & synced as binary files to the private backup repo.

export const MAX_ASSET_BYTES = 100 * 1024 * 1024; // 100 MB (GitHub hard limit without LFS)
export const GITHUB_WARN_BYTES = 70 * 1024 * 1024; // >70 MB may hit base64 REST payload limit

export function isAssetPath(path = '') {
  return String(path).startsWith('assets/');
}

export function isImageMime(mime = '', name = '') {
  return /^image\//i.test(mime) || /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i.test(name);
}

export function isAudioMime(mime = '', name = '') {
  return /^audio\//i.test(mime) || /\.(mp3|wav|ogg|m4a|flac|aac|opus)$/i.test(name);
}

export function isVideoMime(mime = '', name = '') {
  return /^video\//i.test(mime) || /\.(mp4|webm|mov|mkv|ogv)$/i.test(name);
}

export function isPdfMime(mime = '', name = '') {
  return /^application\/pdf$/i.test(mime) || /\.pdf$/i.test(name);
}

export function isTextMime(mime = '', name = '') {
  return /^text\//i.test(mime) || /\.(txt|json|csv|xml|yaml|yml|ini|log|rpy)$/i.test(name);
}

export function formatBytes(bytes = 0) {
  if (bytes < 1024) return `${bytes} Б`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} КБ`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} МБ`;
}

export function sanitizeFileName(rawName = 'file') {
  const parts = String(rawName).split(/[\\/]/).pop().split('.');
  const ext = parts.length > 1 ? '.' + parts.pop().toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8) : '';
  const base = parts
    .join('_')
    .replace(/[^\p{L}\p{N}_-]+/gu, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48) || 'file';
  return `${base}${ext}`;
}

export function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('Не удалось прочитать файл'));
    reader.readAsDataURL(file);
  });
}

export function dataUrlToBase64(dataUrl = '') {
  const idx = String(dataUrl).indexOf(',');
  return idx >= 0 ? dataUrl.slice(idx + 1) : String(dataUrl);
}

export function guessMimeFromName(name = '') {
  const ext = (String(name).split('.').pop() || '').toLowerCase();
  const map = {
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    webp: 'image/webp',
    svg: 'image/svg+xml',
    mp3: 'audio/mpeg',
    wav: 'audio/wav',
    ogg: 'audio/ogg',
    m4a: 'audio/mp4',
    flac: 'audio/flac',
    mp4: 'video/mp4',
    webm: 'video/webm',
    pdf: 'application/pdf',
    txt: 'text/plain',
    json: 'application/json',
    csv: 'text/csv'
  };
  return map[ext] || 'application/octet-stream';
}

export function getAssetTypeLabel(mime = '', name = '') {
  if (isImageMime(mime, name)) return 'Фото';
  if (isAudioMime(mime, name)) return 'Аудио';
  if (isVideoMime(mime, name)) return 'Видео';
  if (isPdfMime(mime, name)) return 'PDF';
  if (isTextMime(mime, name)) return 'Текст';
  return 'Файл';
}
