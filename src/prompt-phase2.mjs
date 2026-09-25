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

export function selectHistoryWindow(messages, limit) {
    const list = Array.isArray(messages) ? messages : [];
    const max = Number(limit) || 20;
    return list.length > max ? list.slice(list.length - max) : list.slice();
}

export function selectSummarizedHistoryWindow(messages, limit) {
    const list = Array.isArray(messages) ? messages : [];
    const max = Number(limit) || 20;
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
    if (config.frequencyPenalty !== undefined) payload.frequency_penalty = config.frequencyPenalty;
    if (config.presencePenalty !== undefined) payload.presence_penalty = config.presencePenalty;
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
