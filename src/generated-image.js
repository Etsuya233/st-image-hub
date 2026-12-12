import { blobToDataUrl } from './thumbnails.js';

const formats = new Map([
    ['image/png', 'png'],
    ['image/jpeg', 'jpg'],
    ['image/webp', 'webp'],
    ['image/gif', 'gif'],
]);

// ST accepts raw Base64. Only bypass the browser's data URL decoder for
// standard, padded payloads. Searching for the first exception avoids a
// repeated regex group and does not allocate a decoded copy of the image.
function isStandardBase64(text) {
    if (!text.length || text.length % 4 !== 0) return false;
    const end = text.search(/[^A-Za-z0-9+/]/);
    return end === -1
        || (end === text.length - 1 && text.endsWith('='))
        || (end === text.length - 2 && text.endsWith('=='));
}

export async function prepareGeneratedImage(url) {
    const header = /^data:(image\/[a-z]{1,16});base64,/i.exec(url);
    if (header) {
        const format = formats.get(header[1].toLowerCase());
        const base64 = url.slice(header[0].length);
        if (format && isStandardBase64(base64)) {
            return { base64, format, thumbnailSource: url };
        }
    }

    // Remote URLs need a single download. Keep the original Blob for
    // thumbnail generation, also for escaped or line-wrapped data URLs.
    const response = await fetch(url);
    if (!response.ok) throw new Error(`下载生成图片失败：${response.status}`);
    const blob = await response.blob();
    const format = formats.get(blob.type);
    if (!format) throw new Error(`不支持的生成图片类型：${blob.type}`);
    const dataUrl = await blobToDataUrl(blob);
    return { base64: dataUrl.slice(dataUrl.indexOf(',') + 1), format, thumbnailSource: blob };
}

export function encodeMetadata(record) {
    const bytes = new TextEncoder().encode(JSON.stringify(record));
    if (bytes.toBase64) return bytes.toBase64();

    // Older WebViews need a binary string. Bound each call's argument count
    // even when the record includes a complete character or chat snapshot.
    let binary = '';
    for (let i = 0; i < bytes.length; i += 8192) {
        binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
    }
    return btoa(binary);
}
