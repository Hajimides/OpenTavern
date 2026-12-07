/** @typedef {{role: string, content: string | Array<unknown>, _otSource?: string}} PromptMessage */
/** @typedef {{id: string, messages: Array<PromptMessage>, summaries?: Array<unknown>, stLocalVars?: Record<string, unknown>, _wiTimedEffects?: Record<string, unknown>}} PromptConversation */
/** @typedef {{id: string, text: string, status: string, sourceMessages?: Array<{id: string, revision: string}>}} PromptSummary */
/** @typedef {{name: string, description?: string, personality?: string, scenario?: string}} CharacterCard */
/** @typedef {{uid: string | number, content: string, key?: Array<string>}} WorldInfoEntry */
/** @typedef {{model: string, messages: Array<PromptMessage>, max_tokens?: number, stream?: boolean}} ChatCompletionPayload */

export function clonePromptValue(value) {
    return value == null ? value : JSON.parse(JSON.stringify(value));
}

export function promptFingerprint(value) {
    const text = JSON.stringify(value);
    let hash = 2166136261;
    for (let i = 0; i < text.length; i++) {
        hash ^= text.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(16);
}

export function worldInfoIdentity(namespace, uid) {
    return JSON.stringify([String(namespace), String(uid)]);
}

export function normalizeContextLength(value, fallback = 20) {
    const parsed = Number(value);
    if (Number.isFinite(parsed) && parsed >= 1) return Math.floor(parsed);
    const fb = Number(fallback);
    return Number.isFinite(fb) && fb >= 1 ? Math.floor(fb) : 20;
}

export function resolveContextLengthLimit(settings) {
    if (!settings || settings.contextLengthLimitEnabled !== true) return null;
    return normalizeContextLength(settings.contextLength, 20);
}

export function selectHistoryWindow(messages, limit) {
    const list = Array.isArray(messages) ? messages : [];
    if (limit === null || limit === Infinity) return list.slice();
    const max = normalizeContextLength(limit, 20);
    return list.length > max ? list.slice(list.length - max) : list.slice();
}

export function selectSummarizedHistoryWindow(messages, limit) {
    const list = Array.isArray(messages) ? messages : [];
    if (limit === null || limit === Infinity) return list.slice();
    const max = normalizeContextLength(limit, 20);
    let remaining = max;
    const selected = [];
    for (let i = list.length - 1; i >= 0; i--) {
        const message = list[i];
        if (message && message._otSource === 'summary') selected.push(message);
        else if (remaining > 0) {
            selected.push(message);
            remaining--;
        }
    }
    return selected.reverse();
}

function plainMessageText(content) {
    if (content == null) return '';
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) return content.map(part => {
        if (part == null) return '';
        if (typeof part === 'string') return part;
        return typeof part.text === 'string' ? part.text : '';
    }).join('');
    return String(content);
}

export function summaryMessageImages(message) {
    if (!message) return [];
    const images = Array.isArray(message.attachments) ? message.attachments.filter(att =>
        att && att.type === 'image' && (att.dataUrl || att.url)) : [];
    if (Array.isArray(message.content)) message.content.forEach(part => {
        const image = part && part.type === 'image_url' && part.image_url;
        const url = typeof image === 'string' ? image : image && image.url;
        if (url) images.push({ type: 'image', source: 'user', url });
    });
    return images;
}

export function summaryCandidateMessages(conv) {
    if (!conv || !Array.isArray(conv.messages)) return [];
    return conv.messages.filter(message => {
        if (!message || (message.role !== 'user' && message.role !== 'assistant') || message.stage === 'second') return false;
        if (summaryMessageImages(message).length) return false;
        return !!String(plainMessageText(message.content) || '').trim();
    });
}

export function summaryMessageRevision(message) {
    const value = JSON.stringify([
        message.role, message.stage || '', plainMessageText(message.content),
        message.speaker || '', message.activeUserVersion, message.activeResponseVersion,
        message.swipe_id, message.editedAt || 0, message.summaryRevision || 0,
        message.attachments || []
    ]);
    let hashA = 2166136261;
    let hashB = 5381;
    for (let i = 0; i < value.length; i++) {
        hashA = Math.imul(hashA ^ value.charCodeAt(i), 16777619);
        hashB = Math.imul(hashB, 33) ^ value.charCodeAt(i);
    }
    return value.length + ':' + (hashA >>> 0).toString(16) + ':' + (hashB >>> 0).toString(16);
}

export function validSummaryCoverage(conv) {
    const candidates = summaryCandidateMessages(conv);
    const byId = new Map();
    const positions = new Map();
    candidates.forEach(message => byId.set(message.id, message));
    (conv.messages || []).forEach((message, index) => { if (message && message.id) positions.set(message.id, index); });
    const valid = [];
    (conv.summaries || []).forEach(summary => {
        if (!summary || summary.status !== 'valid' || summary.summaryVersion !== 2 ||
            !Array.isArray(summary.sourceMessages) || !summary.sourceMessages.length ||
            !String(summary.text || '').trim()) return;
        const ids = new Set();
        const ordered = [];
        for (const source of summary.sourceMessages) {
            const message = source && byId.get(source.id);
            if (!message || ids.has(source.id) || summaryMessageRevision(message) !== source.revision) return;
            ids.add(source.id);
            ordered.push(positions.get(source.id));
        }
        for (let i = 1; i < ordered.length; i++) if (ordered[i] <= ordered[i - 1]) return;
        if (candidates.some(message => {
            const position = positions.get(message.id);
            return position > ordered[0] && position < ordered[ordered.length - 1] && !ids.has(message.id);
        })) return;
        if ((conv.messages || []).slice(ordered[0], ordered[ordered.length - 1] + 1).some(message =>
            summaryMessageImages(message).length > 0)) return;
        valid.push({ summary, ids, first: ordered[0], last: ordered[ordered.length - 1] });
    });
    valid.sort((a, b) => a.first - b.first);
    const coveredIds = new Set();
    const selected = [];
    valid.forEach(item => {
        if (Array.from(item.ids).some(id => coveredIds.has(id))) return;
        item.ids.forEach(id => coveredIds.add(id));
        selected.push(item);
    });
    return { summaries: selected, coveredIds };
}

export function recoverSummaryCoverage(conv) {
    if (!conv || !Array.isArray(conv.messages) || !Array.isArray(conv.summaries)) return false;
    const legacyMessages = conv.messages.filter(message => message && message.role !== 'system');
    const eligibleIds = new Set(summaryCandidateMessages(conv).map(message => message.id));
    const candidates = [];
    conv.summaries.forEach((summary, index) => {
        if (!summary || !String(summary.text || '').trim()) return;
        if (summary.summaryVersion === 2) {
            if (summary.status !== 'valid' && summary.status !== 'unverified') return;
            const candidate = { ...summary, status: 'valid' };
            if (!validSummaryCoverage({ messages: conv.messages, summaries: [candidate] }).summaries.length) return;
            candidates.push({ summary, index, ids: candidate.sourceMessages.map(source => source.id) });
            return;
        }
        if (summary.status && summary.status !== 'unverified' && summary.status !== 'valid') return;
        const start = summary.coveredStart;
        const end = summary.coveredEnd;
        if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start || end >= legacyMessages.length) return;
        const covered = legacyMessages.slice(start, end + 1);
        if (!covered.length || covered.some(message => !message.id || !eligibleIds.has(message.id)) ||
            new Set(covered.map(message => message.id)).size !== covered.length) return;
        candidates.push({ summary, index, ids: covered.map(message => message.id), legacy: covered });
    });
    candidates.sort((a, b) => (Number(b.summary.created) || 0) - (Number(a.summary.created) || 0) || b.index - a.index);
    const claimed = new Set();
    let changed = false;
    candidates.forEach(item => {
        const summary = item.summary;
        if (item.ids.some(id => claimed.has(id))) {
            if (summary.status !== 'superseded') { summary.status = 'superseded'; changed = true; }
            return;
        }
        item.ids.forEach(id => claimed.add(id));
        if (item.legacy) {
            summary.summaryVersion = 2;
            summary.sourceMessages = item.legacy.map(message => ({ id: message.id, revision: summaryMessageRevision(message) }));
            summary.legacyRecovered = true;
            changed = true;
        }
        if (summary.status !== 'valid') { summary.status = 'valid'; changed = true; }
    });
    return changed;
}

function estimateTextTokens(value) {
    const text = String(value == null ? '' : value);
    if (!text) return 0;
    // A deliberately conservative diagnostic estimate, never a tokenizer result.
    const bytes = new TextEncoder().encode(text).length;
    return Math.ceil(bytes / 2);
}

export function estimatePromptMessage(message) {
    let textTokens = 0;
    let imageCount = 0;
    const content = message && message.content;
    if (Array.isArray(content)) {
        for (const part of content) {
            if (typeof part === 'string') textTokens += estimateTextTokens(part);
            else if (part && typeof part.text === 'string') textTokens += estimateTextTokens(part.text);
            else if (part && (part.type === 'image_url' || part.image_url)) imageCount++;
        }
    } else {
        textTokens = estimateTextTokens(content);
    }
    if (Array.isArray(message && message._userImages)) imageCount += message._userImages.length;
    return {
        estimatedTokens: textTokens + 8 + imageCount * 1024,
        imageCount,
        // Image cost depends on the provider and image processing mode.
        uncertainImageCost: imageCount > 0
    };
}

export function classifyPromptSource(value) {
    const source = String(value || 'other');
    if (source === 'character/worldInfo') return source;
    if (/^worldInfo/i.test(source)) return 'worldInfo';
    if (/^(char|persona|scenario)/i.test(source)) return 'character';
    if (/^(history|secondStageHistory|firstStageOutput)$/.test(source)) return 'history';
    if (source === 'summary') return source;
    if (/^(depthInjection|characterDepth)$/.test(source)) return 'depthInjection';
    if (/^(preset|main|jailbreak|nsfw|auxiliaryprompt|dialogueExamples)$/i.test(source)) return 'preset';
    return source;
}

export function analyzePromptMessages(messages, options = {}) {
    const list = Array.isArray(messages) ? messages : [];
    const sources = {};
    const fragments = [];
    let estimatedTokens = 0;
    let imageCount = 0;
    list.forEach((message, index) => {
        const sourceDetail = String(message && message._otSource || 'other');
        const source = classifyPromptSource(sourceDetail);
        const cost = estimatePromptMessage(message);
        estimatedTokens += cost.estimatedTokens;
        imageCount += cost.imageCount;
        if (!sources[source]) sources[source] = { messages: 0, estimatedTokens: 0 };
        sources[source].messages++;
        sources[source].estimatedTokens += cost.estimatedTokens;
        fragments.push({
            index, source, sourceDetail, role: String(message && message.role || ''),
            estimatedTokens: cost.estimatedTokens, imageCount: cost.imageCount
        });
    });
    const contextLength = Number(options.contextLength) || 0;
    const historyAvailable = Number(options.historyAvailable) || 0;
    const historyIncluded = Number(options.historyIncluded) || 0;
    return {
        fragments, sources, estimatedTokens, imageCount,
        messageCount: list.length,
        historyWindow: {
            limit: contextLength,
            available: historyAvailable,
            included: historyIncluded,
            omitted: Math.max(0, historyAvailable - historyIncluded)
        },
        warnings: imageCount ? ['图片成本依供应商而异；显示值仅供估算。'] : []
    };
}

export function checkPromptCapacity(estimatedTokens, capacity, outputReserve) {
    const limit = Number(capacity);
    if (!Number.isInteger(limit) || limit <= 0) return null;
    const reserve = Math.max(0, Number(outputReserve) || 0);
    const margin = Math.max(256, Math.ceil(limit * 0.05));
    const expected = Math.ceil(Number(estimatedTokens) || 0) + reserve + margin;
    return {
        limit, outputReserve: reserve, safetyMargin: margin, expected,
        possibleOverflow: expected > limit,
        estimated: true
    };
}

export function createChatCompletionPayload(config) {
    const payload = {
        messages: config.messages,
        max_tokens: config.maxTokens,
        temperature: config.temperature,
        stream: !!config.stream
    };
    if (config.model !== undefined) payload.model = config.model;
    // Omit disabled penalties: some compatible endpoints reject even zero-valued fields.
    if (config.frequencyPenalty !== undefined && config.frequencyPenalty !== 0) payload.frequency_penalty = config.frequencyPenalty;
    if (config.presencePenalty !== undefined && config.presencePenalty !== 0) payload.presence_penalty = config.presencePenalty;
    if (config.topP !== undefined) payload.top_p = config.topP;
    if (payload.stream && config.includeUsage) payload.stream_options = { include_usage: true };
    return payload;
}

export function setChatPayloadStreamMode(payload, stream, includeUsage) {
    payload.stream = !!stream;
    if (payload.stream && includeUsage) payload.stream_options = { include_usage: true };
    else delete payload.stream_options;
    return payload;
}

export function redactRequestEndpoint(endpoint) {
    try {
        const url = new URL(String(endpoint || ''));
        url.username = '';
        url.password = '';
        url.search = '';
        url.hash = '';
        return url.toString();
    } catch (_) {
        return '[invalid endpoint]';
    }
}

export function comparePromptMessages(previous, next) {
    const left = Array.isArray(previous) ? previous : [];
    const right = Array.isArray(next) ? next : [];
    const changed = [];
    for (let i = 0; i < Math.max(left.length, right.length); i++) {
        if (JSON.stringify(left[i] || null) !== JSON.stringify(right[i] || null)) changed.push(i + 1);
    }
    return { previousCount: left.length, nextCount: right.length, changedPositions: changed };
}

export function normalizePromptPostProcessingMode(value) {
    return ['merge', 'semi', 'semi_user'].includes(value) ? value : 'none';
}

function joinPromptContents(left, right) {
    if (!Array.isArray(left) && !Array.isArray(right)) return String(left ?? '') + '\n\n' + String(right ?? '');
    const parts = Array.isArray(left) ? left.slice() : [{ type: 'text', text: String(left ?? '') }];
    if (Array.isArray(right)) {
        if (parts.length && right.length) parts.push({ type: 'text', text: '\n\n' });
        return parts.concat(right);
    }
    parts.push({ type: 'text', text: '\n\n' + String(right ?? '') });
    return parts;
}

function mergeAdjacentPromptRoles(messages) {
    const merged = [];
    for (const message of messages) {
        if (!message) continue;
        const previous = merged[merged.length - 1];
        if (previous && previous.role === message.role) {
            previous.content = joinPromptContents(previous.content, message.content);
            if (!message._isDialogueExample) delete previous._isDialogueExample;
            if (previous._otSource && message._otSource && previous._otSource !== message._otSource) {
                previous._otSource = 'mixed';
            }
            continue;
        }
        merged.push(message);
    }
    return merged;
}

function finalUserCue(kind, lang) {
    if (lang === 'en') {
        if (kind === 'second') return 'Please produce the requested second-stage output from the context above.';
        if (kind === 'continue') return 'Please continue the last assistant reply without repeating it.';
        return 'Please respond to the conversation above.';
    }
    if (lang === 'zh-TW') {
        if (kind === 'second') return '請根據以上內容完成第二階段輸出。';
        if (kind === 'continue') return '請從上一則助手回覆的末尾繼續，不要重複。';
        return '請回應以上對話。';
    }
    if (kind === 'second') return '请根据以上内容完成第二阶段输出。';
    if (kind === 'continue') return '请从上一则助手回复的末尾继续，不要重复。';
    return '请回应以上对话。';
}

function prefillUserCue(content, lang) {
    const prefix = lang === 'en' ? 'Start your next response with the following text, then continue:\n'
        : lang === 'zh-TW' ? '請以下列文字開始下一則回覆，然後繼續：\n'
            : '请以下列文字开始下一则回复，然后继续：\n';
    return prefix + String(content ?? '');
}

/** Adapt only the outbound prompt copy; conversation history and preview state remain unchanged. */
export function postProcessPromptMessages(messages, mode, options = {}) {
    const selected = normalizePromptPostProcessingMode(mode);
    if (selected === 'none') return messages;
    let working = clonePromptValue(Array.isArray(messages) ? messages : []);
    let assistantPrefill = null;
    if (selected === 'semi_user' && working.length &&
        working[working.length - 1]?.role === 'assistant' &&
        working[working.length - 1]?._otSource === 'assistantPrefill') {
        assistantPrefill = working.pop().content;
    }
    working = mergeAdjacentPromptRoles(working);
    if (selected === 'semi' || selected === 'semi_user') {
        let seenConversationTurn = false;
        for (const message of working) {
            if (message.role === 'system' && seenConversationTurn) message.role = 'user';
            else if (message.role !== 'system') seenConversationTurn = true;
        }
        working = mergeAdjacentPromptRoles(working);
    }
    if (selected === 'semi_user') {
        const lang = options.lang || 'zh-CN';
        const cue = assistantPrefill != null
            ? prefillUserCue(assistantPrefill, lang)
            : (working.at(-1)?.role === 'user' ? '' : finalUserCue(options.kind, lang));
        if (cue) {
            working.push({ role: 'user', content: cue, _otSource: assistantPrefill != null ? 'assistantPrefillInstruction' : 'finalUserCue' });
            working = mergeAdjacentPromptRoles(working);
        }
    }
    return working;
}

// ==================== Anthropic Messages API ====================
// The app assembles OpenAI-shaped payloads; these helpers translate them at the request boundary.

function anthropicApiBase(raw) {
    let url = String(raw || '').trim().replace(/\/+$/, '');
    url = url.replace(/\/messages$/i, '').replace(/\/models$/i, '');
    return /\/v1$/i.test(url) ? url : url + '/v1';
}

export function normalizeAnthropicEndpoint(raw) {
    if (!raw) return raw;
    return anthropicApiBase(raw) + '/messages';
}

export function deriveAnthropicModelsEndpoint(raw) {
    return anthropicApiBase(raw) + '/models?limit=1000';
}

export function looksLikeAnthropicEndpoint(raw) {
    const url = String(raw || '').trim().toLowerCase().replace(/\/+$/, '');
    if (!url) return false;
    return /^https?:\/\/api\.anthropic\.com(\/|$)/.test(url) || /\/anthropic(\/v1)?(\/messages)?$/.test(url) ||
        /\/v1\/messages$/.test(url);
}

// Current Claude models reject temperature / top_p with a 400.
function anthropicModelRejectsSampling(model) {
    return /^claude-(opus-(4-[78]|5)|sonnet-5|haiku-5|fable|mythos)/i.test(String(model || ''));
}

function conversationStartCue(lang) {
    if (lang === 'en') return '[Start of conversation]';
    if (lang === 'zh-TW') return '（對話開始）';
    return '（对话开始）';
}

function anthropicImageBlock(part) {
    const image = part.image_url;
    const url = String(typeof image === 'string' ? image : image && image.url || '');
    const match = /^data:([^;,]+);base64,(.*)$/i.exec(url);
    if (match) return { type: 'image', source: { type: 'base64', media_type: match[1].toLowerCase(), data: match[2] } };
    if (/^https?:\/\//i.test(url)) return { type: 'image', source: { type: 'url', url } };
    return null;
}

function toAnthropicContent(content) {
    if (!Array.isArray(content)) return String(content ?? '');
    const blocks = [];
    for (const part of content) {
        if (part == null) continue;
        if (typeof part === 'string') {
            if (part) blocks.push({ type: 'text', text: part });
        } else if (part.type === 'image_url' || part.image_url) {
            const block = anthropicImageBlock(part);
            if (block) blocks.push(block);
        } else if (typeof part.text === 'string' && part.text) {
            blocks.push({ type: 'text', text: part.text });
        }
    }
    return blocks;
}

function anthropicContentIsEmpty(content) {
    if (Array.isArray(content)) return !content.some(block => block.type !== 'text' || block.text.trim());
    return !String(content).trim();
}

/** Convert an OpenAI chat payload (as built by createChatCompletionPayload) into a Messages API body. */
export function toAnthropicMessagesPayload(payload, options = {}) {
    const lang = options.lang || 'zh-CN';
    // System may only lead, the first turn must be user, and Claude 4.6+ rejects assistant prefill.
    const prepared = postProcessPromptMessages(payload.messages || [], 'semi_user', { kind: options.kind, lang });
    const system = [];
    let messages = [];
    for (const message of prepared) {
        if (message.role === 'system' && !messages.length) {
            const text = plainMessageText(message.content);
            if (text.trim()) system.push(text);
            continue;
        }
        const content = toAnthropicContent(message.content);
        if (anthropicContentIsEmpty(content)) continue;
        messages.push({ role: message.role === 'assistant' ? 'assistant' : 'user', content });
    }
    messages = mergeAdjacentPromptRoles(messages);
    if (!messages.length || messages[0].role !== 'user') {
        messages.unshift({ role: 'user', content: conversationStartCue(lang) });
    }
    const body = {
        model: payload.model,
        max_tokens: Number(payload.max_tokens) > 0 ? Math.round(Number(payload.max_tokens)) : 4096,
        messages,
        stream: !!payload.stream
    };
    if (system.length) body.system = system.join('\n\n');
    const effort = anthropicEffortFor(payload.model, payload.reasoning_effort);
    if (effort) body.output_config = { effort };
    const thinking = anthropicThinkingConfig(payload.model, payload.thinking && payload.thinking.type, effort, body.max_tokens);
    if (thinking) body.thinking = thinking;
    const thinkingOn = !!thinking && (thinking.type === 'adaptive' || thinking.type === 'enabled');
    if (!anthropicModelRejectsSampling(payload.model)) {
        const hasTemperature = typeof payload.temperature === 'number' && Number.isFinite(payload.temperature);
        const hasTopP = typeof payload.top_p === 'number' && Number.isFinite(payload.top_p);
        if (thinkingOn) {
            // With thinking on, temperature must stay at its default and top_p within 0.95-1.
            if (hasTopP && payload.top_p >= 0.95 && payload.top_p <= 1) body.top_p = payload.top_p;
        } else if (hasTemperature) {
            body.temperature = Math.min(1, Math.max(0, payload.temperature));
        } else if (hasTopP) {
            body.top_p = payload.top_p;
        }
    }
    return body;
}

const ANTHROPIC_EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'];

function anthropicSupportedEfforts(model) {
    const id = String(model || '').toLowerCase();
    if (!/^claude-/.test(id)) return null; // Third-party model: pass the setting through.
    if (/^claude-(opus-(4-[78]|5)|sonnet-5|haiku-5|fable|mythos)/.test(id)) return ANTHROPIC_EFFORT_LEVELS;
    if (/^claude-(opus|sonnet)-4-6/.test(id)) return ['low', 'medium', 'high', 'max'];
    if (/^claude-opus-4-5/.test(id)) return ['low', 'medium', 'high'];
    return [];
}

/**
 * Effort level the request model accepts: omitted where the model has no effort control, otherwise the
 * requested level or the nearest lower one it supports (e.g. xhigh becomes high on the 4.6 models).
 */
function anthropicEffortFor(model, effort) {
    const requested = ANTHROPIC_EFFORT_LEVELS.indexOf(effort);
    if (requested === -1) return '';
    const supported = anthropicSupportedEfforts(model);
    if (!supported) return effort;
    for (let i = requested; i >= 0; i--) {
        if (supported.includes(ANTHROPIC_EFFORT_LEVELS[i])) return ANTHROPIC_EFFORT_LEVELS[i];
    }
    return '';
}

/**
 * Map the app's thinking toggle to a Messages API `thinking` value. No setting (undefined type) leaves
 * the model default. "enabled" is adaptive thinking on Claude 4.6+ and the budget_tokens form elsewhere
 * (Claude 4.5 and earlier, third-party endpoints). An explicit "disabled" is translated per model, and
 * omitted only where the model cannot turn thinking off at the requested effort.
 */
function anthropicThinkingConfig(model, type, effort, maxTokens) {
    const id = String(model || '').toLowerCase();
    if (type === 'enabled') {
        if (/^claude-(opus-(4-[678]|5)|sonnet-(4-6|5)|haiku-5|fable|mythos)/.test(id)) {
            return { type: 'adaptive', display: 'summarized' };
        }
        // budget_tokens must be at least 1024 and below max_tokens.
        const budget = Math.max(1024, Math.floor(maxTokens / 2));
        return budget < maxTokens ? { type: 'enabled', budget_tokens: budget } : null;
    }
    if (type !== 'disabled') return null;
    const highEffort = effort === 'xhigh' || effort === 'max';
    if (/^claude-(fable|mythos|opus-5-5)/.test(id)) return null;
    if (/^claude-sonnet-5-5/.test(id)) return highEffort ? null : { type: 'between_tools' };
    if (/^claude-(opus-5(?!-5)|haiku-5-5)/.test(id)) return highEffort ? null : { type: 'disabled' };
    return { type: 'disabled' };
}

function anthropicFinishReason(stopReason) {
    if (stopReason === 'end_turn' || stopReason === 'stop_sequence') return 'stop';
    if (stopReason === 'max_tokens') return 'length';
    return stopReason ? String(stopReason) : '';
}

/** Interpret one parsed SSE `data:` object from a streaming Messages API response. */
export function parseAnthropicStreamEvent(event) {
    const result = { text: '', cot: '', usage: null, finishReason: '', done: false, error: '' };
    if (!event || typeof event !== 'object') return result;
    if (event.type === 'error') {
        result.error = event.error && event.error.message || String(event.error && event.error.type || 'error');
    } else if (event.type === 'message_start') {
        result.usage = event.message && event.message.usage || null;
    } else if (event.type === 'content_block_start') {
        const block = event.content_block;
        if (block && block.type === 'text' && block.text) result.text = block.text;
        if (block && block.type === 'thinking' && block.thinking) result.cot = block.thinking;
    } else if (event.type === 'content_block_delta') {
        const delta = event.delta || {};
        if (delta.type === 'text_delta') result.text = delta.text || '';
        else if (delta.type === 'thinking_delta') result.cot = delta.thinking || '';
    } else if (event.type === 'message_delta') {
        result.usage = event.usage || null;
        result.finishReason = anthropicFinishReason(event.delta && event.delta.stop_reason);
    } else if (event.type === 'message_stop') {
        result.done = true;
    }
    return result;
}

/** Read a non-streaming Messages API response body. */
export function parseAnthropicMessageBody(data) {
    const result = { content: '', cot: '', finishReason: '', usage: null, errorMessage: '' };
    if (!data || typeof data !== 'object') return result;
    if (data.type === 'error' || data.error) {
        result.errorMessage = data.error && data.error.message || 'error';
        return result;
    }
    for (const block of Array.isArray(data.content) ? data.content : []) {
        if (block && block.type === 'text') result.content += block.text || '';
        else if (block && block.type === 'thinking' && block.thinking) result.cot += (result.cot ? '\n' : '') + block.thinking;
    }
    result.finishReason = anthropicFinishReason(data.stop_reason);
    result.usage = data.usage || null;
    return result;
}
