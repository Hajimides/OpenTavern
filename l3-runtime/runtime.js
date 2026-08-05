(function () {
    'use strict';

    var config = window.OpenTavernL3RuntimeConfig || {};
    var allowedParents = new Set(Array.isArray(config.allowedParentOrigins) ? config.allowedParentOrigins : []);
    var statusNode = document.getElementById('runtimeStatus');
    var parentWindow = window.parent;
    var session = null;
    var childFrame = null;
    var requestCount = 0;
    var responseBytesTotal = 0;
    var activeRequests = new Map();
    var utf8 = new TextEncoder();

    function clamp(value, fallback, maximum) {
        value = Number(value);
        if (!Number.isFinite(value) || value <= 0) value = fallback;
        return Math.min(Math.floor(value), maximum);
    }

    function isLoopbackHost(hostname) {
        return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1';
    }

    function normalizePublicHttpsOrigin(value) {
        var url = new URL(String(value || ''));
        var localDevelopment = url.protocol === 'http:' && isLoopbackHost(location.hostname) && isLoopbackHost(url.hostname);
        if ((!localDevelopment && url.protocol !== 'https:') || url.username || url.password || (url.port && url.port !== '443' && !localDevelopment)) {
            throw new Error('Only public HTTPS origins are allowed');
        }
        var host = url.hostname.toLowerCase();
        if (!localDevelopment && (!host || host.indexOf('.') < 0 || host === 'localhost' || /(?:^|\.)localhost$/.test(host) || /\.(?:local|internal)$/.test(host) || /^\d+(?:\.\d+){3}$/.test(host) || /[:\[\]]/.test(host))) {
            throw new Error('Local and private host forms are not allowed');
        }
        return url.origin;
    }

    function normalizeTargets(values) {
        var result = new Set();
        (Array.isArray(values) ? values : []).forEach(function (value) {
            result.add(normalizePublicHttpsOrigin(value));
        });
        if (!result.size || result.size > 16) throw new Error('One to sixteen outbound origins must be authorized');
        return result;
    }

    function requestBodyBytes(body) {
        if (body == null) return 0;
        if (typeof body === 'string') return utf8.encode(body).byteLength;
        if (body instanceof ArrayBuffer) return body.byteLength;
        if (ArrayBuffer.isView(body)) return body.byteLength;
        throw new Error('Unsupported request body');
    }

    function normalizeHeaders(rows) {
        var denied = /^(?:authorization|cookie|host|origin|referer|proxy-|sec-)/i;
        var headers = new Headers();
        (Array.isArray(rows) ? rows : []).forEach(function (row) {
            if (!Array.isArray(row) || row.length !== 2) return;
            var name = String(row[0] || '').trim();
            var value = String(row[1] || '');
            if (!name || denied.test(name) || value.length > 8192) return;
            headers.append(name, value);
        });
        return headers;
    }

    function postToChild(message, transfer) {
        if (!childFrame || !childFrame.contentWindow) return;
        childFrame.contentWindow.postMessage(message, '*', transfer || []);
    }

    function postAudit(row) {
        if (!session) return;
        parentWindow.postMessage({
            type: 'ot-l3-network-audit',
            token: session.token,
            audit: row
        }, session.parentOrigin);
    }

    function safeAuditPath(url) {
        return String(url.pathname || '/').slice(0, 240);
    }

    async function readLimitedResponseBody(response, maximumBytes) {
        if (!response.body || typeof response.body.getReader !== 'function') return new ArrayBuffer(0);
        var reader = response.body.getReader();
        var chunks = [], total = 0;
        try {
            while (true) {
                var row = await reader.read();
                if (row.done) break;
                total += row.value.byteLength;
                if (total > maximumBytes) {
                    await reader.cancel('Response body quota exceeded');
                    throw new Error('Response body quota exceeded');
                }
                chunks.push(row.value);
            }
        } finally {
            try { reader.releaseLock(); } catch (_) {}
        }
        var output = new Uint8Array(total), offset = 0;
        chunks.forEach(function (chunk) { output.set(chunk, offset); offset += chunk.byteLength; });
        return output.buffer;
    }

    async function handleNetworkRequest(data) {
        var id = String(data.id || '');
        var startedAt = Date.now();
        var url;
        var method = String(data.method || 'GET').toUpperCase();
        var requestBytes = 0;
        var audit = { id: id, startedAt: startedAt, method: method, outcome: 'denied' };
        try {
            if (!id || id.length > 160) throw new Error('Invalid request identifier');
            if (!/^(?:GET|POST|PUT|PATCH|DELETE|HEAD)$/.test(method)) throw new Error('HTTP method is not allowed');
            url = new URL(String(data.url || ''));
            var targetOrigin = normalizePublicHttpsOrigin(url.origin);
            audit.targetOrigin = targetOrigin;
            audit.path = safeAuditPath(url);
            if (!session.targets.has(targetOrigin)) throw new Error('Outbound origin was not authorized');
            if (++requestCount > session.quota.maxRequests) throw new Error('Session request quota exceeded');
            requestBytes = requestBodyBytes(data.body);
            audit.requestBytes = requestBytes;
            if (requestBytes > session.quota.maxRequestBytes) throw new Error('Request body quota exceeded');

            var controller = new AbortController();
            var timer = setTimeout(function () { controller.abort(); }, session.quota.requestTimeoutMs);
            activeRequests.set(id, controller);
            var response;
            try {
                response = await fetch(url.href, {
                    method: method,
                    headers: normalizeHeaders(data.headers),
                    body: method === 'GET' || method === 'HEAD' ? undefined : data.body,
                    cache: 'no-store',
                    credentials: 'omit',
                    redirect: 'error',
                    referrerPolicy: 'no-referrer',
                    signal: controller.signal
                });
            } finally {
                clearTimeout(timer);
                activeRequests.delete(id);
            }

            var declaredLength = Number(response.headers.get('content-length'));
            if (declaredLength > session.quota.maxResponseBytes) throw new Error('Response body quota exceeded');
            var body = method === 'HEAD' ? new ArrayBuffer(0) : await readLimitedResponseBody(response, session.quota.maxResponseBytes);
            if (body.byteLength > session.quota.maxResponseBytes) throw new Error('Response body quota exceeded');
            if (responseBytesTotal + body.byteLength > session.quota.maxTotalResponseBytes) throw new Error('Session response quota exceeded');
            responseBytesTotal += body.byteLength;
            audit.responseBytes = body.byteLength;
            audit.status = response.status;
            audit.outcome = 'completed';
            audit.finishedAt = Date.now();
            var responseHeaders = [];
            response.headers.forEach(function (value, name) {
                if (/^(?:content-type|content-language|cache-control|etag|last-modified)$/i.test(name)) responseHeaders.push([name, value]);
            });
            postToChild({
                type: 'ot-l3-network-result',
                token: session.token,
                id: id,
                ok: true,
                response: { status: response.status, statusText: response.statusText, headers: responseHeaders, body: body }
            }, [body]);
        } catch (error) {
            audit.finishedAt = Date.now();
            audit.error = String(error && error.message || error).slice(0, 240);
            postToChild({ type: 'ot-l3-network-result', token: session && session.token, id: id, ok: false, error: audit.error });
        } finally {
            postAudit(audit);
        }
    }

    function stopSession() {
        activeRequests.forEach(function (controller) { controller.abort(); });
        activeRequests.clear();
        if (childFrame) childFrame.remove();
        childFrame = null;
        session = null;
        requestCount = 0;
        responseBytesTotal = 0;
        if (statusNode) {
            statusNode.hidden = false;
            statusNode.textContent = 'OpenTavern L3 runtime is stopped.';
        }
    }

    function initialize(event, data) {
        if (session) throw new Error('Runtime session is already initialized');
        if (event.source !== parentWindow) throw new Error('Initialization source is not the parent frame');
        if (!allowedParents.has(event.origin)) throw new Error('Parent origin is not in the runtime allowlist');
        if (data.parentOrigin !== event.origin) throw new Error('Declared parent origin does not match the sender');
        if (data.runtimeAbiVersion !== 'opentavern-l3-networked@1') throw new Error('Runtime ABI mismatch');
        var token = String(data.token || '');
        var documentSource = String(data.document || '');
        if (!/^otf-[a-f0-9]{24,64}$/i.test(token)) throw new Error('Invalid session token');
        if (!event.ports || !event.ports[0]) throw new Error('Missing host message port');
        if (!documentSource || utf8.encode(documentSource).byteLength > Number(config.maxDocumentBytes || 7 * 1024 * 1024)) throw new Error('Card document exceeds runtime limit');
        var targets = normalizeTargets(data.targets);
        var requested = data.quota || {};
        var quota = {
            maxRequests: clamp(requested.maxRequests, 50, Number(config.maxRequests || 50)),
            maxRequestBytes: clamp(requested.maxRequestBytes, 256 * 1024, Number(config.maxRequestBytes || 256 * 1024)),
            maxResponseBytes: clamp(requested.maxResponseBytes, 1024 * 1024, Number(config.maxResponseBytes || 1024 * 1024)),
            maxTotalResponseBytes: clamp(requested.maxTotalResponseBytes, 8 * 1024 * 1024, Number(config.maxTotalResponseBytes || 8 * 1024 * 1024)),
            requestTimeoutMs: clamp(requested.requestTimeoutMs, 12000, Number(config.requestTimeoutMs || 12000))
        };
        session = { token: token, parentOrigin: event.origin, targets: targets, quota: quota };
        childFrame = document.createElement('iframe');
        childFrame.className = 'ot-l3-card-frame';
        childFrame.setAttribute('sandbox', 'allow-scripts');
        childFrame.setAttribute('referrerpolicy', 'no-referrer');
        childFrame.setAttribute('title', 'Networked card frontend');
        childFrame.addEventListener('load', function () {
            childFrame.contentWindow.postMessage({ type: 'ot-l3-card-port', token: token }, '*', [event.ports[0]]);
            parentWindow.postMessage({ type: 'ot-l3-card-loaded', token: token }, event.origin);
        }, { once: true });
        childFrame.srcdoc = documentSource;
        if (statusNode) statusNode.hidden = true;
        document.body.appendChild(childFrame);
        parentWindow.postMessage({ type: 'ot-l3-runtime-ready', token: token }, event.origin);
    }

    window.addEventListener('message', function (event) {
        var data = event.data || {};
        if (data.type === 'ot-l3-init') {
            try { initialize(event, data); }
            catch (error) {
                parentWindow.postMessage({ type: 'ot-l3-runtime-failure', token: String(data.token || ''), error: String(error && error.message || error) }, event.origin || '*');
            }
            return;
        }
        if (!session || String(data.token || '') !== session.token) return;
        if (event.source === parentWindow && event.origin === session.parentOrigin && data.type === 'ot-l3-shutdown') {
            stopSession();
            return;
        }
        if (!childFrame || event.source !== childFrame.contentWindow) return;
        if (data.type === 'ot-l3-card-bootstrap-loaded') {
            parentWindow.postMessage(data, session.parentOrigin);
            return;
        }
        if (data.type === 'ot-l3-network-request') handleNetworkRequest(data);
    });

    parentWindow.postMessage({ type: 'ot-l3-broker-loaded' }, '*');
})();
