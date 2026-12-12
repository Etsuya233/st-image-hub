import { defaultSettings } from './defaults.js';

export function imageErrorDetail(data, responseText) {
  const candidate = [data?.error?.message, data?.error, data?.detail, data?.message, data, data == null && responseText]
    .find(value => typeof value === 'string' && value.length);
  if (!candidate || candidate.length > 1200 || /data:image\//i.test(candidate)) return '无简短错误说明';
  return candidate;
}

function looksLikeImageUrl(text) {
  return /^data:image\//i.test(text)
    || /^blob:/i.test(text)
    || /^https?:\/\//i.test(text)
    || /^\/[^/\s][^\s]*\.(png|jpe?g|webp|gif|bmp|svg)(\?|#|$)/i.test(text);
}

const base64Fields = new Set(['b64_json', 'base64', 'image_base64']);

/** The default fallback matches Markdown in decoded strings. A custom pattern
 * can also target JSON syntax, so only that case needs the raw JSON text. */
export function parseImageResponse(data, responseText, regex) {
  const urls = [];
  const seen = new Set();

  function push(value, source) {
    if (typeof value !== 'string') return;
    const url = value.trim();
    if (looksLikeImageUrl(url) && !seen.has(url)) {
      seen.add(url);
      urls.push({ url, source });
    }
  }

  function pushBase64(value, source) {
    const text = value.trim();
    if (!text) return;
    push(/^data:image\//i.test(text) ? text : 'data:image/png;base64,' + text, source);
  }

  function extract(text, source) {
    for (const match of text.matchAll(regex)) {
      if (match[1]) push(match[1], source);
    }
  }

  function visit(node, path = []) {
    if (path.length > 8 || node == null) return;
    if (typeof node === 'string') {
      const key = path.at(-1) ?? '';
      const source = path.join('.') || 'text';
      if (/b64|base64/i.test(key) && node.length > 100 && !/[^A-Za-z0-9+/=\s]/.test(node)) {
        pushBase64(node.replace(/\s+/g, ''), source);
        return;
      }
      if (/^data:image\//i.test(node.trimStart())) {
        push(node, source);
        return;
      }
      if ((!path.length && !/\s/.test(node.trim())) || /url|uri|src|image|href|file/i.test(key)) push(node, source);
      extract(node, source + ' markdown');
      return;
    }
    if (typeof node !== 'object') return;
    if (Array.isArray(node)) {
      node.forEach((item, index) => visit(item, [...path, index]));
      return;
    }
    // Preserve the original order for mixed URL/Base64 responses. Never run
    // a Markdown expression over megabytes of structured image data.
    if (node.url) push(node.url, [...path, 'url'].join('.'));
    if (node.image_url?.url) push(node.image_url.url, [...path, 'image_url.url'].join('.'));
    for (const key of base64Fields) {
      if (typeof node[key] === 'string') pushBase64(node[key], [...path, key].join('.'));
    }
    for (const [key, child] of Object.entries(node)) {
      if (typeof child === 'string' && base64Fields.has(key)) continue;
      visit(child, [...path, key]);
    }
  }

  if (data == null) {
    visit(responseText);
  } else {
    visit(data);
    if (regex.toString() !== defaultSettings.responseImageRegex) extract(responseText, 'response text markdown');
  }
  return urls;
}
