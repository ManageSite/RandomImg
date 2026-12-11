const REQUEST_TIMEOUT_MS = 10000;
const IMAGE_TIMEOUT_MS = 15000;
const MAX_CONCURRENT_IMAGES = 2;
const DEFAULT_RATE_LIMIT_DELAY_MS = 2000;
const MAX_RATE_LIMIT_WAIT_MS = 10000;

async function parseJsonImage(response) {
    const data = await response.json();
    return data?.url || data?.imgurl || data?.jpegurl || data?.urls?.original || data?.pics?.[0];
}

function liciSource(category, direct = false) {
    return {
        url: 'https://t.alcy.cc/' + category + '?json',
        direct,
        parse: async response => {
            const body = (await response.text()).trim();
            if (body.startsWith('{')) {
                const data = JSON.parse(body);
                return data.url || data.imgurl;
            }
            return body;
        },
    };
}

class ImageLoader {
    constructor() {
        this.batch = null;
        this.currentSource = 'sakura';
        this.imageSources = {
            sakura: {
                url: 'https://www.dmoe.cc/random.php?return=json',
                parse: parseJsonImage,
            },
            jitsu: {
                url: 'https://moe.jitsu.top/img/?type=json&sort=pixiv',
                direct: true,
                parse: parseJsonImage,
            },
            liciyuan: liciSource('ycy'),
            liciCute: liciSource('moez', true),
            liciDesktop: liciSource('pc', true),
            liciMobile: liciSource('mp', true),
            liciAvatar: liciSource('tx', true),
            liciFox: liciSource('xhl', true),
        };
        this.retryAfter = new Map();

        this.loadBtn = document.getElementById('loadBtn');
        this.resetBtn = document.getElementById('resetBtn');
        this.resetLabel = document.getElementById('resetLabel');
        this.statusEl = document.getElementById('status');
        this.progress = document.getElementById('progress');
        this.progressBar = document.getElementById('progressBar');
        this.gallery = document.getElementById('gallery');
        this.imageCountInput = document.getElementById('imageCount');
        this.sourceSelector = document.getElementById('sourceSelector');
        this.decrementBtn = document.getElementById('decrementBtn');
        this.incrementBtn = document.getElementById('incrementBtn');
        this.preview = document.getElementById('imagePreview');
        this.previewImage = document.getElementById('previewImage');
        this.previewLink = document.getElementById('previewLink');
        this.imageLink = document.getElementById('imageLink');

        this.loadBtn.addEventListener('click', () => this.loadImages());
        this.resetBtn.addEventListener('click', () => this.reset());
        this.decrementBtn.addEventListener('click', () => this.adjustCount(-1));
        this.incrementBtn.addEventListener('click', () => this.adjustCount(1));
        this.imageCountInput.addEventListener('input', () => this.updateCounterButtons());
        this.imageCountInput.addEventListener('change', () => this.setCount(this.imageCount));
        this.sourceSelector.addEventListener('click', event => this.selectSource(event));
        this.preview.addEventListener('close', () => {
            if (!this.preview.open) this.previewImage.removeAttribute('src');
        });

        this.updateCounterButtons();
    }

    selectSource(event) {
        const selected = event.target.closest('[data-source]');
        if (!selected || !Object.hasOwn(this.imageSources, selected.dataset.source)) return;

        this.currentSource = selected.dataset.source;
        for (const item of this.sourceSelector.querySelectorAll('[data-source]')) {
            item.classList.toggle('active', item === selected);
            item.setAttribute('aria-pressed', String(item === selected));
        }
    }

    get imageCount() {
        return Math.min(20, Math.max(1, Math.trunc(this.imageCountInput.valueAsNumber) || 1));
    }

    adjustCount(delta) {
        this.setCount(this.imageCount + delta);
    }

    setCount(value) {
        this.imageCountInput.value = Math.min(20, Math.max(1, value));
        this.updateCounterButtons();
    }

    updateCounterButtons() {
        this.decrementBtn.disabled = this.imageCount === 1;
        this.incrementBtn.disabled = this.imageCount === 20;
    }

    updateProgress(done, total) {
        this.progressBar.style.width = total ? (done / total) * 100 + '%' : '0%';
        this.progress.setAttribute('aria-valuemax', total || 1);
        this.progress.setAttribute('aria-valuenow', done);
    }

    updateBatchStatus(batch) {
        const success = batch.cards.filter(card => card.state === 'success').length;
        const errors = batch.cards.filter(card => card.state === 'error').length;
        const total = batch.cards.length;
        const done = success + errors;

        this.updateProgress(done, total);
        this.statusEl.textContent = batch.sourceName + ' · 已完成 ' + done + '/' + total
            + ' · 成功 ' + success + ' · 失败 ' + errors;
        this.loadBtn.disabled = done < total;
        this.resetBtn.disabled = false;
        this.resetLabel.textContent = done < total ? '取消加载' : '清空画廊';
    }

    reset() {
        const cancelled = this.loadBtn.disabled;
        this.batch?.controller.abort();
        this.batch = null;
        this.gallery.replaceChildren();
        this.loadBtn.disabled = false;
        this.resetBtn.disabled = true;
        this.resetLabel.textContent = '清空画廊';
        this.updateProgress(0, 0);
        this.statusEl.textContent = cancelled ? '已取消加载' : '等待加载';
    }

    async waitForSource(source, signal) {
        signal.throwIfAborted();
        let delay = (this.retryAfter.get(source) ?? 0) - Date.now();
        while (delay > 0) {
            if (delay > MAX_RATE_LIMIT_WAIT_MS) throw new Error('图源限流，请稍后重试');

            await new Promise((resolve, reject) => {
                const timer = setTimeout(() => {
                    signal.removeEventListener('abort', onAbort);
                    resolve();
                }, delay);
                const onAbort = () => {
                    clearTimeout(timer);
                    reject(signal.reason);
                };
                signal.addEventListener('abort', onAbort, { once: true });
            });
            signal.throwIfAborted();
            delay = (this.retryAfter.get(source) ?? 0) - Date.now();
        }
    }

    async fetchImageUrl(source, signal) {
        for (let attempt = 0; attempt < 2; attempt++) {
            await this.waitForSource(source, signal);
            const url = await this.requestImageUrl(source, signal);
            if (url) return url;
        }
        throw new Error('图源限流，请稍后重试');
    }

    async requestImageUrl(source, signal) {
        const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]);
        const endpoint = source.direct ? source.url
            : 'https://cors.mythlogos.top/?url=' + encodeURIComponent(source.url);
        let response;
        try {
            response = await fetch(endpoint, { signal: requestSignal, cache: 'no-store' });
        } catch {
            throw new Error(requestSignal.reason?.name === 'TimeoutError'
                ? '图源请求超时' : '图源请求失败');
        }

        if (!response.ok) {
            let status = response.status;
            if (!source.direct && status === 502) {
                const data = await response.json().catch(() => null);
                status = data?.status || status;
            }
            if (requestSignal.reason?.name === 'TimeoutError') throw new Error('图源请求超时');

            if (status === 429) {
                const retryAfter = response.headers.get('Retry-After');
                const now = Date.now();
                const deadline = retryAfter && /^\d+$/.test(retryAfter)
                    ? now + Number(retryAfter) * 1000
                    : Date.parse(retryAfter);
                this.retryAfter.set(source, Math.max(
                    this.retryAfter.get(source) ?? 0,
                    deadline > now ? deadline : now + DEFAULT_RATE_LIMIT_DELAY_MS
                ));
                return null;
            }
            throw new Error('图源请求失败（HTTP ' + status + '）');
        }

        try {
            const address = await source.parse(response);
            if (typeof address !== 'string') throw new Error();
            const url = new URL(address.trim());
            if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) {
                throw new Error();
            }
            return url.href;
        } catch {
            throw new Error(requestSignal.reason?.name === 'TimeoutError'
                ? '图源请求超时' : '图源返回格式异常或图片地址无效');
        }
    }

    createCard(index) {
        const element = document.createElement('article');
        element.className = 'image-card loading';

        const container = document.createElement('div');
        container.className = 'image-container';
        const actions = document.createElement('div');
        actions.className = 'card-actions';
        element.append(container, actions);
        return { element, container, actions, index, state: 'pending' };
    }

    waitForImage(url, index, signal) {
        return new Promise((resolve, reject) => {
            signal.throwIfAborted();
            const image = new Image();
            image.alt = '随机图片 #' + (index + 1);
            image.decoding = 'async';
            const imageSignal = AbortSignal.any([signal, AbortSignal.timeout(IMAGE_TIMEOUT_MS)]);

            const finish = error => {
                image.onload = null;
                image.onerror = null;
                imageSignal.removeEventListener('abort', onAbort);
                if (error) {
                    image.removeAttribute('src');
                    reject(error);
                } else {
                    resolve(image);
                }
            };
            const onAbort = () => finish(new Error('图片加载超时'));

            image.onload = () => finish();
            image.onerror = () => finish(new Error('图片无法显示'));
            imageSignal.addEventListener('abort', onAbort, { once: true });
            image.src = url;
        });
    }

    showCardError(batch, card, message) {
        card.state = 'error';
        card.element.className = 'image-card error';
        const error = document.createElement('p');
        error.className = 'error-text';
        error.textContent = message;

        const retry = this.createCardButton('重试此图', () => this.enqueueCard(batch, card));
        card.container.replaceChildren(error);
        card.actions.replaceChildren(retry);
    }

    createCardButton(label, action) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'card-button';
        button.textContent = label;
        button.addEventListener('click', action);
        return button;
    }

    showImagePreview(image, showLink = false) {
        this.previewImage.src = image.currentSrc;
        this.previewImage.alt = image.alt;
        this.previewLink.hidden = !showLink;
        this.imageLink.value = showLink ? image.currentSrc : '';
        this.preview.showModal();
        if (showLink) {
            this.imageLink.focus();
            this.imageLink.select();
        }
    }

    showCardImage(card, image) {
        card.state = 'success';
        card.element.className = 'image-card';
        const preview = this.createCardButton('查看大图', () => this.showImagePreview(image));
        preview.className = 'image-trigger';
        preview.setAttribute('aria-label', '查看大图：' + image.alt);
        const label = document.createElement('span');
        label.className = 'image-preview-label';
        label.textContent = '查看大图';
        preview.replaceChildren(image, label);

        let copyFeedbackTimer;
        const copy = this.createCardButton('复制链接', async () => {
            try {
                await navigator.clipboard.writeText(image.currentSrc);
                copy.textContent = '已复制';
                clearTimeout(copyFeedbackTimer);
                copyFeedbackTimer = setTimeout(() => {
                    copy.textContent = '复制链接';
                }, 1800);
            } catch {
                if (copy.isConnected && !this.preview.open) this.showImagePreview(image, true);
            }
        });
        card.container.replaceChildren(preview);
        card.actions.replaceChildren(copy);
    }

    enqueueCard(batch, card) {
        card.state = 'pending';
        card.element.className = 'image-card loading';
        card.container.replaceChildren();
        card.actions.replaceChildren();
        batch.queue.push(card);
        this.updateBatchStatus(batch);
        this.drainQueue(batch);
    }

    drainQueue(batch) {
        if (this.batch !== batch) return;

        while (batch.active < MAX_CONCURRENT_IMAGES && batch.queue.length) {
            const card = batch.queue.shift();
            batch.active++;
            void this.loadCard(batch, card);
        }
    }

    async loadCard(batch, card) {
        const { signal } = batch.controller;
        try {
            const url = await this.fetchImageUrl(batch.source, signal);
            const image = await this.waitForImage(url, card.index, signal);
            if (signal.aborted) return;

            this.showCardImage(card, image);
        } catch (error) {
            if (!signal.aborted) this.showCardError(batch, card, error.message);
        } finally {
            batch.active--;
            if (this.batch === batch) {
                this.updateBatchStatus(batch);
                this.drainQueue(batch);
            }
        }
    }

    loadImages() {
        if (this.loadBtn.disabled) return;

        this.setCount(this.imageCount);
        const cards = Array.from({ length: this.imageCount }, (_, index) => this.createCard(index));
        const batch = {
            source: this.imageSources[this.currentSource],
            sourceName: this.sourceSelector.querySelector('.active .source-name').textContent,
            controller: new AbortController(),
            cards,
            queue: [...cards],
            active: 0,
        };

        this.batch = batch;
        this.gallery.replaceChildren(...cards.map(card => card.element));
        this.updateBatchStatus(batch);
        this.drainQueue(batch);
    }
}

window.addEventListener('DOMContentLoaded', () => {
    new ImageLoader();

    const copyrightDialog = document.getElementById('copyrightDialog');
    document.getElementById('copyrightButton').addEventListener('click', () => {
        copyrightDialog.showModal();
    });
});
