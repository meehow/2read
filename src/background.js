// Where articles are stored, and the gateway that saved links point at.
const ENDPOINT = 'https://ipfs.2read.net/upload';
const GATEWAY = 'https://inbrowser.link/ipfs/';

// Kept under the limits the server enforces.
const MAX_ARTICLE_BYTES = 2 * 1024 * 1024;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_TOTAL_BYTES = 20 * 1024 * 1024;
const MAX_IMAGES = 200;
const PARALLEL_FETCHES = 6;
const IMAGE_TIMEOUT_MS = 20000;

const DEFAULT_TITLE = chrome.runtime.getManifest().action.default_title;
const busy = new Set();

// Runs inside the page, after Readability.js has been injected.
function extractArticle(maxImages) {
    const article = new Readability(document.cloneNode(true), { serializer: el => el }).parse();
    if (!article || !article.content) {
        return null;
    }
    const root = article.content;
    // <picture> alternatives would still point at the original site.
    root.querySelectorAll('source').forEach(el => el.remove());

    const images = {};
    const keys = new Map();
    root.querySelectorAll('img').forEach(img => {
        let url = img.getAttribute('src') ? img.src : '';
        if (!url && img.getAttribute('srcset')) {
            const first = img.getAttribute('srcset').trim().split(/\s+/)[0];
            url = new URL(first, document.baseURI).href;
        }
        let key = keys.get(url);
        if (url && !key && keys.size < maxImages) {
            key = `img${String(keys.size).padStart(6, '0')}`;
            keys.set(url, key);
            images[key] = url;
        }
        if (!key) {
            img.remove();
            return;
        }
        img.setAttribute('src', key);
        img.removeAttribute('srcset');
        img.removeAttribute('sizes');
    });

    return {
        title: article.title,
        byline: article.byline,
        siteName: article.siteName,
        excerpt: article.excerpt,
        lang: article.lang,
        dir: article.dir,
        publishedTime: article.publishedTime,
        url: location.href,
        content: root.innerHTML,
        images,
    };
}

async function fetchImage(url) {
    try {
        const response = await fetch(url, {
            credentials: 'include',
            signal: AbortSignal.timeout(IMAGE_TIMEOUT_MS),
        });
        if (!response.ok) {
            return null;
        }
        const blob = await response.blob();
        return blob.size > 0 && blob.size <= MAX_IMAGE_BYTES ? blob : null;
    } catch (e) {
        console.warn('2read: skipping image', url, e);
        return null;
    }
}

// Downloads the images a few at a time. Failures only cost that image.
async function fetchImages(images) {
    const queue = Object.entries(images);
    const blobs = new Map();
    let total = 0;
    async function worker() {
        for (let next = queue.shift(); next; next = queue.shift()) {
            const [key, url] = next;
            const blob = await fetchImage(url);
            if (blob && total + blob.size <= MAX_TOTAL_BYTES) {
                total += blob.size;
                blobs.set(key, blob);
            }
        }
    }
    await Promise.all(Array.from({ length: PARALLEL_FETCHES }, worker));
    return blobs;
}

function refusal(response) {
    switch (response.status) {
        case 413: return 'This article is too large to save';
        case 422: return 'No article found on this page';
        case 429: return 'Too many articles saved, try again later';
        case 507: return 'The 2read storage is full';
        default: return `Saving failed (${response.status})`;
    }
}

async function save(tab) {
    // Must be the first call so it still counts as the user's click. It
    // resolves at once when access to all sites is already granted.
    const granted = await chrome.permissions.request({ origins: ['<all_urls>'] }).catch(() => true);
    if (!granted) {
        throw new Error('2read needs access to web sites to fetch the article and its images');
    }

    let article;
    try {
        const target = { tabId: tab.id };
        await chrome.scripting.executeScript({ target, files: ['Readability.js'] });
        const [injection] = await chrome.scripting.executeScript({
            target,
            func: extractArticle,
            args: [MAX_IMAGES],
        });
        article = injection && injection.result;
    } catch (e) {
        console.warn('2read:', e);
        throw new Error('This page cannot be saved');
    }
    if (!article) {
        throw new Error('No article found on this page');
    }

    const { images, ...fields } = article;
    const json = JSON.stringify(fields);
    if (new Blob([json]).size > MAX_ARTICLE_BYTES) {
        throw new Error('This article is too large to save');
    }
    const form = new FormData();
    form.append('article', json);
    for (const [key, blob] of await fetchImages(images)) {
        form.append(key, blob, key);
    }

    let response;
    try {
        response = await fetch(ENDPOINT, {
            method: 'POST',
            body: form,
            headers: { 'X-2read': chrome.runtime.getManifest().version },
        });
    } catch (e) {
        console.warn('2read:', e);
        throw new Error(`Cannot reach ${new URL(ENDPOINT).host}`);
    }
    if (!response.ok) {
        throw new Error(refusal(response));
    }
    const { cid } = await response.json();

    const url = `${GATEWAY}${cid}/`;
    await chrome.tabs.create({ url, index: tab.index + 1, openerTabId: tab.id });
    await chrome.bookmarks.create({ title: article.title || url, url });
}

function show(tabId, text, title) {
    // The tab may be gone by now, which is fine.
    chrome.action.setBadgeText({ tabId, text }).catch(() => {});
    chrome.action.setTitle({ tabId, title }).catch(() => {});
}

function handleClick(tab) {
    if (busy.has(tab.id)) {
        return;
    }
    busy.add(tab.id);
    chrome.action.setBadgeBackgroundColor({ color: '#fde94a' });
    show(tab.id, '...', 'Saving this article');
    save(tab).then(
        () => show(tab.id, '', DEFAULT_TITLE),
        e => {
            chrome.action.setBadgeBackgroundColor({ tabId: tab.id, color: '#d93025' }).catch(() => {});
            show(tab.id, '!', `2read: ${e.message}`);
        },
    ).finally(() => busy.delete(tab.id));
}

chrome.action.onClicked.addListener(handleClick);
