// The names the server knows, see server/render.go. The first is the default.
const STYLES = ['serif', 'sans', 'compact'];

const sheet = document.getElementById('sheet');
const title = document.getElementById('title');
const source = document.getElementById('source');
const styles = document.getElementById('styles');
const error = document.getElementById('error');
const saveButton = document.getElementById('save');
let tabId;

function rememberedStyle() {
    try {
        const style = localStorage.getItem('style');
        return STYLES.includes(style) ? style : STYLES[0];
    } catch {
        return STYLES[0];
    }
}

function chosenStyle() {
    return styles.querySelector('input:checked').value;
}

function fail(message) {
    error.textContent = message;
    error.hidden = false;
}

async function init() {
    styles.querySelector(`input[value="${rememberedStyle()}"]`).checked = true;
    sheet.dataset.style = chosenStyle();
    sheet.classList.add('is-quiet');

    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    tabId = tab.id;
    const preview = await chrome.runtime.sendMessage({ type: 'preview', tabId })
        .catch(() => ({ error: 'This page cannot be saved' }));
    if (preview.error) {
        title.textContent = preview.error;
        styles.disabled = true;
        return;
    }
    sheet.classList.remove('is-quiet');
    title.textContent = preview.title || 'Untitled';
    const pictures = preview.images === 1 ? '1 picture' : `${preview.images} pictures`;
    source.textContent = [preview.site, preview.images ? pictures : ''].filter(Boolean).join(', ');
    saveButton.disabled = false;
    saveButton.focus();
}

styles.addEventListener('change', () => {
    sheet.dataset.style = chosenStyle();
    try {
        localStorage.setItem('style', chosenStyle());
    } catch { /* the choice just is not remembered */ }
});

saveButton.addEventListener('click', async () => {
    // Must be the first call so it still counts as the user's click. It
    // resolves at once when access to all sites is already granted.
    const granted = await chrome.permissions.request({ origins: ['<all_urls>'] }).catch(() => true);
    if (!granted) {
        fail('2read needs access to web sites to fetch the article and its pictures.');
        return;
    }
    error.hidden = true;
    saveButton.disabled = true;
    styles.disabled = true;
    saveButton.textContent = 'Saving…';
    const result = await chrome.runtime.sendMessage({ type: 'save', tabId, style: chosenStyle() })
        .catch(e => ({ error: e.message }));
    if (result && result.error) {
        fail(result.error);
        saveButton.textContent = 'Save article';
        saveButton.disabled = false;
        styles.disabled = false;
        return;
    }
    // The saved article has opened in a new tab.
    window.close();
});

init();
