const thumbnailSize = 320;
let pendingThumbnail = Promise.resolve();

export function queueThumbnail(create) {
    const result = pendingThumbnail.then(create);
    pendingThumbnail = result.catch(() => {});
    return result;
}

export function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
    });
}

export async function createThumbnail(source, doc = document) {
    const objectUrl = typeof source === 'string' ? null : URL.createObjectURL(source);
    const image = doc.createElement('img');
    const canvas = doc.createElement('canvas');
    try {
        await new Promise((resolve, reject) => {
            image.onload = resolve;
            image.onerror = () => reject(new Error('无法解码缩略图来源'));
            image.src = objectUrl ?? source;
        });
        const scale = Math.min(1, thumbnailSize / Math.max(image.naturalWidth, image.naturalHeight));
        canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
        canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
        const context = canvas.getContext('2d', { alpha: false });
        if (!context) throw new Error('无法创建缩略图画布');
        context.fillStyle = '#191d24';
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        image.removeAttribute('src');
        return await new Promise((resolve, reject) => {
            canvas.toBlob(result => result ? resolve(result) : reject(new Error('无法编码缩略图')), 'image/jpeg', 0.82);
        });
    } finally {
        image.removeAttribute('src');
        if (objectUrl) URL.revokeObjectURL(objectUrl);
        canvas.width = 0;
        canvas.height = 0;
    }
}

export function createThumbnailLoader(scrollContainer) {
    let jobs = new WeakMap();
    const Observer = scrollContainer.ownerDocument.defaultView.IntersectionObserver;
    const observer = new Observer(entries => {
        for (const { target, isIntersecting } of entries) {
            const job = jobs.get(target);
            if (!job) continue;
            job.visible = isIntersecting;
            if (!job.visible || job.queued) continue;
            job.queued = true;
            queueThumbnail(async () => {
                job.queued = false;
                if (!job.visible || jobs.get(target) !== job || !target.getClientRects().length) return;
                observer.unobserve(target);
                jobs.delete(target);
                try {
                    const src = await job.create();
                    if (target.isConnected) target.src = src;
                } catch {
                    if (target.isConnected) job.onError?.();
                }
            });
        }
    }, { root: scrollContainer, rootMargin: '96px 0px' });
    return {
        observe(image, create, onError) {
            jobs.set(image, { create, onError, visible: false, queued: false });
            observer.observe(image);
        },
        reset() {
            observer.disconnect();
            jobs = new WeakMap();
        },
    };
}
