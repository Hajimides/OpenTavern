/**
 * Opt-in APK roundtrip evidence, against the isolated backupInstrumentation build.
 * No product hooks or mocked bridges. Seeding changes only .backuptest IndexedDB.
 * Usage: node scripts/android-streaming-roundtrip.mjs seed|export|inspect|restore|verify small|large [device-file]
 * Build/install with -PbackupInstrumentation=true first. One emulator must be running.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { _android } from 'playwright';

const [action, size = 'small', inputPath] = process.argv.slice(2);
assert.ok(['seed', 'export', 'inspect', 'restore', 'verify'].includes(action));
assert.ok(['small', 'large'].includes(size));
const pkg = 'com.hajimides.opentavern.backuptest';
const devices = await _android.devices({ omitDriverInstall: true });
assert.equal(devices.length, 1, 'Choose a single isolated test device');
const device = devices[0];
assert.match(device.serial(), /^emulator-/, 'This harness only changes an emulator');
const view = await device.webView({ pkg });
assert.equal(view.pkg(), pkg);
const page = await view.page();
page.setDefaultTimeout(120_000);
const report = { action, size, serial: device.serial(), started: new Date().toISOString(), errors: [], consoleErrors: [], dialogs: [] };
const output = `/tmp/ot-apk-${size}-${action}.json`;
page.on('pageerror', error => { report.errors.push(error.message); console.error(error.message); });
page.on('console', message => {
    if (message.type() === 'error') { report.consoleErrors.push(message.text()); console.error(message.text()); }
    else if (/\[Storage\]/.test(message.text())) console.log(message.text());
});
page.on('dialog', async dialog => { report.dialogs.push(dialog.message()); console.log('DIALOG', dialog.message()); await dialog.accept(); });
const save = () => fs.writeFileSync(output, JSON.stringify(report, null, 2) + '\n');
async function pickerTap(attribute, label) {
    await device.shell('uiautomator dump /sdcard/ot-backup-picker.xml');
    const xml = (await device.shell('cat /sdcard/ot-backup-picker.xml')).toString();
    const tag = [...xml.matchAll(/<node\b[^>]*>/g)].map(match => match[0])
        .reverse().find(tag => tag.includes(`${attribute}="${label}"`) && tag.includes('enabled="true"'));
    assert.ok(tag, `System picker item unavailable: ${label}`);
    const bounds = /bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(tag).slice(1).map(Number);
    await device.shell(`input tap ${Math.round((bounds[0] + bounds[2]) / 2)} ${Math.round((bounds[1] + bounds[3]) / 2)}`);
}
const status = () => page.evaluate(() => ({
    progress: document.getElementById('ot-stream-backup-progress')?.innerText || '',
    exportDisabled: document.getElementById('exportAllBtn')?.disabled,
    importDisabled: document.getElementById('importConvBtn')?.disabled,
    dialog: document.getElementById('appDialogModal')?.classList.contains('hidden') === false
        ? document.getElementById('appDialogMessage')?.innerText : '',
    lastBackup: localStorage.getItem('opentavern-last-backup'),
    storageProblem: document.getElementById('ot-storage-save-problem')?.innerText || '',
    jsHeap: performance.memory ? { used: performance.memory.usedJSHeapSize, total: performance.memory.totalJSHeapSize } : null,
    text: document.body.innerText.slice(-2000)
}));

try {
    report.capabilities = await page.evaluate(() => window.OpenTavernNative.getExportCapabilities());
    assert.equal(report.capabilities.streamExportVersion, 1);
    if (action === 'export' || action === 'verify') {
        await page.waitForFunction(() => document.body.innerText.includes('APK roundtrip control'));
        assert.equal((await status()).storageProblem, '', 'Startup must hydrate without storage recovery errors');
    }
    if (action === 'seed') {
        report.seed = await page.evaluate(async ({ size }) => {
            const open = indexedDB.open('OpenTavernSnapshotDB', 2);
            const db = await new Promise((resolve, reject) => { open.onsuccess = () => resolve(open.result); open.onerror = () => reject(open.error); });
            if (!db.objectStoreNames.contains('snapshots')) throw new Error('App must initialize the schema before seeding');
            const characters = {}, worldBooks = {}, conversations = {};
            const settings = { language: 'en', saveApiKey: false, backupIncludeApiKeys: false,
                userName: 'APK roundtrip 用户😀', model: 'roundtrip-model', globalWorldBookIds: [] };
            const chars = size === 'large' ? 1024 * 1024 : 4096;
            const count = size === 'large' ? 48 : 2;
            const body = '备'.repeat(chars) + '份😀\\\"\n';
            // Keep an ordinary small chat active, so rendering one gigantic bubble is
            // not mistaken for export or storage overhead.
            conversations['apk-control'] = { id: 'apk-control', title: 'APK roundtrip control', messages: [
                { id: 'control-u', role: 'user', content: 'control 用户😀', createdAt: 1000 }
            ], createdAt: 1000, updatedAt: 1000 };
            for (let c = 0; c < 2; c++) {
                const id = `apk-large-${c}`;
                const messages = [];
                for (let m = 0; m < count; m++) {
                    messages.push({ id: `${id}-u-${m}`, role: 'user', content: `question-${m}`, createdAt: 1000 + m });
                    messages.push({ id: `${id}-a-${m}`, role: 'assistant', content: `${id}/${m}:` + body, createdAt: 1000 + m });
                }
                conversations[id] = { id, title: `APK roundtrip ${c}`, messages, createdAt: 1000, updatedAt: 1000 };
            }
            characters['apk-character'] = { id: 'apk-character', name: '往返角色😀', description: '角色描述', personality: '耐心', scenario: '验证场景', first_mes: '你好', mes_example: '', creator_notes: '' };
            worldBooks['apk-world'] = { id: 'apk-world', name: '往返世界书', entries: [{ id: 0, uid: 0, key: ['验证'], content: '世界书内容😀', enabled: true }] };
            const meta = { storageMetaVersion: 1, generationId: 'apk-roundtrip-' + Date.now(), revision: 1, writerId: 'apk-fixture', commitId: crypto.randomUUID() };
            const data = { stateSchemaVersion: 5, messageHistoryVersion: 3, settings, conversations,
                conversationOrder: Object.keys(conversations), activeConvId: 'apk-control', worldBooks,
                worldBookOrder: ['apk-world'], characters, charactersMigrated: true,
                lastSaved: Date.now(), storageCommit: meta };
            await new Promise((resolve, reject) => {
                const tx = db.transaction('snapshots', 'readwrite');
                tx.objectStore('snapshots').put({ data, storageMeta: meta, lastSaved: data.lastSaved, byteSize: 0 }, 'main');
                tx.oncomplete = resolve; tx.onerror = tx.onabort = () => reject(tx.error);
            });
            db.close();
            localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
            localStorage.setItem('opentavern_onboarding_completed_v1', '1');
            localStorage.removeItem('opentavern-last-backup');
            return { count, chars, conversationIds: Object.keys(conversations) };
        }, { size });
        console.log('SEEDED', report.seed); save();
        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => document.body.innerText.includes('APK roundtrip'));
        report.status = await status();
    } else if (action === 'export') {
        await page.evaluate(() => {
            window.__apkHeartbeat = { last: performance.now(), maxGap: 0, ticks: 0, gaps: [] };
            window.__apkTimer = setInterval(() => { const h = window.__apkHeartbeat, now = performance.now(), gap = now - h.last; h.maxGap = Math.max(h.maxGap, gap); if (h.gaps.length < 10000) h.gaps.push(gap); h.last = now; h.ticks++; }, 100);
            localStorage.removeItem('opentavern-last-backup');
            document.getElementById('exportAllBtn').click();
        });
        const start = Date.now(); report.samples = [];
        for (;;) {
            await new Promise(resolve => setTimeout(resolve, 2000));
            const sample = await status(); sample.elapsedMs = Date.now() - start;
            report.samples.push(sample); save(); console.log(JSON.stringify(sample));
            if (!sample.progress && !sample.exportDisabled) break;
            assert.ok(Date.now() - start < 15 * 60_000, 'Export timed out');
        }
        report.heartbeat = await page.evaluate(() => { clearInterval(window.__apkTimer); return window.__apkHeartbeat; });
        assert.ok(report.samples.at(-1).lastBackup, 'No verified backup completion');
    } else if (action === 'restore') {
        assert.ok(inputPath?.startsWith('/sdcard/Download/'), 'Pass a previously exported emulator Downloads file');
        report.emptyBefore = await page.evaluate(async () => {
            const req = indexedDB.open('OpenTavernSnapshotDB');
            const db = await new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
            const record = await new Promise((resolve, reject) => { const r = db.transaction('snapshots').objectStore('snapshots').get('main'); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); }); db.close();
            return !record || Object.values(record.data.conversations || {}).every(c => !(c.messages || []).length);
        });
        assert.ok(report.emptyBefore, 'Clear only the isolated test package before restore');
        // Android's system picker grants the content URI permission. Direct CDP
        // filesystem paths cannot grant access to a file owned before pm clear.
        await page.evaluate(() => document.getElementById('convImportFile').click());
        await pickerTap('content-desc', 'Show roots');
        await pickerTap('text', 'Downloads');
        await pickerTap('text', 'OpenTavern');
        await pickerTap('text', inputPath.split('/').at(-1));
        report.samples = []; const start = Date.now(); let answered = false;
        for (;;) {
            await new Promise(resolve => setTimeout(resolve, 2000));
            const sample = await status(); sample.elapsedMs = Date.now() - start;
            report.samples.push(sample); save(); console.log(JSON.stringify(sample));
            if (sample.dialog && !answered) {
                assert.match(sample.dialog, /设置|settings/);
                await page.evaluate(() => document.getElementById('appDialogOkBtn').click()); answered = true;
            } else if (sample.dialog && /确定选择.*替换|replace.*merge/i.test(sample.dialog)) {
                await page.evaluate(() => document.getElementById('appDialogCancelBtn').click());
            } else if (sample.dialog && answered) {
                report.summary = sample.dialog;
                await page.evaluate(() => document.getElementById('appDialogCancelBtn').click());
                break;
            }
            if (report.dialogs.length) break;
            assert.ok(Date.now() - start < 15 * 60_000, 'Restore timed out');
        }
        assert.ok(answered, 'Restore did not reach settings confirmation');
        assert.match(report.summary || report.dialogs.at(-1) || '', /恢复完成|Restor(?:e|ed).*complet|成功/i);
    } else if (action === 'verify') {
        report.persisted = await page.evaluate(async () => {
            const req = indexedDB.open('OpenTavernSnapshotDB');
            const db = await new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
            const record = await new Promise((resolve, reject) => { const r = db.transaction('snapshots').objectStore('snapshots').get('main'); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); }); db.close();
            if (!record) throw new Error('No persisted snapshot');
            const data = record.data; const encoder = new TextEncoder(); const hashes = [];
            const digest = async text => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(text))), n => n.toString(16).padStart(2, '0')).join('');
            for (const [id, conv] of Object.entries(data.conversations)) {
                if (!id.startsWith('apk-')) continue;
                for (const message of conv.messages || []) hashes.push({ conversation: id, id: message.id, role: message.role,
                    length: message.content.length, sha256: await digest(message.content),
                    versions: await Promise.all((message.responseVersions || []).map(async version => ({ keys: Object.keys(version), sha256: typeof version.message?.content === 'string' ? await digest(version.message.content) : null }))) });
            }
            return { hashes, conversationOrder: data.conversationOrder, characters: data.characters,
                worldBooks: data.worldBooks, worldBookOrder: data.worldBookOrder,
                settings: { model: data.settings.model, userName: data.settings.userName }, storageMeta: record.storageMeta };
        });
        assert.equal(report.persisted.hashes.length, size === 'large' ? 193 : 9);
        for (const message of report.persisted.hashes) {
            const index = Number(message.id.split('-').at(-1));
            const body = '备'.repeat(size === 'large' ? 1024 * 1024 : 4096) + '份😀\\\"\n';
            const expected = message.id === 'control-u' ? 'control 用户😀' : message.role === 'user'
                ? `question-${index}` : `${message.conversation}/${index}:` + body;
            const hash = createHash('sha256').update(expected).digest('hex');
            assert.equal(message.length, expected.length, message.id);
            assert.equal(message.sha256, hash, message.id);
            if (message.role === 'assistant') {
                assert.equal(message.versions.length, 1, message.id);
                assert.equal(message.versions[0].sha256, hash, message.id);
            }
        }
        assert.equal(report.persisted.settings.userName, 'APK roundtrip 用户😀');
        assert.equal(report.persisted.characters['apk-character'].name, '往返角色😀');
        assert.equal(report.persisted.worldBooks['apk-world'].entries[0].content, '世界书内容😀');
        console.log('VERIFIED persisted message hashes:', report.persisted.hashes.length);
    } else report.status = await status();
    report.finished = new Date().toISOString(); save(); console.log('Evidence:', output);
} catch (error) {
    report.failure = error.stack; save(); throw error;
} finally {
    await device.close();
}
