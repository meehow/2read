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

// A preview is reused when Save follows it this soon.
const PREVIEW_TTL_MS = 60000;
// Among the candidates of a srcset, take the largest up to this width.
const MAX_IMAGE_WIDTH = 1600;

// The bookmark folder that saved articles go into.
const FOLDER_TITLE = '2read';

const DEFAULT_TITLE = chrome.runtime.getManifest().action.default_title;
const busy = new Set();
let previewed = null;
let filing = Promise.resolve();

// Runs inside the page, after Readability.js has been injected.
function extractArticle(maxImages, maxWidth) {
    const doc = document.cloneNode(true);
    // The copy holds the same elements in the same order, so an element of
    // the page and its copy find each other by position. The copy also
    // carries that position, to tell afterwards what Readability kept.
    const originals = [...document.querySelectorAll('*')];
    const copies = [...doc.querySelectorAll('*')];
    const paired = originals.length === copies.length;
    if (paired) {
        copies.forEach((copy, i) => copy.setAttribute('data-2read', i));
    }

    // Pictures built from layers. Wikipedia draws a football kit as coloured
    // boxes with see-through images on top, all put in place by styles that
    // a saved page does not keep. Such a picture becomes a single image
    // here, with a note of what goes where. The background script paints it.
    const layered = [];
    const boxes = new Set();
    document.querySelectorAll('img').forEach(img => {
        for (let el = img, up = 0; el && up < 4; el = el.parentElement, up++) {
            if (getComputedStyle(el).position === 'absolute') {
                if (el.offsetParent && el.offsetParent !== document.body) {
                    boxes.add(el.offsetParent);
                }
                break;
            }
        }
    });
    if (boxes.size && paired) {
        const painted = color => color !== 'transparent' && !/^rgba\(.*,\s*0\)$|\/\s*0\)$/.test(color);
        boxes.forEach(box => {
            const frame = box.getBoundingClientRect();
            const copy = copies[originals.indexOf(box)];
            // Small and without text, or it is something else: a slide show,
            // a map with labels, a whole page layout.
            if (!copy || !doc.contains(copy) || box.textContent.trim()
                || frame.width < 1 || frame.height < 1 || frame.width > 400 || frame.height > 400) {
                return;
            }
            const layers = [];
            let pictures = 0;
            for (const el of [box, ...box.querySelectorAll('*')]) {
                const r = el.getBoundingClientRect();
                if (!r.width || !r.height || !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) {
                    continue;
                }
                const place = { x: r.left - frame.left, y: r.top - frame.top, w: r.width, h: r.height };
                const color = getComputedStyle(el).backgroundColor;
                if (painted(color)) {
                    layers.push({ ...place, color });
                }
                if (el.localName === 'img' && (el.currentSrc || el.src)) {
                    layers.push({ ...place, url: el.currentSrc || el.src });
                    pictures++;
                }
            }
            if (pictures < 2 || layers.length > 40) {
                return;
            }
            const named = box.querySelector('img[alt]:not([alt=""]), [title]:not([title=""])');
            const img = doc.createElement('img');
            img.setAttribute('src', `layers:${layered.length}`);
            img.setAttribute('width', Math.round(frame.width));
            img.setAttribute('height', Math.round(frame.height));
            img.setAttribute('alt', named ? named.getAttribute('alt') || named.getAttribute('title') : '');
            copy.replaceWith(img);
            layered.push({ width: Math.round(frame.width), height: Math.round(frame.height), layers });
        });
    }

    // Formulas. Sites draw them with a script (MathJax, KaTeX) or as images
    // and keep the real MathML next to that, hidden, for screen readers.
    // The drawing does not survive without the site's scripts and styles.
    // The MathML does, because browsers render it on their own. So put the
    // MathML where the drawing was.
    doc.querySelectorAll('math').forEach(math => {
        math.querySelectorAll('annotation, annotation-xml').forEach(el => el.remove());
        const drawn = math.closest('mjx-container, .katex, .MathJax');
        if (drawn) {
            drawn.replaceWith(math);
            return;
        }
        // Wikipedia: a hidden wrapper, followed by the drawing.
        const hidden = math.closest('.mwe-math-mathml-a11y');
        if (hidden) {
            const next = hidden.nextElementSibling;
            if (next && next.matches('mjx-container, img[class*="mwe-math-fallback-image"]')) {
                next.remove();
            }
            hidden.replaceWith(math);
        }
    });

    const article = new Readability(doc, { serializer: el => el }).parse();
    if (!article || !article.content) {
        return null;
    }
    const root = article.content;
    // <picture> alternatives would still point at the original site.
    root.querySelectorAll('source').forEach(el => el.remove());

    // The entries of a srcset. An address is everything up to the next
    // space and may hold commas itself. Sites also write the list without
    // a space after the comma that ends an entry.
    const listed = img => [...(img.getAttribute('srcset') || '')
        .matchAll(/\s*(?:(\S*[^\s,]),+(?=\s|$)|(\S+)(?:\s+([^,]*))?(?:,|$))/g)]
        .map(m => ({ url: m[1] || m[2], size: (m[3] || '').trim() || '1x' }));

    const ownText = el => [...el.childNodes].reduce((text, node) =>
        text + (node.nodeType === Node.TEXT_NODE ? node.textContent : ''), '').replace(/\s+/g, ' ').trim();
    const original = copy => originals[copy.getAttribute('data-2read')];

    // Things that are not the article and came along anyway. Readability
    // sometimes takes a container larger than the article, and sites put
    // advertisements between the paragraphs as ordinary linked pictures.
    // Four checks, all made on the page itself:
    //  - when the page has an <article> that holds nearly all of the kept
    //    text, whatever lies outside of it goes: teasers, footers, banners
    //  - a block that says nothing but "Advertisement" goes, together with
    //    what surrounds it as far as that holds no other text and no
    //    picture of its own
    //  - navigation goes
    //  - a stand-in picture goes, see below
    if (paired) {
        const tagged = [...root.querySelectorAll('[data-2read]')];
        const texts = tagged.map(original).map(el => ({ el, length: el ? ownText(el).length : 0 })).filter(t => t.length);
        const total = texts.reduce((n, t) => n + t.length, 0);
        let main = null;
        let most = 0;
        document.querySelectorAll('article').forEach(el => {
            const held = texts.reduce((n, t) => n + (el.contains(t.el) ? t.length : 0), 0);
            if (held > most) {
                main = el;
                most = held;
            }
        });
        if (most < total * 0.9) {
            main = null;
        }

        const AD_LABEL = /^(ad|ads|advertisement|advertising|sponsored|promoted|reklama|sponsorowane|materiał sponsorowany|anzeige|werbung|publicité|annonce|publicidad|anuncio|publicidade|pubblicità|advertentie|реклама)$/iu;
        // A heading or a table cell with that word is the article speaking.
        const isLabel = el => AD_LABEL.test(ownText(el).replace(/^[^\p{L}]+|[^\p{L}]+$/gu, ''))
            && !el.closest('h1, h2, h3, h4, h5, h6, li, td, th, dt, dd, figcaption, caption');
        const textNodes = el => document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        const labels = new Set();
        for (let walker = textNodes(document.body), node = walker.nextNode(); node; node = walker.nextNode()) {
            const text = node.textContent.trim();
            if (text && text.length < 40 && isLabel(node.parentElement)) {
                labels.add(node.parentElement);
            }
        }
        const saysMore = el => {
            let length = 0;
            for (let walker = textNodes(el), node = walker.nextNode(); node && length <= 2; node = walker.nextNode()) {
                if (!labels.has(node.parentElement)) {
                    length += node.textContent.trim().length;
                }
            }
            return length > 2;
        };
        // An advertisement is a link. A picture that is not is content.
        const hasPicture = el => [...el.querySelectorAll('img')].some(img => {
            const r = img.getBoundingClientRect();
            return r.width > 100 && r.height > 60 && !img.closest('a[href]');
        });
        const slots = [...labels].map(label => {
            let slot = label;
            for (let up = slot.parentElement; up && up !== main && up !== document.body && !saysMore(up) && !hasPicture(up); up = slot.parentElement) {
                slot = up;
            }
            return slot;
        });

        // Stand-ins. A site fills an empty advertisement slot with its logo
        // until the advertisement arrives, and keeps the slot out of sight.
        // That is a picture which the page has loaded and does not show, in
        // a hidden block without any text. A picture that has not loaded
        // may be a real one that waits for the reader to scroll, so it
        // counts only without a description and with its file in the
        // article more than once. A slot that is open for a moment shows
        // the same file, so small copies without a description go as well.
        // And before the reader scrolls every slot may be open. Then the
        // file is known by this: small, no description, there more than
        // once, and each time alone in a block that says nothing. An icon
        // next to words or in a table is none of that.
        const unseen = el => {
            // Such a wrapper has no box of its own. What is inside decides.
            if (getComputedStyle(el).display === 'contents') {
                return !ownText(el) && [...el.children].every(unseen);
            }
            const r = el.getBoundingClientRect();
            return r.width < 1 || r.height < 1 || !el.checkVisibility();
        };
        // Code is not text.
        const silent = el => {
            for (let walker = textNodes(el), node = walker.nextNode(); node; node = walker.nextNode()) {
                if (node.textContent.trim() && !node.parentElement.closest('script, style, noscript')) {
                    return false;
                }
            }
            return true;
        };
        const pictures = tagged.filter(copy => copy.localName === 'img')
            .map(copy => ({ copy, img: original(copy), url: pictureURL(copy) }))
            .filter(p => p.url && p.img && p.img.localName === 'img');
        const times = new Map();
        pictures.forEach(p => times.set(p.url, (times.get(p.url) || 0) + 1));
        const hidden = pictures.filter(({ img, url }) => {
            if (!unseen(img)) {
                return false;
            }
            let block = img;
            while (block.parentElement && block.parentElement !== document.body && unseen(block.parentElement)) {
                block = block.parentElement;
            }
            if (!silent(block)) {
                return false;
            }
            // Loaded means: the very file that would be saved.
            return img.complete && img.naturalWidth > 0 ? img.currentSrc === url : !img.alt.trim() && times.get(url) > 1;
        });
        const files = new Set(hidden.map(p => p.url));
        const small = img => {
            const r = img.getBoundingClientRect();
            return Math.max(r.width, r.height, img.naturalWidth, img.naturalHeight) <= 100;
        };
        const alone = img => {
            let block = img.parentElement;
            while (block && block !== document.body && /^(inline|contents)/.test(getComputedStyle(block).display)) {
                block = block.parentElement;
            }
            return block && silent(block) && !img.closest('td, th, li, dt, dd');
        };
        const standIns = pictures.filter(p => hidden.includes(p) || (!p.img.alt.trim() && small(p.img)
            && (files.has(p.url) || (times.get(p.url) > 1 && alone(p.img)))));

        const junk = el => (main && !main.contains(el) && !el.contains(main))
            || slots.some(slot => slot.contains(el))
            || el.closest('nav, [role=navigation]');
        const drop = [];
        for (const copy of tagged) {
            // In page order, so what sits inside a dropped block is covered.
            if (drop.length && drop[drop.length - 1].contains(copy)) {
                continue;
            }
            const el = original(copy);
            if (el && junk(el)) {
                drop.push(copy);
            }
        }
        // Losing a third of the text means the page was misread, not cleaned.
        const gone = drop.reduce((n, copy) => n + copy.textContent.length, 0);
        const empty = el => !el.textContent.trim()
            && !el.querySelector('img, picture, math, svg, video, audio, canvas, iframe, table, hr');
        // Stand-ins hold no text and go either way.
        [...(gone <= root.textContent.length / 3 ? drop : []), ...standIns.map(p => p.copy)].forEach(copy => {
            let up = copy.parentElement;
            copy.remove();
            // Wrappers that held nothing else.
            while (up && up !== root && empty(up)) {
                const next = up.parentElement;
                up.remove();
                up = next;
            }
        });
    }

    const kept = new Set([...root.querySelectorAll('[data-2read]')].map(original));
    root.querySelectorAll('[data-2read]').forEach(el => el.removeAttribute('data-2read'));

    // The lead picture. Many sites put it in a block of its own next to the
    // title, outside the container that holds the text, and Readability
    // takes only that container. So look for it on the page: the largest
    // picture between the title and the first paragraph that was kept, in
    // the same column, and not part of the navigation, a sidebar or a
    // teaser for another article.
    if (paired) {
        const shown = el => el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
        const place = el => {
            const r = el.getBoundingClientRect();
            return { x: r.left + scrollX, y: r.top + scrollY, w: r.width, h: r.height };
        };
        const addresses = img => [img.currentSrc, img.getAttribute('src') && img.src, ...listed(img).map(c => c.url)]
            .filter(Boolean).map(url => {
                try {
                    return new URL(url, document.baseURI).href;
                } catch {
                    return '';
                }
            });
        const first = [...kept].filter(el => el && ownText(el).length >= 80 && shown(el)).map(place)
            .filter(p => p.w > 0).sort((a, b) => a.y - b.y)[0];
        if (first) {
            const headings = [...document.querySelectorAll('h1')].filter(shown);
            const wanted = (article.title || '').trim().slice(0, 30).toLowerCase();
            const heading = headings.find(h => wanted && h.textContent.toLowerCase().includes(wanted)) || headings[0];
            const top = heading ? place(heading).y : first.y - 600;
            const here = location.href.split(/[?#]/)[0];
            const teaser = el => {
                const link = el.closest('a[href]');
                const to = link ? link.href.split(/[?#]/)[0] : here;
                return to !== here && !/\.(jpe?g|png|gif|webp|avif)$/i.test(to);
            };
            // Readability rebuilds some pictures, so position alone does not
            // tell whether one was kept. Its address does.
            const saved = new Set([...root.querySelectorAll('img')].flatMap(addresses));
            const isKept = el => kept.has(el) || addresses(el).some(url => saved.has(url));
            const overlap = p => Math.min(p.x + p.w, first.x + first.w) - Math.max(p.x, first.x);
            const placed = [...document.querySelectorAll('img')].filter(shown).map(el => ({ el, ...place(el) }))
                .filter(p => p.w >= 300 && p.h >= 150
                    && p.y > top - 900 && p.y < first.y + 50 && overlap(p) >= first.w / 2
                    && !p.el.closest('nav, aside, footer, [role=navigation], [role=banner], [role=complementary]')
                    && !teaser(p.el));
            // Nothing to do when a picture in that place was kept already.
            const lead = placed.some(p => isKept(p.el)) ? null : placed.sort((a, b) => b.w * b.h - a.w * a.h)[0];
            if (lead) {
                const img = doc.importNode(lead.el, false);
                // What the browser chose, also from a <picture>.
                if (!img.getAttribute('srcset') && lead.el.currentSrc) {
                    img.setAttribute('src', lead.el.currentSrc);
                }
                const figure = doc.createElement('figure');
                figure.append(img);
                const frame = lead.el.closest('figure');
                const caption = frame && frame.querySelectorAll('img').length === 1 && frame.querySelector('figcaption');
                const text = caption ? caption.textContent.trim().replace(/\s+/g, ' ').slice(0, 500) : '';
                if (text) {
                    const figcaption = doc.createElement('figcaption');
                    figcaption.textContent = text;
                    figure.append(figcaption);
                }
                root.prepend(figure);
            }
        }
    }

    // Sites often put a small placeholder in src and the real picture in
    // srcset. Take the largest candidate that is not needlessly big.
    function pictureURL(img) {
        const candidates = listed(img).map(({ url, size }) => {
            const n = parseFloat(size);
            // "2x" counts as twice a typical column.
            return { url, width: size.endsWith('w') ? n : n * maxWidth / 2 };
        }).filter(c => c.url && c.width > 0).sort((a, b) => a.width - b.width);
        const fitting = candidates.filter(c => c.width <= maxWidth);
        const pick = fitting.pop() || candidates[0];
        try {
            return pick ? new URL(pick.url, document.baseURI).href : img.getAttribute('src') ? img.src : '';
        } catch {
            return '';
        }
    }

    const images = {};
    const keys = new Map();
    root.querySelectorAll('img').forEach(img => {
        // A layered picture is sent as the note made above, not as an address.
        const drawn = layered[(/^layers:(\d+)$/.exec(img.getAttribute('src') || '') || [])[1]];
        const url = drawn ? img.getAttribute('src') : pictureURL(img);
        let key = keys.get(url);
        if (url && !key && keys.size < maxImages) {
            key = `img${String(keys.size).padStart(6, '0')}`;
            keys.set(url, key);
            images[key] = drawn || url;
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

// Paints a picture that the page had built from layers, see extractArticle.
// A layer that cannot be loaded would spoil it, so the picture is skipped then.
async function paintLayers({ width, height, layers }, load) {
    // Twice the size on the page, for sharp edges on dense screens.
    const scale = 2;
    try {
        const canvas = new OffscreenCanvas(width * scale, height * scale);
        const ctx = canvas.getContext('2d');
        ctx.scale(scale, scale);
        for (const layer of layers) {
            if (layer.color) {
                ctx.fillStyle = layer.color;
                ctx.fillRect(layer.x, layer.y, layer.w, layer.h);
                continue;
            }
            const blob = await load(layer.url);
            if (!blob) {
                return null;
            }
            const bitmap = await createImageBitmap(blob);
            ctx.drawImage(bitmap, layer.x, layer.y, layer.w, layer.h);
            bitmap.close();
        }
        return await canvas.convertToBlob({ type: 'image/png' });
    } catch (e) {
        console.warn('2read: skipping layered picture', e);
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
            const [key, source] = next;
            const blob = typeof source === 'string' ? await fetchImage(source) : await paintLayers(source, fetchImage);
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

// Runs Readability in the tab. The click on the toolbar button gave us
// access to it.
async function extract(tabId) {
    let article;
    try {
        const target = { tabId };
        await chrome.scripting.executeScript({ target, files: ['Readability.js'] });
        const [injection] = await chrome.scripting.executeScript({
            target,
            func: extractArticle,
            args: [MAX_IMAGES, MAX_IMAGE_WIDTH],
        });
        article = injection && injection.result;
    } catch (e) {
        console.warn('2read:', e);
        throw new Error('This page cannot be saved');
    }
    if (!article) {
        throw new Error('No article found on this page');
    }
    return article;
}

// What the popup shows before anything is uploaded.
async function preview(tabId) {
    show(tabId, '', DEFAULT_TITLE);
    try {
        const article = await extract(tabId);
        previewed = { tabId, article, at: Date.now() };
        let site = article.siteName;
        if (!site) {
            site = new URL(article.url).host;
        }
        return { title: article.title, site, images: Object.keys(article.images).length };
    } catch (e) {
        return { error: e.message };
    }
}

// Puts the bookmark into the 2read folder. Only the ID of that folder is
// remembered, so it can be renamed or moved and is still the one. Bookmarks
// are never looked up: a folder that was deleted shows as a failed create,
// and a new one is made.
async function file(title, url) {
    const { folderId } = await chrome.storage.local.get('folderId');
    if (folderId) {
        try {
            await chrome.bookmarks.create({ parentId: folderId, title, url });
            return;
        } catch { /* the folder is gone */ }
    }
    const folder = await chrome.bookmarks.create({ title: FOLDER_TITLE });
    await chrome.storage.local.set({ folderId: folder.id });
    await chrome.bookmarks.create({ parentId: folder.id, title, url });
}

// One at a time, or two first saves would each make a folder.
function bookmark(title, url) {
    // Firefox for Android has no bookmarks. The saved article still opens.
    if (!chrome.bookmarks) {
        return Promise.resolve();
    }
    const filed = filing.then(() => file(title, url));
    filing = filed.catch(() => {});
    return filed;
}

async function save(tabId, style) {
    let article;
    if (previewed && previewed.tabId === tabId && Date.now() - previewed.at < PREVIEW_TTL_MS) {
        article = previewed.article;
    } else {
        article = await extract(tabId);
    }
    previewed = null;
    article.style = style;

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
    const tab = await chrome.tabs.get(tabId);
    const place = { url, index: tab.index + 1 };
    // Firefox for Android refuses the whole call when this is set.
    if ((await chrome.runtime.getPlatformInfo()).os !== 'android') {
        place.openerTabId = tab.id;
    }
    await chrome.tabs.create(place);
    await bookmark(article.title || url, url);
}

function show(tabId, text, title) {
    // The tab may be gone by now, which is fine.
    chrome.action.setBadgeText({ tabId, text }).catch(() => {});
    chrome.action.setTitle({ tabId, title }).catch(() => {});
}

// Saves the article and resolves to what the popup should show. The badge
// carries the same news in case the popup is gone by then.
async function start(tabId, style) {
    if (busy.has(tabId)) {
        return { error: 'Already saving this page' };
    }
    busy.add(tabId);
    chrome.action.setBadgeBackgroundColor({ color: '#fde94a' });
    show(tabId, '...', 'Saving this article');
    try {
        await save(tabId, style);
        show(tabId, '', DEFAULT_TITLE);
        return { ok: true };
    } catch (e) {
        chrome.action.setBadgeBackgroundColor({ tabId, color: '#d93025' }).catch(() => {});
        show(tabId, '!', `2read: ${e.message}`);
        return { error: e.message };
    } finally {
        busy.delete(tabId);
    }
}

// The popup asks for a preview when it opens and for a save when its button
// is pressed. The work happens here because a popup dies with its window.
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.type === 'preview') {
        preview(message.tabId).then(sendResponse);
        return true;
    }
    if (message.type === 'save') {
        start(message.tabId, message.style).then(sendResponse);
        return true;
    }
    return false;
});
