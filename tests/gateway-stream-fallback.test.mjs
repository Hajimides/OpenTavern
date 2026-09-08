import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(testDir, '..');
const source = fs.readFileSync(path.join(root, 'index.html'), 'utf8');

function extractRange(startMarker, endMarker) {
    const start = source.indexOf(startMarker);
    assert.notEqual(start, -1, 'Missing ' + startMarker);
    const end = source.indexOf(endMarker, start + startMarker.length);
    assert.notEqual(end, -1, 'Missing ' + endMarker);
    return source.slice(start, end);
}

const cloudflareHtml = '<!DOCTYPE html> <!--[if lt IE 7]> <html class="no-js ie6 oldie" lang="en-US"> <![endif]--> <!--[if IE 7]> <html class="no-js ie7 oldie" lang="en-US"> <![endif]--> <!--[if IE 8]> <html class="no-';

const context = {
    console,
    String,
    Number,
    Array,
    Object,
    JSON,
    RegExp,
    t: function(key) {
        if (key === 'api_error_gateway_html') {
            return 'The gateway returned an HTML error page (typical of Cloudflare / cloudflared).';
        }
        return key;
    }
};
vm.createContext(context);
vm.runInContext(extractRange(
    'function looksLikeHtmlErrorBody(',
    '\nfunction rememberBufferedStreamProgress('
), context);

assert.equal(context.looksLikeHtmlErrorBody(cloudflareHtml), true);
assert.equal(context.looksLikeHtmlErrorBody('{"error":{"message":"nope"}}'), false);
assert.equal(context.isGatewayApiStatus(502), true);
assert.equal(context.isGatewayApiStatus(524), true);
assert.equal(context.isGatewayApiStatus(400), false);

const formatted = context.formatApiHttpErrorMessage(502, cloudflareHtml);
assert.match(formatted, /^API Error 502:/);
assert.doesNotMatch(formatted, /<!DOCTYPE|ie6 oldie|<html/i);
assert.match(formatted, /Cloudflare|cloudflared/i);

const jsonErr = context.formatApiHttpErrorMessage(400, JSON.stringify({
    error: { message: 'model not found' }
}));
assert.equal(jsonErr, 'API Error 400: model not found');

assert.equal(context.shouldRetryStreamAsNonStream(400, 'streaming is not supported'), true);
assert.equal(context.shouldRetryStreamAsNonStream(502, cloudflareHtml), false);
assert.equal(context.shouldRetryStreamAsNonStream(200, ''), false);

const jsonBody = context.parseChatCompletionBody(JSON.stringify({
    choices: [{ message: { content: 'hello there' }, finish_reason: 'stop' }]
}));
assert.equal(jsonBody.content, 'hello there');
assert.equal(jsonBody.finishReason, 'stop');
assert.equal(jsonBody.html, false);

const sseBody = context.parseChatCompletionBody([
    'data: {"choices":[{"delta":{"content":"Hel"}}]}',
    'data: {"choices":[{"delta":{"content":"lo"},"finish_reason":"stop"}]}',
    'data: [DONE]'
].join('\n'));
assert.equal(sseBody.content, 'Hello');
assert.equal(sseBody.finishReason, 'stop');

const htmlBody = context.parseChatCompletionBody(cloudflareHtml);
assert.equal(htmlBody.html, true);
assert.equal(htmlBody.content, '');

const chatFn = extractRange(
    'function streamChatWithMessages(',
    '\nfunction streamChat('
);
assert.match(chatFn, /settings\.streamEnabled !== false/);
assert.match(chatFn, /stream: useStream/);
assert.match(chatFn, /startNonStreamRequest/);
assert.match(chatFn, /formatApiHttpErrorMessage/);
assert.match(chatFn, /applyReasoningEffortToPayload\(payload, settings, requestOptions\)/);
assert.doesNotMatch(chatFn, /explicitStream === false \? false : true/);
assert.match(source, /api_error_gateway_html/);

console.log('gateway-stream-fallback.test.mjs: ok');
