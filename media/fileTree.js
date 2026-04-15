(function(window) {
    const ft = {};
    const utils = window.appUtils;

    function getFileExtension(filePath) {
        const base = (filePath.split('/').pop() || '').trim();
        if (!base) return '(no ext)';
        if (base.startsWith('.') && base.indexOf('.', 1) === -1) return '(dotfile)';
        const idx = base.lastIndexOf('.');
        if (idx <= 0 || idx === base.length - 1) return '(no ext)';
        return `.${base.slice(idx + 1).toLowerCase()}`;
    }

    function isBinaryOrImageExtension(ext) {
        const lower = String(ext || '').toLowerCase();
        const bin = new Set([
            '.md','.pdf','.pyc','.pyo','.pyd','.png','.jpg','.jpeg','.gif','.webp','.ico','.icns','.cur',
            '.bmp','.tif','.tiff','.svg','.heic','.heif','.avif','.jp2','.zip','.gz','.bz2','.xz','.7z',
            '.rar','.tar','.tgz','.mp3','.mp4','.mov','.mkv','.wav','.flac','.m4a','.ogg','.webm','.ttf',
            '.otf','.woff','.woff2','.eot','.jar','.exe','.dll','.so','.dylib','.bin','.dat','.db','.sqlite',
            '.sqlite3','.wasm','.vsix','.psd','.ai','.eps','.sketch'
        ]);
        return bin.has(lower);
    }

    ft.getFileExtension = getFileExtension;
    ft.isBinaryOrImageExtension = isBinaryOrImageExtension;

    ft.renderFileTree = function(container, files, state, callbacks) {
        container.innerHTML = '';
        state.fileCheckboxes.clear();
        state.fileElements.clear();
        state.fileExtByPath.clear();
        
        if (!state.expandedPaths) state.expandedPaths = new Set();

        if (!files || !files.length) { container.textContent = 'No files.'; return; }

        const root = { name: "root", children: {} };
        files.forEach(f => {
            const parts = f.split('/');
            let cur = root;
            parts.forEach((p, i) => {
                if (!cur.children[p]) cur.children[p] = { name: p, children: {}, isFile: i === parts.length - 1, path: parts.slice(0, i+1).join('/') };
                cur = cur.children[p];
            });
        });

        // Task 2: Semi-automatic mode logic
        // If state.preSelectedFiles is provided, calculate checks based on it.
        const preSel = state.preSelectedFiles;

        function calculatePreSelection(node) {
            if (node.isFile) {
                // Check if file is in the AI selection set
                node.checked = preSel.has(node.path);
                return node.checked;
            }
            // Folder: Check if ANY child is checked
            let anyChildChecked = false;
            Object.keys(node.children).forEach(k => {
                if (calculatePreSelection(node.children[k])) {
                    anyChildChecked = true;
                }
            });
            // If no files selected in this folder, it is deselected.
            node.checked = anyChildChecked;
            return anyChildChecked;
        }

        if (preSel) {
            calculatePreSelection(root);
        }

        function sortedKeys(node) {
            return Object.keys(node.children).sort((a, b) => {
                const na = node.children[a];
                const nb = node.children[b];
                if (na.isFile !== nb.isFile) return na.isFile ? 1 : -1;
                return a.localeCompare(b);
            });
        }

        function buildNode(node) {
            const li = document.createElement('li');
            const isContext = node.path.startsWith('context/');

            if (node.isFile) {
                li.className = 'file-node';
                const label = document.createElement('label');
                label.className = 'file-label';
                const chk = document.createElement('input');
                chk.type = 'checkbox';
                chk.className = 'file-checkbox';
                
                let checked = true;
                if (preSel) {
                    // Use calculated state from AI selection
                    checked = !!node.checked;
                } else {
                    // Default behavior
                    if (state.gitIgnoredSet.has(node.path)) checked = false;
                }
                
                chk.checked = checked;
                chk.onchange = () => callbacks.onFileChange(node.path, chk.checked);

                const ext = getFileExtension(node.path);
                state.fileCheckboxes.set(node.path, chk);
                state.fileElements.set(node.path, li);
                state.fileExtByPath.set(node.path, ext);
                
                const icon = document.createElement('span');
                icon.className = 'file-icon';
                icon.textContent = ext.replace('.', '').substring(0, 4).toUpperCase();
                
                const name = document.createElement('span');
                name.className = 'file-name';
                name.textContent = node.name;

                label.appendChild(chk);
                label.appendChild(icon);
                label.appendChild(name);
                li.appendChild(label);
                
                if (state.gitIgnoredSet.has(node.path)) {
                    const b = document.createElement('span');
                    b.className = 'badge ignored';
                    b.textContent = 'ignored';
                    label.appendChild(b);
                }
                
                if (isContext) {
                    const b = document.createElement('span');
                    b.className = 'badge context';
                    b.textContent = 'CTX';
                    b.style.backgroundColor = '#6200ea';
                    b.style.color = '#fff';
                    label.appendChild(b);
                }

            } else {
                li.className = 'folder-node';
                const det = document.createElement('details');
                
                if (state.expandedPaths.has(node.path)) {
                    det.open = true;
                }
                
                det.ontoggle = () => {
                    if (det.open) {
                        state.expandedPaths.add(node.path);
                    } else {
                        state.expandedPaths.delete(node.path);
                    }
                };

                const sum = document.createElement('summary');
                sum.className = 'folder-summary';
                
                const chk = document.createElement('input');
                chk.type = 'checkbox';
                chk.className = 'folder-checkbox';
                
                if (preSel) {
                    // Use calculated state: deselected if 0 children selected
                    chk.checked = !!node.checked;
                } else {
                    chk.checked = true;
                }
                
                chk.onclick = (e) => e.stopPropagation();
                chk.onchange = () => {
                    const allChecks = li.querySelectorAll('input.file-checkbox');
                    allChecks.forEach(c => {
                        if (!c.disabled) c.checked = chk.checked;
                    });
                    callbacks.onFolderChange();
                };

                const icon = document.createElement('span');
                icon.className = 'folder-icon';
                
                const name = document.createElement('span');
                name.className = 'folder-name';
                name.textContent = node.name;
                
                sum.appendChild(chk);
                sum.appendChild(icon);
                sum.appendChild(name);

                if (isContext && node.path === 'context') {
                     const b = document.createElement('span');
                     b.className = 'badge context-root';
                     b.textContent = 'READ-ONLY';
                     b.style.backgroundColor = '#6200ea';
                     b.style.color = '#fff';
                     b.style.fontSize = '9px';
                     b.style.marginLeft = '5px';
                     b.style.padding = '2px 4px';
                     b.style.borderRadius = '3px';
                     sum.appendChild(b);
                }

                const ul = document.createElement('ul');
                ul.className = 'file-sublist';
                sortedKeys(node).forEach(k => ul.appendChild(buildNode(node.children[k])));
                det.append(sum, ul);
                li.appendChild(det);
            }
            return li;
        }

        const ul = document.createElement('ul');
        ul.className = 'file-list';
        sortedKeys(root).forEach(k => ul.appendChild(buildNode(root.children[k])));
        container.appendChild(ul);
    };

    ft.renderExtensionFilters = function(container, files, state, callbacks) {
        container.innerHTML = '';
        const counts = new Map();
        files.forEach(f => {
            const ext = getFileExtension(f);
            counts.set(ext, (counts.get(ext) || 0) + 1);
        });
        
        const exts = Array.from(counts.keys()).sort();
        
        if (state.extFilters.size === 0) {
            exts.forEach(e => state.extFilters.set(e, !isBinaryOrImageExtension(e)));
        }

        exts.forEach(ext => {
            const label = document.createElement('label');
            label.className = 'ext-item';
            const chk = document.createElement('input');
            chk.type = 'checkbox';
            chk.checked = state.extFilters.get(ext) !== false;
            chk.onchange = () => {
                state.extFilters.set(ext, chk.checked);
                callbacks.onFilterChange();
            };
            
            const text = document.createElement('span');
            text.textContent = `${ext} (${counts.get(ext)})`;
            
            label.append(chk, text);
            container.appendChild(label);
        });
    };

    ft.renderSpecialFiles = function(container, allFiles, fileCheckboxes, extFilters, gitIgnoredSet, callbacks) {
        if (!container) return;
        container.innerHTML = '';

        function isSpecial(f) {
            const name = f.split('/').pop().toLowerCase();
            const specials = new Set([
                'dockerfile', 'docker-compose.yml', 'docker-compose.yaml', 'makefile', 
                'cmakelists.txt', 'package.json', 'requirements.txt', 'pyproject.toml', 
                '.gitignore', '.env', '.env.example', 'cargo.toml', 'go.mod', 'tsconfig.json'
            ]);
            if (specials.has(name)) return true;
            if (name.startsWith('dockerfile')) return true;
            return false;
        }

        const candidates = allFiles.filter(f => {
            const cb = fileCheckboxes.get(f);
            if (!cb) return false;
            if (cb.checked && !cb.disabled) return false; 
            
            return isSpecial(f) || gitIgnoredSet.has(f);
        });

        if (candidates.length === 0) {
            container.textContent = 'No deselected special files.';
            return;
        }

        const ul = document.createElement('ul');
        ul.className = 'file-list special-tree';

        candidates.forEach(f => {
            const li = document.createElement('li');
            li.className = 'file-node';
            const label = document.createElement('label');
            label.className = 'file-label';
            
            const chk = document.createElement('input');
            chk.type = 'checkbox';
            chk.checked = false;
            chk.onchange = () => {
                const mainCb = fileCheckboxes.get(f);
                if (mainCb) {
                    mainCb.disabled = false;
                    mainCb.checked = true;
                    const el = mainCb.parentElement.parentElement;
                    el.classList.remove('hidden-by-filter');
                }
                callbacks.onFilterChange(); 
            };

            const name = document.createElement('span');
            name.className = 'file-name';
            name.textContent = f;
            
            label.appendChild(chk);
            label.appendChild(name);
            
            if (gitIgnoredSet.has(f)) {
                const b = document.createElement('span');
                b.className = 'badge ignored';
                b.textContent = 'ignored';
                label.appendChild(b);
            }

            li.appendChild(label);
            ul.appendChild(li);
        });
        
        container.appendChild(ul);
    };

    window.appFileTree = ft;
})(window);

