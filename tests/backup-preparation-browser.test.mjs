import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const original = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const tail = '\r\n})();\r\n</script>\r\n</body>';
const html = original.replace(tail, `
window.__prepareTest = { state, StorageService, IDBStorage, backupAccessCoordinator, prepareFullBackupSource,
    acquireFullBackupSource, persistState, rememberPendingStreamExport, forgetPendingNativeExport,
    normalizeConversation, syncActiveResponseVersion, settle: () => _persistQueue,
    deterministic: () => { const saved = makeId, now = Date.now; let next = 0;
        makeId = () => 'generated-' + (++next); Date.now = () => 1000;
        return () => { makeId = saved; Date.now = now; }; } };
` + tail);
const server = http.createServer((req, res) => {
    const name = path.resolve(root, '.' + new URL(req.url, 'http://localhost').pathname);
    if (!name.startsWith(root + path.sep) || !fs.existsSync(name) || fs.statSync(name).isDirectory()) { res.writeHead(404); res.end(); return; }
    res.setHeader('Content-Type', name.endsWith('.html') ? 'text/html; charset=utf-8' : 'application/octet-stream');
    res.end(name.endsWith('/index.html') ? html : fs.readFileSync(name));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true });
try {
    const page = await browser.newPage(); const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${server.address().port}/index.html`);
    await page.waitForFunction(() => window.__prepareTest?.StorageService._savesArmed);
    await page.evaluate(() => __prepareTest.settle());
    const result = await page.evaluate(async () => {
        const api = __prepareTest;
        const fixture = { id: 'fixture', created: 1000, updated: 1000,
            participants: [{ name: 'A' }, { name: 'B' }], favoriteMessageIds: ['gone', 'main'],
            worldInfoActivationOverride: 'default', summaries: [{ id: 's1', text: 'legacy summary' }], messages: [
                { id: 'user', role: 'user', content: 'new user', editHistory: ['old user'] },
                { id: 'main', role: 'assistant', stage: 'main', content: 'current answer', activeResponseVersion: 99,
                    responseVersions: ['old answer', { id: 'version', message: { content: 'stale' }, linkedMessages: [] }] },
                { id: 'second', role: 'assistant', stage: 'second', parentId: 'main', content: 'options' },
                { id: 'swipe', role: 'assistant', swipes: [null, 'one', 'two'], swipe_id: 1, content: 'outdated' }
            ] };
        const comparisons = [];
        for (const legacy of [false, true]) {
            const input = structuredClone(fixture);
            if (legacy) { delete input.messages[0].id; input.messages[3].id = 'main'; }
            const expected = structuredClone(input);
            let reset = api.deterministic();
            try { api.normalizeConversation(expected); expected.messages.forEach(m => {
                if (m.role === 'assistant') api.syncActiveResponseVersion(expected, m);
            }); } finally { reset(); }
            api.state.conversations = { fixture: structuredClone(input) }; api.state.conversationOrder = ['fixture'];
            const lease = await api.backupAccessCoordinator.acquireRead({ prepare: async signal => {
                const restore = api.deterministic();
                try { await api.prepareFullBackupSource(signal); } finally { restore(); }
            } });
            comparisons.push({ expected: JSON.stringify(expected), actual: JSON.stringify(api.state.conversations.fixture),
                clean: !Object.hasOwn(api.state.conversations.fixture, '_backupResponseLookup') });
            lease.release();
        }
        // Large, uniquely identified history exercises the linear lookup path and
        // verifies macrotask yielding, not only Promise microtasks.
        const conv = { id: 'dense', created: 1000, updated: 1000, messages: [] };
        for (let i = 0; i < 12000; i++) conv.messages.push({ id: 'm-' + i,
            role: i % 3 === 0 ? 'user' : 'assistant', content: 'message ' + i,
            ...(i % 3 === 2 ? { stage: 'second', parentId: 'm-' + (i - 1) } : {}) });
        api.state.conversations = { dense: conv }; api.state.conversationOrder = ['dense'];
        let ticks = 0; const timer = setInterval(() => { ticks++; }, 0);
        let queuedRan = false; const controller = new AbortController();
        const acquiring = api.backupAccessCoordinator.acquireRead({ signal: controller.signal,
            prepare: signal => api.prepareFullBackupSource(signal) });
        const later = api.backupAccessCoordinator.write(() => { queuedRan = true; });
        const lease = await acquiring;
        clearInterval(timer);
        const protectedRead = !queuedRan;
        const clean = !Object.hasOwn(conv, '_backupResponseLookup');
        lease.release(); await later;
        // Cancellation while normalization is yielding must discard its temporary lookup.
        const cancel = new AbortController();
        const cancelled = api.backupAccessCoordinator.acquireRead({ signal: cancel.signal,
            prepare: signal => api.prepareFullBackupSource(signal) });
        setTimeout(() => cancel.abort(), 0);
        let aborted = false;
        try { (await cancelled).release(); } catch (error) { aborted = error.name === 'AbortError'; }
        return { comparisons, ticks, protectedRead, clean, queuedRan, aborted,
            cancelClean: !Object.hasOwn(conv, '_backupResponseLookup'), phase: api.backupAccessCoordinator.getState().phase };
    });
    for (const row of result.comparisons) { assert.equal(row.actual, row.expected); assert.equal(row.clean, true); }
    assert.ok(result.ticks > 0, 'preparation must let timer/input tasks run');
    for (const key of ['protectedRead', 'clean', 'queuedRan', 'aborted', 'cancelClean']) assert.equal(result[key], true, key);
    assert.equal(result.phase, 'idle');
    const sourceResult = await page.evaluate(async () => {
        const api = __prepareTest;
        await api.persistState(true);
        const source = await api.acquireFullBackupSource(undefined, false);
        const shared = source.data.conversations[0] === api.state.conversations.dense;
        const before = await source.validate();
        // Direct IndexedDB commit deliberately sends no application notification.
        await api.IDBStorage.saveAll({ conversations: {}, lastSaved: Date.now() }, {
            expectedMeta: await api.IDBStorage.readMeta(), writerId: 'other-page' });
        let conflict;
        try { await source.validate(); } catch (error) { conflict = error.exportCode; }
        source.release();
        const record = { id: 'pending-test', filename: 'backup.json', at: 1000, recordsBackup: true };
        api.rememberPendingStreamExport(record);
        api.forgetPendingNativeExport(record.id);
        const originalSet = Storage.prototype.setItem;
        let journalFailure;
        Storage.prototype.setItem = function() { throw new Error('quota denied'); };
        try { api.rememberPendingStreamExport({ ...record, id: 'unwritten' }); }
        catch (error) { journalFailure = error.exportCode; }
        finally { Storage.prototype.setItem = originalSet; }
        return { shared, before, conflict, journalFailure,
            phase: api.backupAccessCoordinator.getState().phase, armed: api.StorageService._savesArmed };
    });
    assert.deepEqual(sourceResult, { shared: true, before: true, conflict: 'EXPORT_SOURCE_CHANGED',
        journalFailure: 'EXPORT_PENDING_STATE_FAILED', phase: 'idle', armed: false });
    assert.deepEqual(errors, []);
    console.log('backup preparation: sync equivalence, indexed history, yielding, queued writes and cancellation passed');
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }
