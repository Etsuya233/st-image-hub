export const thumbnailFolder = 'open-image2-thumbnails';
const metadataConcurrency = 8;

function imageFilename(imagePath) {
    if (typeof imagePath !== 'string') return undefined;
    // Only map canonical Hub paths. Phone uploads and URLs belong to other sources.
    const match = /^\/?user\/images\/open-image2\/([^/?#]+)(?:[?#].*)?$/.exec(imagePath);
    if (!match) return undefined;
    try {
        const name = decodeURIComponent(match[1]);
        if (/^[\p{L}\p{N} _-]+\.(?:png|jpe?g|webp|gif)$/iu.test(name)) return name;
    } catch {
        // A malformed escape is not a known Hub path.
    }
    return undefined;
}

export function thumbnailUrl(imagePath) {
    const name = imageFilename(imagePath);
    if (!name) return undefined;
    return `/user/images/${thumbnailFolder}/${encodeURIComponent(name.slice(0, name.lastIndexOf('.')))}.jpg`;
}

export function previewFields({ id, imagePath, prompt, startedAt, savedAt }) {
    return { id, imagePath, prompt, startedAt, savedAt };
}

function identity({ id, name }) {
    return { id, name };
}

/** Keep only what the gallery grid and filters use. The complete per-image
 * JSON, including character snapshots and chat text, stays on the ST server. */
function summarize(record, filename) {
    const { persona, characters } = record.source ?? {};
    return {
        ...previewFields(record),
        filename,
        generationMs: record.generationMs,
        referenceCount: record.references?.length ?? 0,
        source: {
            persona: persona && identity(persona),
            characters: (characters ?? []).map(identity),
        },
    };
}

function newestFirst(a, b) {
    return new Date(b.startedAt) - new Date(a.startedAt);
}

async function forEachBatch(names, read) {
    for (let start = 0; start < names.length; start += metadataConcurrency) {
        const batch = names.slice(start, start + metadataConcurrency);
        // Drain sibling requests before allowing a retry to update the same index.
        const results = await Promise.allSettled(batch.map((name, offset) => read(name, start + offset)));
        const failure = results.find(item => item.status === 'rejected');
        if (failure) throw failure.reason;
    }
}

export async function readBatches(names, read) {
    const records = [];
    await forEachBatch(names, async (name, index) => {
        records[index] = await read(name);
    });
    return records.sort(newestFirst);
}

/**
 * One in-memory index per active account. Filenames are immutable UUIDs.
 * Reconcile with ST on each visit so deletions and other clients' uploads
 * appear immediately. Manual refresh also rereads existing filenames.
 */
export function createGalleryIndex({ account, listNames, readRecord }) {
    let owner;
    let entries;
    let loading;

    function current() {
        const user = account();
        if (owner !== user || !entries) {
            owner = user;
            entries = new Map();
            loading = undefined;
        }
        return entries;
    }

    function checkAccount(cache) {
        if (cache !== current()) throw new Error('酒馆账号已切换，请重新打开图库');
    }

    async function reconcile(cache, refresh) {
        // Only evict names which existed before the request. A local generation
        // may finish after ST has already taken the directory snapshot.
        const previous = new Set(cache.keys());
        const names = new Set(await listNames());
        checkAccount(cache);
        for (const name of previous) {
            if (refresh || !names.has(name)) cache.delete(name);
        }
        const missing = [...names].filter(name => !cache.has(name));
        await forEachBatch(missing, async name => {
            checkAccount(cache);
            cache.set(name, summarize(await readRecord(name), name));
        });
        checkAccount(cache);
        // Preserve ST's tie order for images generated in one request. Include
        // any locally saved images that arrived after the directory snapshot.
        for (const name of cache.keys()) names.add(name);
        return [...names].map(name => cache.get(name)).sort(newestFirst);
    }

    return {
        list({ refresh = false } = {}) {
            const cache = current();
            if (loading) {
                if (!refresh || loading.refresh) return loading.promise;
                return loading.promise.catch(() => {}).then(() => {
                    checkAccount(cache);
                    return this.list({ refresh: true });
                });
            }
            const promise = reconcile(cache, refresh).finally(() => {
                if (loading?.promise === promise) loading = undefined;
            });
            loading = { refresh, promise };
            return promise;
        },
        add(record) {
            const name = imageFilename(record.imagePath) ?? record.imagePath.split('/').pop();
            const row = summarize(record, name);
            current().set(name, row);
            return row;
        },
    };
}
