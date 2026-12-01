// 2read.net: the reading style and day or night switches, and which install
// button comes first. The page works without this file.
(function () {
    'use strict';

    var root = document.documentElement;
    var STYLES = ['serif', 'sans', 'compact'];
    var SCHEMES = ['auto', 'light', 'dark'];
    var DARK = /\(\s*prefers-color-scheme\s*:\s*dark\s*\)/g;

    // Storage can be switched off or full. The page must not care.
    function recall(key, allowed) {
        try {
            var value = localStorage.getItem(key);
            return allowed.indexOf(value) < 0 ? allowed[0] : value;
        } catch (e) {
            return allowed[0];
        }
    }
    function remember(key, value) {
        try { localStorage.setItem(key, value); } catch (e) { /* not kept, that is all */ }
    }

    var style = recall('style', STYLES);
    var scheme = recall('scheme', SCHEMES);

    function links() {
        return [].slice.call(document.querySelectorAll('link[data-style]'));
    }

    // Light and Dark are forced by rewriting the "dark" media conditions of
    // the loaded sheets, so the style files stay exactly as the server has
    // them. This map remembers what each condition said.
    var conditions = new Map();

    function forced(text) {
        if (scheme === 'light') { return 'not all'; }
        if (scheme === 'dark') { return text.replace(DARK, 'all'); }
        return text;
    }

    function applyScheme() {
        conditions.forEach(function (text, rule) {
            if (!rule.parentStyleSheet) { conditions.delete(rule); }
        });
        [].forEach.call(document.styleSheets, function (sheet) {
            var rules;
            try { rules = sheet.cssRules; } catch (e) { return; }
            [].forEach.call(rules, function (rule) {
                if (!rule.media || conditions.has(rule)) { return; }
                DARK.lastIndex = 0;
                if (DARK.test(rule.media.mediaText)) { conditions.set(rule, rule.media.mediaText); }
            });
        });
        conditions.forEach(function (text, rule) { rule.media.mediaText = forced(text); });

        // Pictures that come in a day and a night version.
        [].forEach.call(document.querySelectorAll('source[media], source[data-media]'), function (source) {
            if (!source.dataset.media) { source.dataset.media = source.media; }
            source.media = forced(source.dataset.media);
        });

        root.style.colorScheme = scheme === 'auto' ? '' : scheme;
    }

    function arrived(link) {
        try { return link.sheet.cssRules.length > 0; } catch (e) { return false; }
    }

    function applyStyle() {
        var all = links();
        var wanted = all.filter(function (link) { return link.dataset.style === style; })[0];
        if (!wanted) { return; }
        function settle() {
            // Still the wanted one? A second click may have come meanwhile.
            if (wanted.dataset.style !== style) { return; }
            all.forEach(function (link) { link.disabled = link !== wanted; });
            applyScheme();
        }
        // The old sheet stays on until the new one has arrived: no flash.
        // Browsers differ on whether switching a sheet back on loads it anew.
        wanted.addEventListener('load', settle, { once: true });
        wanted.disabled = false;
        if (arrived(wanted)) { settle(); }
    }

    function showChoice() {
        [].forEach.call(document.querySelectorAll('button[data-style]'), function (button) {
            button.disabled = false;
            button.setAttribute('aria-pressed', String(button.dataset.style === style));
        });
        [].forEach.call(document.querySelectorAll('button[data-scheme]'), function (button) {
            button.setAttribute('aria-pressed', String(button.dataset.scheme === scheme));
        });
    }

    root.classList.add('js');
    applyStyle();
    applyScheme();

    document.addEventListener('click', function (event) {
        var button = event.target.closest && event.target.closest('button[data-style], button[data-scheme]');
        if (!button) { return; }
        if (button.dataset.style) {
            style = button.dataset.style;
            remember('style', style);
            applyStyle();
        } else {
            scheme = button.dataset.scheme;
            remember('scheme', scheme);
            applyScheme();
        }
        showChoice();
    });

    document.addEventListener('DOMContentLoaded', function () {
        showChoice();
        applyScheme();

        // The visitor's own browser first. Firefox leads in the page itself.
        var ua = navigator.userAgent;
        if (/Chrome\//.test(ua) && !/Firefox\//.test(ua)) {
            [].forEach.call(document.querySelectorAll('.install'), function (row) {
                var chrome = row.querySelector('[data-browser="chrome"]');
                if (chrome) { row.insertBefore(chrome, row.firstChild); }
            });
        }
    });
})();
