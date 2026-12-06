const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const origin = { x: 0, y: 0 };

export function createImageTransform() {
    let image = { width: 0, height: 0 };
    let viewport = { width: 0, height: 0 };
    let x = 0;
    let y = 0;
    let turns = 0;
    let zoom = 1;

    function geometry() {
        const swapped = turns % 2 !== 0;
        const width = swapped ? image.height : image.width;
        const height = swapped ? image.width : image.height;
        const fit = width && height ? Math.min(1, viewport.width / width, viewport.height / height) : 0;
        // Large originals can reach native size even when the initial fit is tiny.
        const maxZoom = Math.max(8, fit > 0 ? 1 / fit : 1);
        return { width, height, fit, maxZoom };
    }

    function constrain() {
        const { width, height, fit, maxZoom } = geometry();
        zoom = clamp(zoom, 1, maxZoom);
        const maxX = Math.max(0, (width * fit * zoom - viewport.width) / 2);
        const maxY = Math.max(0, (height * fit * zoom - viewport.height) / 2);
        x = maxX ? clamp(x, -maxX, maxX) : 0;
        y = maxY ? clamp(y, -maxY, maxY) : 0;
    }

    return {
        setImage(width, height) {
            image = { width, height };
            constrain();
        },
        resize(width, height) {
            if (!width || !height) return;
            const previousFit = geometry().fit;
            viewport = { width, height };
            if (previousFit > 0) {
                const ratio = geometry().fit / previousFit;
                x *= ratio;
                y *= ratio;
            }
            constrain();
        },
        zoomBy(factor, from = origin, to = from) {
            const next = clamp(zoom * factor, 1, geometry().maxZoom);
            const ratio = next / zoom;
            x = to.x - (from.x - x) * ratio;
            y = to.y - (from.y - y) * ratio;
            zoom = next;
            constrain();
        },
        pan(dx, dy) {
            x += dx;
            y += dy;
            constrain();
        },
        rotate(direction) {
            const previousFit = geometry().fit;
            turns = (turns + direction + 4) % 4;
            // Rotate around the viewport's center, preserving the detail in view where bounds permit.
            if (previousFit > 0) {
                const nextFit = geometry().fit;
                const nextZoom = clamp(previousFit * zoom / nextFit, 1, geometry().maxZoom);
                const ratio = nextFit * (zoom === 1 ? 1 : nextZoom) / (previousFit * zoom);
                [x, y] = [-direction * y * ratio, direction * x * ratio];
                if (zoom > 1) zoom = nextZoom;
            }
            constrain();
        },
        fit(resetRotation = false) {
            x = y = 0;
            zoom = 1;
            if (resetRotation) turns = 0;
        },
        read() {
            const { fit, maxZoom } = geometry();
            return { x, y, zoom, maxZoom, scale: fit * zoom, angle: turns * 90 };
        },
    };
}

const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const midpoint = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

export function mountImageViewer({ viewport, image, status, controls, previewUrl, url }) {
    const doc = viewport.ownerDocument;
    const win = doc.defaultView;
    const transform = createImageTransform();
    const buttons = [...controls.querySelectorAll('button')];
    const readout = controls.querySelector('output');
    const pointers = new Map();
    let lastTap;
    let lastTouchUp = -Infinity;
    let ready = false;
    const listeners = new win.AbortController();
    const listen = (el, type, handler, options = {}) => el.addEventListener(type, handler, { ...options, signal: listeners.signal });
    const preview = doc.createElement('img');
    preview.className = 'oair-lightbox-preview';
    preview.alt = '';
    preview.draggable = false;
    preview.hidden = true;
    if (previewUrl && previewUrl !== url) {
        listen(preview, 'load', () => { if (!ready) preview.hidden = false; });
        preview.src = previewUrl;
        viewport.prepend(preview);
    }

    function render() {
        const { x, y, zoom, maxZoom, scale, angle } = transform.read();
        image.style.transform = `translate(${x}px, ${y}px) translate(-50%, -50%) rotate(${angle}deg) scale(${scale})`;
        viewport.classList.toggle('is-zoomed', ready && zoom > 1);
        readout.value = ready ? `${Math.round(zoom * 100)}%` : '—';
        for (const button of buttons) {
            const action = button.dataset.viewerAction;
            button.disabled = !ready || (action === 'out' && zoom === 1)
                || (action === 'in' && zoom >= maxZoom);
        }
    }

    function resize() {
        const { width, height } = viewport.getBoundingClientRect();
        transform.resize(width, height);
        render();
    }

    const observer = new win.ResizeObserver(resize);
    observer.observe(viewport);
    const apply = action => {
        if (!ready) return;
        if (action === 'in') transform.zoomBy(1.25);
        if (action === 'out') transform.zoomBy(1 / 1.25);
        if (action === 'left') transform.rotate(-1);
        if (action === 'right') transform.rotate(1);
        if (action === 'fit') transform.fit();
        if (action === 'reset') transform.fit(true);
        render();
    };
    for (const button of buttons) listen(button, 'click', () => apply(button.dataset.viewerAction));

    listen(image, 'load', () => {
        transform.setImage(image.naturalWidth, image.naturalHeight);
        image.style.width = `${image.naturalWidth}px`;
        image.style.height = `${image.naturalHeight}px`;
        ready = true;
        image.hidden = false;
        preview.remove();
        status.hidden = true;
        resize();
    }, { once: true });
    listen(image, 'error', () => {
        status.textContent = '原图加载失败，可以尝试打开原图。';
    }, { once: true });

    function point(event) {
        const { left, top, width, height } = viewport.getBoundingClientRect();
        return { x: event.clientX - left - width / 2, y: event.clientY - top - height / 2 };
    }

    function toggleZoom(at) {
        if (!ready) return;
        if (transform.read().zoom > 1) transform.fit();
        else transform.zoomBy(2.5, at);
        render();
    }

    listen(viewport, 'wheel', event => {
        event.preventDefault();
        if (!ready || !event.deltaY) return;
        const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewport.clientHeight : 1;
        transform.zoomBy(Math.exp(clamp(-event.deltaY * unit * 0.0025, -1, 1)), point(event));
        render();
    }, { passive: false });
    listen(viewport, 'dblclick', event => {
        // Some browsers also emit a mouse dblclick after handling the touch pair.
        if (event.sourceCapabilities?.firesTouchEvents || event.timeStamp - lastTouchUp < 400) return;
        if (!event.pointerType || event.pointerType === 'mouse') toggleZoom(point(event));
    });

    listen(viewport, 'pointerdown', event => {
        if (!ready || event.button !== 0 || pointers.size >= 2) return;
        if (pointers.size && (event.pointerType === 'mouse' || [...pointers.values()][0].type === 'mouse')) return;
        const position = point(event);
        if (pointers.size) {
            lastTap = undefined;
            for (const pointer of pointers.values()) pointer.tap = false;
        }
        pointers.set(event.pointerId, {
            position, start: position, time: event.timeStamp, type: event.pointerType,
            tap: event.pointerType === 'touch' && !pointers.size,
        });
        viewport.setPointerCapture(event.pointerId);
        viewport.classList.add('is-gesturing');
    });
    listen(viewport, 'pointermove', event => {
        const pointer = pointers.get(event.pointerId);
        if (!pointer) return;
        const before = [...pointers.values()].map(item => item.position);
        const position = point(event);
        if (distance(position, pointer.start) > 10) {
            pointer.tap = false;
            lastTap = undefined;
        }
        if (before.length === 1) {
            transform.pan(position.x - pointer.position.x, position.y - pointer.position.y);
            pointer.position = position;
        } else {
            pointer.position = position;
            const after = [...pointers.values()].map(item => item.position);
            transform.zoomBy(Math.max(1, distance(...after)) / Math.max(1, distance(...before)), midpoint(...before), midpoint(...after));
        }
        render();
    });

    function finish(event) {
        const pointer = pointers.get(event.pointerId);
        if (!pointer) return;
        if (pointer.type === 'touch' && event.type === 'pointerup') lastTouchUp = event.timeStamp;
        pointers.delete(event.pointerId);
        if (!pointers.size) viewport.classList.remove('is-gesturing');
        const position = point(event);
        if (event.type !== 'pointerup' || !pointer.tap || event.timeStamp - pointer.time > 300
            || distance(position, pointer.start) > 10) {
            lastTap = undefined;
            return;
        }
        if (lastTap && event.timeStamp - lastTap.time < 350 && distance(position, lastTap.position) < 32) {
            lastTap = undefined;
            toggleZoom(position);
        } else {
            lastTap = { position, time: event.timeStamp };
        }
    }
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) listen(viewport, type, finish);

    image.hidden = true;
    image.draggable = false;
    image.src = url;
    resize();
    return {
        apply,
        dispose() {
            listeners.abort();
            observer.disconnect();
        },
    };
}
