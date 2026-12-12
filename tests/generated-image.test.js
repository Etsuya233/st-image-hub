import assert from 'node:assert/strict';
import test from 'node:test';
import { encodeMetadata, prepareGeneratedImage } from '../src/generated-image.js';
import { createThumbnail } from '../src/thumbnails.js';

test('upload a large Base64 original unchanged without fetching or reading it back', async t => {
    t.mock.method(globalThis, 'fetch', () => assert.fail('unexpected fetch'));
    const bytes = Buffer.alloc(8 * 1024 * 1024, 0xfb);
    const url = `data:image/png;base64,${bytes.toString('base64')}`;
    const image = await prepareGeneratedImage(url);
    assert.equal(image.format, 'png');
    assert.equal(image.thumbnailSource, url);
    assert.ok(bytes.equals(Buffer.from(image.base64, 'base64')));
});

test('keep each supported data URL and its exact padding for ST', async t => {
    t.mock.method(globalThis, 'fetch', () => assert.fail('unexpected fetch'));
    for (const [type, format, base64] of [
        ['png', 'png', 'AA=='], ['JPEG', 'jpg', '+/8='],
        ['webp', 'webp', 'AAAA'], ['gif', 'gif', '/w=='],
    ]) {
        const url = `data:image/${type};base64,${base64}`;
        assert.deepEqual(await prepareGeneratedImage(url), { base64, format, thumbnailSource: url });
    }
});

function installFileReader(t) {
    globalThis.FileReader = class {
        async readAsDataURL(blob) {
            const bytes = Buffer.from(await blob.arrayBuffer());
            this.result = `data:${blob.type};base64,${bytes.toString('base64')}`;
            this.onload();
        }
    };
    t.after(() => { delete globalThis.FileReader; });
}

test('remote image is fetched once and its original Blob supplies the thumbnail', async t => {
    installFileReader(t);
    const blob = new Blob([new Uint8Array([0xfb, 0xff])], { type: 'image/jpeg' });
    const request = t.mock.method(globalThis, 'fetch', async () => ({ ok: true, blob: () => blob }));
    const image = await prepareGeneratedImage('https://example.test/image.jpg');
    assert.equal(request.mock.callCount(), 1);
    assert.equal(image.thumbnailSource, blob);
    assert.equal(image.format, 'jpg');
    assert.equal(image.base64, '+/8=');
});

test('browser decoding still normalizes escaped, line-wrapped and unpadded data', async t => {
    installFileReader(t);
    for (const text of ['%2B%2F8%3D', '+/\r\n8=', '+/8']) {
        const image = await prepareGeneratedImage(`data:image/png;base64,${text}`);
        assert.equal(image.base64, '+/8=');
        assert.ok(image.thumbnailSource instanceof Blob);
    }
});

test('reject invalid Base64, unsupported formats and failed downloads before upload', async t => {
    for (const text of ['A=A=', 'A===', '+/8?', 'AAAA====']) {
        await assert.rejects(prepareGeneratedImage(`data:image/png;base64,${text}`));
    }
    await assert.rejects(prepareGeneratedImage('data:image/svg+xml;base64,AAAA'), /不支持/);
    t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 404 }));
    await assert.rejects(prepareGeneratedImage('https://example.test/missing.png'), /下载生成图片失败：404/);
});

test('thumbnail decode failure releases the image and only revokes owned Blob URLs', async t => {
    const revoked = t.mock.method(URL, 'revokeObjectURL');
    const inputs = [];
    const image = {
        set src(value) { inputs.push(value); this.onerror(); },
        removeAttribute(name) { assert.equal(name, 'src'); this.removed = true; },
    };
    const doc = { createElement: tag => tag === 'img' ? image : {} };
    const url = 'data:image/png;base64,AAAA';
    for (const source of [url, new Blob()]) {
        image.removed = false;
        await assert.rejects(createThumbnail(source, doc), /无法解码/);
        assert.ok(image.removed);
    }
    assert.equal(inputs[0], url);
    assert.match(inputs[1], /^blob:/);
    assert.deepEqual(revoked.mock.calls.map(call => call.arguments[0]), [inputs[1]]);
});

test('large Unicode snapshots round-trip through the JSON upload body', () => {
    const record = { prompt: '夜晚 🌃', source: { chat: { message: '日记 👋'.repeat(80000) } } };
    assert.equal(encodeMetadata(record), Buffer.from(JSON.stringify(record)).toString('base64'));
});
