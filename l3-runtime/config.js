(function () {
    'use strict';

    // Add self-hosted OpenTavern application origins before deploying this
    // directory. The broker rejects initialization from every other origin.
    window.OpenTavernL3RuntimeConfig = Object.freeze({
        allowedParentOrigins: Object.freeze([
            'https://opentavern.pages.dev',
            'https://hajimides.github.io',
            'https://www.opentavern.app',
            'https://opentavern.app',
            'http://127.0.0.1:8765',
            'http://localhost:8765'
        ]),
        maxDocumentBytes: 7 * 1024 * 1024,
        maxRequests: 50,
        maxRequestBytes: 256 * 1024,
        maxResponseBytes: 1024 * 1024,
        maxTotalResponseBytes: 8 * 1024 * 1024,
        requestTimeoutMs: 12000
    });
})();
