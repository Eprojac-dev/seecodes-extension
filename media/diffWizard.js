(function () {
  function createDiffWizard({ vscode, log, title } = {}) {
    // Requires media/diffParser.js to be loaded
    const parser = window.parseUnifiedDiff;
    const utils = window.appUtils;

    function asFiles(model) {
      if (!model) return [];
      if (Array.isArray(model)) return model;
      if (Array.isArray(model.files)) return model.files;
      return [];
    }

    function render(model, container) {
      container.innerHTML = '';
      const files = asFiles(model);

      if (!files.length) {
        container.textContent = 'No changes.';
        return;
      }

      // Simplified rendering for brevity - kept for legacy sidebar behavior
      files.forEach((f) => {
        const div = document.createElement('div');
        div.className = 'diff-file';
        div.textContent = `${f.status || 'modified'}: ${f.path || f.key || 'UNKNOWN'}`;

        const hunksDiv = document.createElement('div');
        (f.hunks || []).forEach((h) => {
          const pre = document.createElement('pre');
          pre.textContent = (h.header || '') + '\n' + (h.lines || []).join('\n');
          hunksDiv.appendChild(pre);
        });

        div.appendChild(hunksDiv);
        container.appendChild(div);
      });
    }

    function open(diffText) {
      const model = parser(diffText);
      const files = asFiles(model);

      if (log) log(`Opened diff wizard for ${files.length} files.`);

      // Legacy component: actual apply happens in DiffWizardPanel (separate panel).
      // vscode.postMessage({ type: 'applyDiff', selection: ... });
    }

    return { open, show: open };
  }

  window.createDiffWizard = createDiffWizard;
})();

