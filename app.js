/* eslint-disable no-unused-vars */
(function () {
    const $ = (sel, ctx = document) => ctx.querySelector(sel);
    const $$ = (sel, ctx = document) => Array.from(ctx.querySelectorAll(sel));

    // --- State ---
    const state = {
        method: 'GET',
        url: '',
        qparams: [], // [{k,v}]
        headers: [], // [{k,v}]
        bodyMode: 'json', // 'json' | 'raw'
        jsonText: '{\n  "example": "value"\n}',
        rawText: '',
        useContentTypeJson: true,
        useConvertToJson: true,
        convertDepth: 4,
        auth: { type: 'none', user: '', pass: '', token: '' },
        opts: { timeout: null, proxy: '', follow: false, maxRedir: null, skipCert: false },
    };

    // --- Monaco init (optional) ---
    let monacoEditor = null;
    function initMonacoIfPossible() {
        const container = $('#monaco-container');
        if (!window.__USE_MONACO__ || !window.__monacoLoaderLoaded) {
            $('#json-fallback').classList.remove('hidden');
            return;
        }
        // Configure AMD loader
        window.require.config({ paths: { 'vs': 'https://cdn.jsdelivr.net/npm/monaco-editor@0.52.0/min/vs' } });
        window.require(['vs/editor/editor.main'], function () {
            monacoEditor = monaco.editor.create(container, {
                value: state.jsonText,
                language: 'json',
                automaticLayout: true,
                minimap: { enabled: false },
                theme: 'vs-dark',
                fontLigatures: true,
                fontSize: 13,
            });
            monacoEditor.onDidChangeModelContent(() => {
                state.jsonText = monacoEditor.getValue();
                validateJson();
                renderAll();
            });
            validateJson();
            renderAll();
        });
    }

    // --- Utility: JSON validation ---
    function validateJson() {
        const out = $('#json-status');
        try {
            JSON.parse(getJsonText());
            out.textContent = 'JSON looks good.';
            out.className = 'status ok';
            return true;
        } catch (e) {
            out.textContent = 'Invalid JSON: ' + e.message;
            out.className = 'status err';
            return false;
        }
    }

    function getJsonText() {
        return monacoEditor ? monacoEditor.getValue() : $('#json-fallback').value;
    }

    // --- Dynamic KV rows ---
    function addKvRow(containerId, k = '', v = '') {
        const wrap = document.createElement('div');
        wrap.className = 'kv';
        wrap.innerHTML = `
      <input class="k" placeholder="Key" value="${k}" />
      <input class="v" placeholder="Value" value="${v}" />
      <button type="button" class="rm" aria-label="Remove">✕</button>`;
        $("#" + containerId).appendChild(wrap);
        wrap.querySelector('.rm').addEventListener('click', () => {
            wrap.remove();
            onInputsChanged();
        });
        ['.k', '.v'].forEach(sel => wrap.querySelector(sel).addEventListener('input', onInputsChanged));
    }

    function readKvRows(containerId) {
        return $$('#' + containerId + ' .kv').map(row => {
            const k = row.querySelector('.k').value.trim();
            const v = row.querySelector('.v').value;
            return k ? { k, v } : null;
        }).filter(Boolean);
    }

    // --- Safe quoting for PowerShell strings ---
    function psq(s) {
        // Single-quote and escape internal '
        return `'${String(s).replace(/'/g, "''")}'`;
    }

    function needsPsKeyQuotes(key) {
        return !/^[_A-Za-z0-9]+$/.test(key);
    }

    function buildQueryString(params) {
        if (!params.length) return '';
        const usp = new URLSearchParams();
        params.forEach(({ k, v }) => usp.append(k, v));
        const qs = usp.toString();
        return qs ? ('?' + qs) : '';
    }

    function buildHeaders(headers) {
        const map = {};
        headers.forEach(({ k, v }) => { map[k] = v; });
        return map;
    }

    function base64(str) {
        try { return btoa(unescape(encodeURIComponent(str))); }
        catch (e) { return btoa(str); }
    }

    // --- Core generation functions ---
    function genPsInline(model) {
        const { method, url, qparams, headers, bodyMode, jsonText, rawText, useContentTypeJson, useConvertToJson, convertDepth, auth, opts } = model;
        const fullUrl = url + buildQueryString(qparams);

        const psParts = [
            'Invoke-RestMethod',
            `-Method ${method}`,
            `-Uri ${psq(fullUrl)}`
        ];

        // Headers
        const hdrMap = buildHeaders(headers);
        // Auth headers
        if (auth.type === 'bearer' && auth.token) {
            hdrMap['Authorization'] = `Bearer ${auth.token}`;
        } else if (auth.type === 'basic' && (auth.user || auth.pass)) {
            const token = base64(`${auth.user}:${auth.pass}`);
            hdrMap['Authorization'] = `Basic ${token}`;
        }
        // Content-Type for JSON body if desired
        const usingJsonBody = bodyMode === 'json' && isValidJson(jsonText);
        if (usingJsonBody && useContentTypeJson) {
            if (!hdrMap['Content-Type']) hdrMap['Content-Type'] = 'application/json';
        }

        if (Object.keys(hdrMap).length) {
            const hdrPairs = Object.entries(hdrMap).map(([k, v]) => `${psq(k)}=${psq(v)}`);
            psParts.push(`-Headers @{ ${hdrPairs.join('; ')} }`);
        }

        // Body
        if (method !== 'GET' && method !== 'HEAD' && (usingJsonBody || rawText.trim())) {
            if (usingJsonBody) {
                if (useConvertToJson) {
                    psParts.push(`-Body (${psq(getMinifiedJson(jsonText))} | ConvertFrom-Json | ConvertTo-Json -Depth ${convertDepth})`);
                } else {
                    // Send raw JSON string
                    psParts.push(`-Body ${psq(getMinifiedJson(jsonText))}`);
                }
            } else {
                // Raw
                psParts.push(`-Body ${psq(rawText)}`);
            }
        }

        // Options
        if (opts.timeout) psParts.push(`-TimeoutSec ${Number(opts.timeout)}`);
        if (opts.proxy) psParts.push(`-Proxy ${psq(opts.proxy)}`);
        if (opts.follow && opts.maxRedir) psParts.push(`-MaximumRedirection ${Number(opts.maxRedir)}`);
        if (opts.skipCert) psParts.push(`-SkipCertificateCheck`);

        // Heuristic: try to keep to a one-liner; otherwise suggest splat
        const cmd = psParts.join(' ');
        return cmd;
    }

    function genPsSplat(model) {
        const { method, url, qparams, headers, bodyMode, jsonText, rawText, useContentTypeJson, useConvertToJson, convertDepth, auth, opts } = model;
        const fullUrl = url + buildQueryString(qparams);

        // Headers
        const hdrMap = buildHeaders(headers);
        if (auth.type === 'bearer' && auth.token) {
            hdrMap['Authorization'] = `Bearer ${auth.token}`;
        } else if (auth.type === 'basic' && (auth.user || auth.pass)) {
            const token = base64(`${auth.user}:${auth.pass}`);
            hdrMap['Authorization'] = `Basic ${token}`;
        }
        const usingJsonBody = bodyMode === 'json' && isValidJson(jsonText);
        if (usingJsonBody && useContentTypeJson) {
            if (!hdrMap['Content-Type']) hdrMap['Content-Type'] = 'application/json';
        }

        const lines = [];
        lines.push('$Params = @{');
        lines.push(`  Method = ${psq(method)}`);
        lines.push(`  Uri    = ${psq(fullUrl)}`);

        // Headers hashtable
        if (Object.keys(hdrMap).length) {
            lines.push('  Headers = @{');
            for (const [k, v] of Object.entries(hdrMap)) {
                const key = needsPsKeyQuotes(k) ? psq(k) : k;
                lines.push(`    ${key} = ${psq(v)}`);
            }
            lines.push('  }');
        }

        // Body
        if (method !== 'GET' && method !== 'HEAD' && (usingJsonBody || rawText.trim())) {
            if (usingJsonBody) {
                if (useConvertToJson) {
                    lines.push(`  Body = (${psq(getMinifiedJson(jsonText))} | ConvertFrom-Json | ConvertTo-Json -Depth ${convertDepth})`);
                } else {
                    lines.push(`  Body = ${psq(getMinifiedJson(jsonText))}`);
                }
            } else {
                lines.push(`  Body = ${psq(rawText)}`);
            }
        }

        if (opts.timeout) lines.push(`  TimeoutSec = ${Number(opts.timeout)}`);
        if (opts.proxy) lines.push(`  Proxy = ${psq(opts.proxy)}`);
        if (opts.follow && opts.maxRedir) lines.push(`  MaximumRedirection = ${Number(opts.maxRedir)}`);
        if (opts.skipCert) lines.push(`  SkipCertificateCheck = $true`);

        lines.push('}');
        lines.push('');
        lines.push('Invoke-RestMethod @Params');
        lines.push('');
        // Post-processing scaffolds (commented)
        lines.push('# Examples: post-process the result');
        lines.push(`# | ConvertTo-Json -Depth ${state.convertDepth}`);
        lines.push('# | ConvertTo-Csv -NoTypeInformation');
        lines.push('# | Out-File -FilePath ./result.json');
        lines.push('# Send via email (placeholder):');
        lines.push('# $body = Invoke-RestMethod @Params | ConvertTo-Json -Depth 4');
        lines.push('# Send-MyMail -To "ops@example.com" -Subject "API Result" -Body $body');

        return lines.join('\n');
    }

    function genCurl(model) {
        const { method, url, qparams, headers, bodyMode, jsonText, rawText, auth, useContentTypeJson } = model;
        const fullUrl = url + buildQueryString(qparams);
        const parts = ['curl'];

        const methodNeedsX = method !== 'GET' || (method === 'GET' && (bodyMode === 'json' ? isValidJson(jsonText) : !!rawText.trim()));
        if (methodNeedsX) parts.push('-X', sh(method));

        // Headers
        const hdrMap = buildHeaders(headers);
        if (auth.type === 'bearer' && auth.token) {
            hdrMap['Authorization'] = `Bearer ${auth.token}`;
        } else if (auth.type === 'basic' && (auth.user || auth.pass)) {
            const token = base64(`${auth.user}:${auth.pass}`);
            hdrMap['Authorization'] = `Basic ${token}`;
        }
        const usingJsonBody = bodyMode === 'json' && isValidJson(jsonText);
        if (usingJsonBody && useContentTypeJson) {
            if (!hdrMap['Content-Type']) hdrMap['Content-Type'] = 'application/json';
        }

        for (const [k, v] of Object.entries(hdrMap)) {
            parts.push('-H', sh(`${k}: ${v}`));
        }

        if (method !== 'GET' && method !== 'HEAD') {
            if (usingJsonBody) {
                parts.push('--data', sh(getMinifiedJson(jsonText)));
            } else if (rawText.trim()) {
                parts.push('--data-binary', sh(rawText));
            }
        }
        parts.push(sh(fullUrl));

        return parts.join(' ');
    }

    function sh(s) {
        // Safe shell quoting (single quotes); escape embedded single quotes for POSIX
        return `'${String(s).replace(/'/g, "'\\''")}'`;
    }

    function isValidJson(txt) { try { JSON.parse(txt); return true; } catch { return false; } }
    function getMinifiedJson(txt) { try { return JSON.stringify(JSON.parse(txt)); } catch { return txt; } }

    // --- Render outputs ---
    function renderAll() {
        const model = readModel();
        $('#ps-inline-code').textContent = genPsInline(model);
        $('#ps-splat-code').textContent = genPsSplat(model);
        $('#curl-code').textContent = genCurl(model);
        renderHints(model);
    }

    function renderHints(model) {
        const hints = [];
        if (model.bodyMode === 'json' && !isValidJson(model.jsonText)) {
            hints.push('Body is set to JSON but the JSON is invalid. Fix JSON or switch to Raw.');
        }
        if (model.useConvertToJson) {
            hints.push('ConvertTo-Json can truncate deep objects. Increase Depth if properties are missing.');
        }
        if (model.auth.type === 'basic') {
            hints.push('Basic Auth encodes username:password in Base64; prefer HTTPS and rotate credentials.');
        }
        if (model.auth.type === 'bearer') {
            hints.push('Bearer tokens are sensitive; avoid committing them to scripts.');
        }
        $('#hints').innerHTML = hints.map(h => `<div class="hint">• ${h}</div>`).join('');
    }

    // --- Read model from DOM ---
    function readModel() {
        state.method = $('#method').value;
        state.url = $('#url').value.trim();
        state.qparams = readKvRows('qp-rows');
        state.headers = readKvRows('hdr-rows');
        state.bodyMode = $('.tab.active').dataset.tab === 'json' ? 'json' : 'raw';
        state.jsonText = getJsonText();
        state.rawText = $('#raw-body').value;
        state.useContentTypeJson = $('#use-ct-json').checked;
        state.useConvertToJson = $('#use-converttojson').checked;
        state.convertDepth = Math.max(1, Number($('#ctj-depth').value) || 4);
        const authType = $('#auth').value;
        state.auth.type = authType;
        state.auth.user = $('#basic-user').value;
        state.auth.pass = $('#basic-pass').value;
        state.auth.token = $('#bearer-token').value;
        state.opts.timeout = $('#timeout').value ? Number($('#timeout').value) : null;
        state.opts.proxy = $('#proxy').value.trim();
        state.opts.follow = $('#follow-redirects').checked;
        state.opts.maxRedir = $('#max-redir').value ? Number($('#max-redir').value) : null;
        state.opts.skipCert = $('#skip-cert').checked;
        return JSON.parse(JSON.stringify(state));
    }

    function onInputsChanged() {
        if ($('#json-fallback') && !$('#json-fallback').classList.contains('hidden')) {
            state.jsonText = $('#json-fallback').value;
            validateJson();
        }
        renderAll();
    }

    // --- Copy helpers ---
    async function copySelector(sel) {
        const el = $(sel);
        const text = el.textContent;
        try {
            await navigator.clipboard.writeText(text);
            toast('Copied!');
        } catch (e) {
            // Fallback
            const ta = document.createElement('textarea');
            ta.value = text; document.body.appendChild(ta); ta.select();
            try { document.execCommand('copy'); toast('Copied.'); } finally { ta.remove(); }
        }
    }
    function toast(msg) {
        const t = document.createElement('div');
        t.className = 'toast'; t.textContent = msg;
        Object.assign(t.style, { position: 'fixed', bottom: '16px', right: '16px', background: '#132133', border: '1px solid #29415c', padding: '8px 10px', borderRadius: '10px', zIndex: 10 });
        document.body.appendChild(t);
        setTimeout(() => t.remove(), 1400);
    }

    // --- Export preset ---
    function savePreset() {
        const model = readModel();
        const blob = new Blob([JSON.stringify(model, null, 2)], { type: 'application/json' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'snippet-preset.json';
        a.click();
    }

    function loadPreset(file) {
        const r = new FileReader();
        r.onload = () => {
            try {
                const obj = JSON.parse(String(r.result));
                applyPreset(obj);
            } catch (e) { alert('Invalid preset JSON: ' + e.message); }
        };
        r.readAsText(file);
    }

    function applyPreset(p) {
        // Minimal defensive application
        if (p.method) $('#method').value = p.method;
        if (p.url) $('#url').value = p.url;

        // wipe rows
        $('#qp-rows').innerHTML = '';
        (p.qparams || []).forEach(({ k, v }) => addKvRow('qp-rows', k, v));
        $('#hdr-rows').innerHTML = '';
        (p.headers || []).forEach(({ k, v }) => addKvRow('hdr-rows', k, v));

        if (p.bodyMode === 'raw') selectBodyTab('raw'); else selectBodyTab('json');
        if (p.jsonText) { if (monacoEditor) monacoEditor.setValue(p.jsonText); else { $('#json-fallback').value = p.jsonText; } }
        if (p.rawText) $('#raw-body').value = p.rawText;

        $('#use-ct-json').checked = !!p.useContentTypeJson;
        $('#use-converttojson').checked = !!p.useConvertToJson;
        $('#ctj-depth').value = p.convertDepth || 4;

        if (p.auth) {
            $('#auth').value = p.auth.type || 'none';
            $('#basic-user').value = p.auth.user || '';
            $('#basic-pass').value = p.auth.pass || '';
            $('#bearer-token').value = p.auth.token || '';
            onAuthTypeChange();
        }

        if (p.opts) {
            $('#timeout').value = p.opts.timeout || '';
            $('#proxy').value = p.opts.proxy || '';
            $('#follow-redirects').checked = !!p.opts.follow;
            $('#max-redir').value = p.opts.maxRedir || '';
            $('#skip-cert').checked = !!p.opts.skipCert;
        }

        onInputsChanged();
    }

    // --- Export .ps1 ---
    function exportPs1() {
        const splat = $('#ps-splat-code').textContent || genPsSplat(readModel());
        const header = `# Generated with API → PowerShell Snippet Builder\n# Date: ${new Date().toISOString()}\n# Usage: Fill in any TODOs and run in PowerShell 7+\n\n`;
        const content = header + splat + '\n';
        const blob = new Blob([content], { type: 'text/plain' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'request.ps1';
        a.click();
    }

    // --- Tabs wiring ---
    function selectBodyTab(which) {
        $$('.tab[data-tab]').forEach(b => b.classList.toggle('active', b.dataset.tab === which));
        $$('.tabpanel').forEach(p => p.classList.remove('active'));
        $('#body-' + which).classList.add('active');
    }

    function selectOutTab(which) {
        $$('.tab[data-out]').forEach(b => b.classList.toggle('active', b.dataset.out === which));
        $$('.outpanel').forEach(p => p.classList.remove('active'));
        $('#' + which).classList.add('active');
    }

    function onAuthTypeChange() {
        const t = $('#auth').value;
        $$('.auth').forEach(e => e.classList.add('hidden'));
        if (t === 'basic') $$('.auth-basic').forEach(e => e.classList.remove('hidden'));
        if (t === 'bearer') $$('.auth-bearer').forEach(e => e.classList.remove('hidden'));
    }

    // --- Init ---
    function init() {
        // Seed minimal rows
        addKvRow('qp-rows');
        addKvRow('hdr-rows');

        // Wire inputs
        ['method', 'url', 'use-ct-json', 'use-converttojson', 'ctj-depth', 'timeout', 'proxy', 'follow-redirects', 'max-redir', 'skip-cert', 'basic-user', 'basic-pass', 'bearer-token']
            .forEach(id => $('#' + id).addEventListener('input', onInputsChanged));

        $('#raw-body').addEventListener('input', onInputsChanged);
        if ($('#json-fallback')) $('#json-fallback').addEventListener('input', () => { validateJson(); onInputsChanged(); });

        $('#add-qparam').addEventListener('click', () => addKvRow('qp-rows'));
        $('#add-header').addEventListener('click', () => addKvRow('hdr-rows'));

        $$('.tabs .tab').forEach(btn => {
            if (btn.dataset.tab) {
                btn.addEventListener('click', () => { selectBodyTab(btn.dataset.tab); onInputsChanged(); });
            }
            if (btn.dataset.out) {
                btn.addEventListener('click', () => selectOutTab(btn.dataset.out));
            }
        });

        $('#auth').addEventListener('change', () => { onAuthTypeChange(); onInputsChanged(); });

        // Copy buttons
        $$('.out-toolbar [data-copy]').forEach(btn => btn.addEventListener('click', () => copySelector(btn.getAttribute('data-copy'))));

        // Presets
        $('#save-preset').addEventListener('click', savePreset);
        $('#load-preset').addEventListener('change', e => { const f = e.target.files[0]; if (f) loadPreset(f); e.target.value = ''; });

        // Export
        $('#export-ps1').addEventListener('click', exportPs1);

        // Monaco (optional)
        initMonacoIfPossible();

        // First render
        renderAll();
    }

    document.addEventListener('DOMContentLoaded', init);
})();
