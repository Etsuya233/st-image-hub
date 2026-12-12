import assert from 'node:assert/strict';
import test from 'node:test';
import { createGalleryIndex, previewFields, readBatches, thumbnailUrl } from '../src/gallery-index.js';

function record(id, day = 1) {
    return {
        id,
        imagePath: '/user/images/open-image2/' + id + '.png',
        prompt: 'preview ' + id,
        startedAt: new Date(2026, 1, day).toISOString(),
        savedAt: new Date(2026, 1, day + 1).toISOString(),
        source: {
            chat: { message: 'private chat' },
            persona: { id: 'p', name: 'user', settings: { private: true } },
            characters: [{ id: 'c', name: 'character', snapshot: { private: true } }],
        },
        references: [{ fileName: 'reference.png' }],
        submittedPrompt: 'private prompt',
        generationMs: 345,
    };
}

function fixture() {
    const files = new Map([['a.png', record('a')], ['b.png', record('b', 2)]]);
    const reads = [];
    const index = createGalleryIndex({
        account: () => 'user',
        listNames: () => [...files.keys()],
        readRecord: async name => {
            reads.push(name);
            if (!files.get(name)) throw new Error('missing JSON');
            return files.get(name);
        },
    });
    return { files, reads, index };
}

test('preview returns exactly five fields, internal index holds no snapshots, and filtering data survives', async () => {
    const { files, index } = fixture();
    const [row] = await index.list();
    const original = files.get('b.png');
    const preview = previewFields(row);
    assert.deepEqual(Object.keys(preview), ['id', 'imagePath', 'prompt', 'startedAt', 'savedAt']);
    assert.deepEqual(row, {
        ...preview, filename: 'b.png', generationMs: 345, referenceCount: 1,
        source: { persona: { id: 'p', name: 'user' }, characters: [{ id: 'c', name: 'character' }] },
    });
    preview.prompt = 'caller mutation';
    original.source.characters[0].name = 'server mutation';
    assert.equal((await index.list())[0].prompt, 'preview b');
    assert.equal(row.source.characters[0].name, 'character');
    assert.deepEqual((await readBatches([...files.keys()], name => files.get(name))), [original, files.get('a.png')]);
});

test('warm foregrounds reconcile additions and removals without fetching known files', async () => {
    const { index, reads, files } = fixture();
    const ids = async options => (await index.list(options)).map(row => row.id);
    assert.deepEqual(await ids(), ['b', 'a']);
    for (let visit = 0; visit < 10; visit++) await ids();
    assert.equal(reads.length, 2);
    files.delete('a.png');
    files.set('c.png', record('c', 3));
    assert.deepEqual(await ids(), ['c', 'b']);
    assert.deepEqual(reads, ['a.png', 'b.png', 'c.png']);
    files.set('a.png', record('a', 4));
    assert.deepEqual(await ids(), ['a', 'c', 'b']);
    files.get('b.png').prompt = 'repaired';
    assert.equal((await index.list({ refresh: true }))[2].prompt, 'repaired');
    assert.equal(reads.length, 7);
});

test('explicit refresh during ordinary load is queued once and concurrent clients share their scan', async () => {
    const { index, reads } = fixture();
    const first = index.list();
    assert.equal(first, index.list());
    const refresh = () => index.list({ refresh: true });
    await Promise.all([first, refresh(), refresh()]);
    assert.equal(reads.length, 4);
});

test('concurrent local additions are included once even after the directory snapshot', async () => {
    const { index, files, reads } = fixture();
    const pending = index.list();
    await Promise.resolve();
    const generated = record('c', 3);
    index.add(generated);
    files.set('c.png', generated);
    assert.deepEqual((await pending).map(row => row.id), ['c', 'b', 'a']);
    assert.equal((await index.list()).length, 3);
    assert.equal(reads.length, 2);
});

test('missing metadata rejects and can be retried without rereading valid files', async () => {
    const { index, files, reads } = fixture();
    files.set('old.png', undefined);
    await assert.rejects(index.list(), /missing JSON/);
    files.set('old.png', { id: 'old', imagePath: '/user/images/open-image2/old.png' });
    const rows = await index.list();
    assert.equal(rows.length, 3);
    assert.deepEqual(reads, ['a.png', 'b.png', 'old.png', 'old.png']);
});

test('a switched account cannot inherit entries, pending responses, or queued refreshes', async () => {
    let user = 'one';
    let release;
    const slow = new Promise(resolve => { release = resolve; });
    const index = createGalleryIndex({
        account: () => user,
        listNames: () => ['same.png'],
        readRecord: () => user === 'one' ? slow : record(user),
    });
    const previous = index.list();
    const queued = index.list({ refresh: true });
    await Promise.resolve();
    user = 'two';
    assert.equal((await index.list())[0].id, 'two');
    release(record('one'));
    await assert.rejects(previous, /账号/);
    await assert.rejects(queued, /账号/);
    user = 'three';
    assert.equal((await index.list())[0].id, 'three');
});

test('full metadata API preserves records, order on ties, and eight-request concurrency', async () => {
    let active = 0;
    let peak = 0;
    const names = Array.from({ length: 65 }, (_, i) => 'image-' + i);
    const rows = await readBatches(names, async name => {
        peak = Math.max(peak, ++active);
        await Promise.resolve();
        active--;
        return record(name);
    });
    assert.equal(peak, 8);
    assert.deepEqual(rows.map(row => row.id), names);
    assert.ok(rows[0].source.characters[0].snapshot);
});

test('multi-image generations preserve directory order even if metadata arrives out of order', async () => {
    const filenames = ['one.png', 'two.png'];
    const index = createGalleryIndex({
        account: () => 'user',
        listNames: () => filenames,
        readRecord: async name => {
            if (name === 'one.png') await Promise.resolve();
            return record(name.slice(0, -4));
        },
    });
    assert.deepEqual((await index.list()).map(row => row.filename), filenames);
    filenames.reverse();
    assert.deepEqual((await index.list()).map(row => row.filename), filenames);
});

test('only original Hub files map to thumbnail URLs', () => {
    const prefix = '/user/images/open-image2-thumbnails/';
    assert.equal(thumbnailUrl('/user/images/open-image2/0b-01_X.png'), prefix + '0b-01_X.jpg');
    assert.equal(thumbnailUrl('user/images/open-image2/a.jpeg?x=1#v'), prefix + 'a.jpg');
    assert.equal(thumbnailUrl('/user/images/open-image2/old%20image.webp'), prefix + 'old%20image.jpg');
    for (const path of [null, '', 'data:image/gif;base64,x', 'https://example.org/user/images/open-image2/x.png',
        '/user/images/phone/x.png', '/user/images/open-image2-thumbnails/x.jpg', '/user/images/open-image2/x%2Fy.png',
        '/user/images/open-image2/../x.png', '/user/images/open-image2/a%.png', '/user/images/open-image2/x.svg']) {
        assert.equal(thumbnailUrl(path), undefined);
    }
});
