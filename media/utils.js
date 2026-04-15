(function(window) {
    const utils = {};

    utils.byId = function(id) {
        return document.getElementById(id);
    };

    utils.log = function(container, msg, level = 'info') {
        if (!container) return;
        const line = document.createElement('div');
        line.className = `log-line ${level}`;
        const ts = new Date().toLocaleTimeString();
        line.textContent = `[${ts}] ${msg}`;
        container.appendChild(line);
        container.scrollTop = container.scrollHeight;
    };

    utils.formatNum = function(n) {
        try { return Number(n || 0).toLocaleString(); } catch { return String(n || 0); }
    };

    utils.escapeHtml = function(s) {
        return String(s)
          .replaceAll('&', '&amp;')
          .replaceAll('<', '&lt;')
          .replaceAll('>', '&gt;')
          .replaceAll('"', '&quot;')
          .replaceAll("'", '&#039;');
    };

    // Localization helper
    utils.t = function(key, params) {
        const l10n = window.l10n || {};
        let text = l10n[key] || key;
        if (params && typeof params === 'object') {
            for (const k in params) {
                text = text.replace(`{${k}}`, params[k]);
            }
        }
        return text;
    };

    window.appUtils = utils;
})(window);

