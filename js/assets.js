// Obsidian-style attachment helpers: images, audio, video, PDF, Word/Office, text, and arbitrary files.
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

export function isWordMime(mime = '', name = '') {
  return /word|opendocument\.text|rtf/i.test(mime) || /\.(doc|docx|odt|rtf)$/i.test(name);
}

export function isSheetMime(mime = '', name = '') {
  return /spreadsheet|excel/i.test(mime) || /\.(xls|xlsx|ods)$/i.test(name);
}

export function isSlideMime(mime = '', name = '') {
  return /presentation|powerpoint/i.test(mime) || /\.(ppt|pptx|odp)$/i.test(name);
}

export function isArchiveMime(mime = '', name = '') {
  return /zip|rar|7z|compressed|tar/i.test(mime) || /\.(zip|rar|7z|tar|gz)$/i.test(name);
}

export function isTextMime(mime = '', name = '') {
  return /^text\//i.test(mime) || /\.(txt|md|json|csv|xml|yaml|yml|ini|log|rpy)$/i.test(name);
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

export function dataUrlToBlobUrl(dataUrl = '', fallbackMime = 'application/octet-stream') {
  const str = String(dataUrl || '');
  const match = str.match(/^data:([^;,]+)?(?:;base64)?,(.*)$/s);
  const mime = (match && match[1]) || fallbackMime;
  const b64 = (match && match[2]) || dataUrlToBase64(str);
  const binary = atob(b64.replace(/\s+/g, ''));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const blob = new Blob([bytes], { type: mime });
  return URL.createObjectURL(blob);
}

export function decodeTextDataUrl(dataUrl = '') {
  try {
    const b64 = dataUrlToBase64(dataUrl).replace(/\s+/g, '');
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return new TextDecoder('utf-8').decode(bytes);
  } catch {
    return '';
  }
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
    doc: 'application/msword',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    odt: 'application/vnd.oasis.opendocument.text',
    rtf: 'application/rtf',
    xls: 'application/vnd.ms-excel',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    ods: 'application/vnd.oasis.opendocument.spreadsheet',
    ppt: 'application/vnd.ms-powerpoint',
    pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    odp: 'application/vnd.oasis.opendocument.presentation',
    txt: 'text/plain',
    md: 'text/markdown',
    json: 'application/json',
    csv: 'text/csv',
    zip: 'application/zip'
  };
  return map[ext] || 'application/octet-stream';
}

export function getAssetTypeLabel(mime = '', name = '') {
  if (isImageMime(mime, name)) return 'Фото';
  if (isAudioMime(mime, name)) return 'Аудио';
  if (isVideoMime(mime, name)) return 'Видео';
  if (isPdfMime(mime, name)) return 'PDF';
  if (isWordMime(mime, name)) return 'Word';
  if (isSheetMime(mime, name)) return 'Таблица';
  if (isSlideMime(mime, name)) return 'Презентация';
  if (isArchiveMime(mime, name)) return 'Архив';
  if (isTextMime(mime, name)) return 'Текст';
  return 'Файл';
}
