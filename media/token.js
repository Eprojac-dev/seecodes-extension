(function(window) {
    const tk = {};
    const utils = window.appUtils;

    tk.renderEstimate = function(el, est) {
        if (!el) return;
        
        // Task 1: Do not show Context size on Run tab if it is < model max allowed size 2/3
        // We assume 'token-estimate' is the ID for the Run tab element
        const isRunTab = (el.id === 'token-estimate');
        const container = el.closest('.token-box');

        if (est && isRunTab && container) {
            const limit = est.limitTokens || 0;
            const total = est.totalTokens || 0;
            // If valid estimate and usage is less than 2/3 of limit
            if (limit > 0 && total < (limit * 2 / 3)) {
                container.style.display = 'none';
            } else {
                container.style.display = 'block';
            }
        } else if (isRunTab && container && !est) {
            // If estimating (est is null/undefined), ensure it is visible to show "Estimating..."
            container.style.display = 'block';
        }

        if (!est) {
            el.classList.remove('over');
            el.textContent = 'Estimating…';
            return;
        }
        
        const total = est.totalTokens || 0;
        const limit = est.limitTokens || 0;
        const isOver = !!est.overLimit;

        el.classList.toggle('over', isOver);
        el.textContent = `~${utils.formatNum(total)} tokens / limit ${utils.formatNum(limit)} (${est.provider})`;
        
        if (est.warnings && est.warnings.length) {
            utils.log(document.getElementById('logs-container'), `Token warning: ${est.warnings[0]}`, 'warn');
        }
    };

    window.appToken = tk;
})(window);

