// Reference from f581ca7, before the shared frame-entry refactor.
function legacyRenderFrontendFramePlaceholder(source, context, options) {
    var sourceHash = hashFrontendText(source);
    var token = createFrontendFrameToken();
    var character = context && context.character;
    var pinnedCardScripts = [], skippedPinnedScripts = [], pinnedScriptError = '';
    try {
        if (typeof selectFrontendPinnedCardScripts === 'function') {
            var pinSelection = selectFrontendPinnedCardScripts(character);
            pinnedCardScripts = pinSelection.selected || [];
            skippedPinnedScripts = pinSelection.skipped || [];
        } else {
            pinnedCardScripts = getFrontendPinnedCardScripts(character);
        }
    }
    catch (error) { pinnedScriptError = error && error.message || String(error); }
    var regexRemoteHtmlUrls = typeof collectCharacterRegexRemoteHtmlUrls === 'function'
        ? collectCharacterRegexRemoteHtmlUrls(character)
        : [];
    collectRegexRemoteHtmlUrlsFromText(source).forEach(function(url) {
        if (regexRemoteHtmlUrls.indexOf(url) < 0) regexRemoteHtmlUrls.push(url);
    });
    var pinnedCardScriptsCanonical = JSON.stringify(pinnedCardScripts.map(function(script) {
        return { id: script.id, name: script.name, source: script.source };
    }));
    var autorun = !!(options && options.autorun);
    var resolvedSource = typeof rewriteRegexRemoteHtmlReplacement === 'function'
        ? rewriteRegexRemoteHtmlReplacement(source)
        : source;
    var entry = {
        token: token,
        source: resolvedSource,
        sourceHash: sourceHash,
        abiVersion: FRONTEND_L2_ABI_VERSION,
        autorun: autorun,
        characterName: character && character.name ? String(character.name) : 'unknown',
        convId: context && context.conv && context.conv.id ? context.conv.id : '',
        messageId: getMessageDomId(context && context.msg, context && context.actualIdx),
        domains: extractFrontendNetworkDomains(resolvedSource),
        pinnedCardScripts: pinnedCardScripts,
        pinnedCardScriptsCanonical: pinnedCardScriptsCanonical,
        skippedPinnedScripts: skippedPinnedScripts,
        pinnedScriptError: pinnedScriptError,
        regexRemoteHtmlUrls: regexRemoteHtmlUrls,
        hasPinnedCandidates: pinnedCardScripts.length > 0 || regexRemoteHtmlUrls.length > 0 || /<script\b[^>]*\bsrc\s*=\s*["'][^"']+["']/i.test(resolvedSource),
        capabilities: Object.create(null),
        eventSubscriptions: Object.create(null),
        eventOnce: Object.create(null)
    };
    entry.networkOrigins = collectFrontendL3TargetOrigins(entry);
    try { entry.l3RuntimeUrl = getConfiguredFrontendL3RuntimeUrl(); }
    catch (error) { entry.l3RuntimeError = error && error.message || String(error); entry.l3RuntimeUrl = null; }
    entry.trustKey = frontendTrustKey(entry);
    frontendFrameSources[token] = entry;
    if (autorun) {
        return '<div class="ot-frontend-frame ot-frontend-frame-autorun ot-frontend-frame-placeholder" data-ot-frontend-token="' + escapeHtml(token) + '" data-ot-frontend-autorun="1"></div>';
    }
    var domains = entry.domains.length ? entry.domains.join(', ') : '无（网络请求默认阻止）';
    return '<div class="ot-frontend-frame ot-frontend-frame-placeholder" data-ot-frontend-token="' + escapeHtml(token) + '">' +
        '<div class="ot-frontend-meta">' +
            '<div class="ot-frontend-meta-title">此消息包含卡片前端</div>' +
            '<div class="ot-frontend-meta-sub">默认已阻止。点下面按钮后才会在消息 iframe overlay 中显示状态栏和选项（不是 SillyTavern 主页面）。</div>' +
            '<div class="ot-frontend-meta-details">卡片：<code>' + escapeHtml(entry.characterName) + '</code> · 内容哈希：<code>' + sourceHash + '</code><br>引用域名：' + escapeHtml(domains) + '</div>' +
        '</div>' +
        '<button type="button" class="ot-frontend-trust-btn" data-action="frontend-trust" data-frontend-token="' + escapeHtml(token) + '">允许此卡片运行</button>' +
        '</div>';
}

