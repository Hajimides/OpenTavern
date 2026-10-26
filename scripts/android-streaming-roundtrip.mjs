/**
 * Opt-in APK roundtrip evidence, against the isolated backupInstrumentation build.
 * No product hooks or mocked bridges. Seeding changes only .backuptest IndexedDB.
 * Usage: node scripts/android-streaming-roundtrip.mjs <action> small|large|huge [device-file]
 * Actions: seed, export, inspect, restore, verify; seed-merge, merge, verify-merge;
 * record-on opens record storage mode (verify exports with verify-android-backup-export.mjs);
 * record-edit edits the last reply of apk-large-0 in the record pane (save only).
 * snapshot-only opts out of record storage and recreates the snapshot database (seed after it);
 * record-default clears the switch, so the app's default (record storage) migrates the snapshot.
 * seed-legacy/export-legacy exercise the protocol-v3 APK and schema-v1 database.
 * OT_APK_REPORT_TAG keeps separate reports for repeated runs.
 * Build/install with -PbackupInstrumentation=true first. One emulator must be running.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { _android } from 'playwright';

const [action, size = 'small', inputPath] = process.argv.slice(2);
const reportTag = process.env.OT_APK_REPORT_TAG || '';
assert.match(reportTag, /^[a-z0-9-]*$/);
assert.ok(['seed', 'export', 'inspect', 'restore', 'verify', 'seed-merge', 'merge', 'verify-merge', 'seed-legacy', 'export-legacy', 'record-on', 'record-edit', 'snapshot-only', 'record-default'].includes(action));
assert.ok(['small', 'large', 'huge'].includes(size));
const fixtureCount = size === 'small' ? 2 : size === 'large' ? 48 : 96;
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
const output = `/tmp/ot-apk-${size}-${action}${reportTag ? '-' + reportTag : ''}.json`;
page.on('pageerror', error => { report.errors.push(error.message); console.error(error.message); });
page.on('console', message => {
    if (message.type() === 'error') { report.consoleErrors.push(message.text()); console.error(message.text()); }
    else if (/\[Storage\]/.test(message.text())) console.log(message.text());
});
page.on('dialog', async dialog => { report.dialogs.push(dialog.message()); console.log('DIALOG', dialog.message()); await dialog.accept(); });
const save = () => fs.writeFileSync(output, JSON.stringify(report, null, 2) + '\n');
async function memorySnapshot(cdp, processes) {
    const heap = await cdp.send('Runtime.getHeapUsage');
    const memory = await Promise.all(processes.map(async process => {
        const raw = (await device.shell(`dumpsys meminfo ${process.pid}`)).toString();
        const pss = /TOTAL PSS:\s*(\d+)/.exec(raw), rss = /TOTAL RSS:\s*(\d+)/.exec(raw);
        return { ...process, pssKiB: pss ? Number(pss[1]) : null, rssKiB: rss ? Number(rss[1]) : null };
    }));
    return { heap, processes: memory };
}
async function appProcesses() {
    const rawProcesses = (await device.shell('dumpsys activity processes')).toString();
    return rawProcesses.split('*APP*').filter(block => block.includes(`packageList={${pkg}}`))
        .flatMap(block => {
            const match = /ProcessRecord\{\S+ (\d+):([^/]+)\//.exec(block);
            return match ? [{ pid: Number(match[1]), name: match[2] }] : [];
        });
}
async function pickerTap(attribute, label, optional = false) {
    await device.shell('uiautomator dump /sdcard/ot-backup-picker.xml');
    const xml = (await device.shell('cat /sdcard/ot-backup-picker.xml')).toString();
    const tag = [...xml.matchAll(/<node\b[^>]*>/g)].map(match => match[0])
        .reverse().find(tag => tag.includes(`${attribute}="${label}"`) && tag.includes('enabled="true"'));
    if (!tag && optional) return false;
    assert.ok(tag, `System picker item unavailable: ${label}`);
    const bounds = /bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(tag).slice(1).map(Number);
    await device.shell(`input tap ${Math.round((bounds[0] + bounds[2]) / 2)} ${Math.round((bounds[1] + bounds[3]) / 2)}`);
    return true;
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
    if (action.endsWith('legacy')) assert.equal(report.capabilities.protocolVersion, 3);
    else assert.equal(report.capabilities.streamExportVersion, 1);
    if (action.startsWith('export') || action.startsWith('verify')) {
        await page.waitForFunction(() => document.body.innerText.includes('APK roundtrip control'));
        assert.equal((await status()).storageProblem, '', 'Startup must hydrate without storage recovery errors');
    }
    if (action === 'snapshot-only' || action === 'record-default') {
        const optOut = action === 'snapshot-only';
        await page.evaluate(async optOut => {
            localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
            localStorage.setItem('opentavern_onboarding_completed_v1', '1');
            if (!optOut) { localStorage.removeItem('opentavern_record_storage_v1'); return; }
            localStorage.setItem('opentavern_record_storage_v1', '0');
            // The app's connections close on versionchange.
            await new Promise((resolve, reject) => { const req = indexedDB.deleteDatabase('OpenTavernSnapshotDB'); req.onsuccess = resolve; req.onerror = () => reject(req.error); req.onblocked = () => reject(new Error('Database deletion blocked')); });
        }, optOut);
        const ready = page.waitForEvent('console', { predicate: message => message.text().includes('[Storage] Final load state after init'), timeout: 600_000 });
        await page.reload({ waitUntil: 'domcontentloaded' });
        report.loadLog = (await ready).text();
        await new Promise(resolve => setTimeout(resolve, 3000));
        report.database = await page.evaluate(async () => {
            const req = indexedDB.open('OpenTavernSnapshotDB');
            const db = await new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
            const info = { version: db.version, stores: [...db.objectStoreNames].sort() }; db.close(); return info;
        });
        assert.equal(report.database.version, optOut ? 2 : 3, optOut ? 'Snapshot mode keeps schema 2' : 'Record storage is the Android default');
        report.status = await status();
    } else if (action === 'record-edit') {
        // The real chat list (in the phone drawer) and record pane; no product hooks.
        if ((await status()).dialog) await page.evaluate(() => document.getElementById('appDialogOkBtn').click());
        // Cleared app data shows the disclaimer and onboarding first.
        if (await page.locator('#announceModal').isVisible()) {
            await page.evaluate(() => {
                localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
                localStorage.setItem('opentavern_onboarding_completed_v1', '1');
            });
            await page.reload({ waitUntil: 'domcontentloaded' });
            await page.waitForFunction(() => document.readyState === 'complete');
            await new Promise(resolve => setTimeout(resolve, 3000));
            if ((await status()).dialog) await page.evaluate(() => document.getElementById('appDialogOkBtn').click());
        }
        // Stored chunk reads per step: a full MVU marker scan reads the whole
        // history, a display only its window.
        const chunkReads = () => page.evaluate(() => {
            if (!window.__apkChunkReads) {
                window.__apkChunkReads = 0; const get = IDBObjectStore.prototype.get;
                IDBObjectStore.prototype.get = function(...args) { if (this.name === 'chunks') window.__apkChunkReads++; return get.apply(this, args); };
            }
            return window.__apkChunkReads;
        });
        report.chunkReads = {}; let readsBefore = await chunkReads();
        const countReads = async step => { const now = await chunkReads(); report.chunkReads[step] = now - readsBefore; readsBefore = now; };
        const item = page.getByText('APK roundtrip 0', { exact: true }).first();
        if (!await item.evaluate(node => { const box = node.getBoundingClientRect(); return box.right > 0 && box.left < innerWidth; })) await page.locator('[data-i18n-aria-label="open_menu"]:visible').first().click();
        const opened = Date.now();
        await item.click();
        const last = `#messagesContainer .ot-message[data-mesid="${fixtureCount * 2 - 1}"]`;
        await page.locator(last).waitFor({ timeout: 120_000 });
        const idle = () => page.waitForFunction(() => document.getElementById('messagesContainer').getAttribute('aria-busy') !== 'true', null, { timeout: 120_000 });
        await idle(); report.openMs = Date.now() - opened; await countReads('open');
        await page.locator(`${last} [data-action="record-edit"]`).click();
        await page.locator('#messagesContainer textarea').waitFor();
        await page.locator('#messagesContainer textarea').fill('Edited on device 编辑😀');
        // A reply's editor saves without regenerating through its primary button.
        await page.locator('#messagesContainer .msg-edit-btn.primary').click();
        await idle();
        await page.waitForFunction(sel => document.querySelector(sel)?.textContent.includes('Edited on device'), last, { timeout: 120_000 });
        report.editMs = Date.now() - opened - report.openMs; await countReads('edit');
        // Switching chats and back: the edited history keeps its MVU scan result.
        async function openChat(name, index) {
            const entry = page.getByText(name, { exact: true }).first();
            if (!await entry.evaluate(node => { const box = node.getBoundingClientRect(); return box.right > 0 && box.left < innerWidth; })) await page.locator('[data-i18n-aria-label="open_menu"]:visible').first().click();
            const started = Date.now();
            await entry.click();
            await page.locator(`#messagesContainer .ot-message[data-mesid="${index}"]`).waitFor({ timeout: 120_000 });
            await idle(); return Date.now() - started;
        }
        report.otherOpenMs = await openChat('APK roundtrip 1', fixtureCount * 2 - 1); await countReads('otherOpen');
        report.reopenMs = await openChat('APK roundtrip 0', fixtureCount * 2 - 1); await countReads('reopen');
        await page.waitForFunction(sel => document.querySelector(sel)?.textContent.includes('Edited on device'), last, { timeout: 120_000 });
        await new Promise(resolve => setTimeout(resolve, 3000));
        report.status = await status();
    } else if (action === 'record-on') {
        // The opt-in switch; the next start migrates (or initializes) records.
        await page.evaluate(() => {
            localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
            localStorage.setItem('opentavern_onboarding_completed_v1', '1');
            localStorage.setItem('opentavern_record_storage_v1', '1');
        });
        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => document.readyState === 'complete');
        await new Promise(resolve => setTimeout(resolve, 3000));
        report.database = await page.evaluate(async () => {
            const req = indexedDB.open('OpenTavernSnapshotDB');
            const db = await new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
            const info = { version: db.version, stores: [...db.objectStoreNames].sort() }; db.close(); return info;
        });
        assert.equal(report.database.version, 3, 'Record storage upgrades the database');
        assert.ok(report.database.stores.includes('control'));
        report.status = await status();
    } else if (action.startsWith('seed')) {
        report.seed = await page.evaluate(async ({ size, merge, legacy }) => {
            const open = indexedDB.open('OpenTavernSnapshotDB', legacy ? 1 : 2);
            const db = await new Promise((resolve, reject) => { open.onsuccess = () => resolve(open.result); open.onerror = () => reject(open.error); });
            if (!db.objectStoreNames.contains('snapshots')) throw new Error('App must initialize the schema before seeding');
            const characters = {}, worldBooks = {}, conversations = {};
            const settings = { language: 'en', saveApiKey: false, backupIncludeApiKeys: false,
                userName: 'APK roundtrip 用户😀', model: 'roundtrip-model', globalWorldBookIds: [] };
            const chars = size === 'small' ? 4096 : 1024 * 1024;
            const count = merge ? 1 : size === 'small' ? 2 : size === 'large' ? 48 : 96;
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
            if (merge) {
                delete conversations['apk-large-1'];
                conversations['apk-control'].messages[0].content = 'local conflict 用户😀';
                conversations['apk-large-0'].messages = [{ id: 'local-history', role: 'user', content: 'local stored history', createdAt: 1000 }];
                conversations['apk-local-only'] = { id: 'apk-local-only', title: 'Local only', messages: [{ id: 'local-only', role: 'user', content: 'local only message', createdAt: 1000 }], createdAt: 1000, updatedAt: 1000 };
                characters['apk-character'].name = '本机角色';
                worldBooks['apk-world'].entries[0].content = '本机世界书';
                settings.userName = 'Local user'; settings.model = 'local-model';
            }
            // Store explicit versions so an upgrade compares persisted history,
            // instead of versions lazily created by rendering or export preparation.
            for (const conv of Object.values(conversations)) {
                let user;
                for (const message of conv.messages) {
                    if (message.role === 'user') {
                        message.userVersions = [{ id: message.id + '-version', content: message.content, createdAt: message.createdAt }];
                        message.activeUserVersion = 0; user = message;
                    } else if (message.role === 'assistant') {
                        message.stage = 'main';
                        message.responseVersions = [{ id: message.id + '-version', createdAt: message.createdAt,
                            message: { ...message }, linkedMessages: [], userMessageId: user.id,
                            userVersionId: user.id + '-version', userContent: user.content }];
                        message.activeResponseVersion = 0;
                    }
                }
            }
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
            const dbVersion = db.version; db.close();
            localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
            localStorage.setItem('opentavern_onboarding_completed_v1', '1');
            localStorage.removeItem('opentavern-last-backup');
            return { count, chars, conversationIds: Object.keys(conversations), dbVersion };
        }, { size, merge: action === 'seed-merge', legacy: action === 'seed-legacy' });
        console.log('SEEDED', report.seed); save();
        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => document.body.innerText.includes('APK roundtrip'));
        report.status = await status();
    } else if (action.startsWith('export')) {
        const previousDialog = (await status()).dialog;
        if (previousDialog) {
            assert.match(previousDialog, /已保存|Saved|saved/);
            await page.evaluate(() => document.getElementById('appDialogOkBtn').click());
        }
        const cdp = await page.context().newCDPSession(page);
        const rawProcesses = (await device.shell('dumpsys activity processes')).toString();
        const processes = rawProcesses.split('*APP*').filter(block => block.includes(`packageList={${pkg}}`))
            .flatMap(block => {
                const match = /ProcessRecord\{\S+ (\d+):([^/]+)\//.exec(block);
                return match ? [{ pid: Number(match[1]), name: match[2] }] : [];
            });
        assert.equal(processes.length, 2, 'Expected app and its WebView renderer process');
        report.environment = {
            android: (await device.shell('getprop ro.build.version.release')).toString().trim(),
            webview: (await device.shell('dumpsys webviewupdate')).toString().split('\n').find(line => line.includes('Current WebView package'))?.trim(),
            memory: (await device.shell('cat /proc/meminfo')).toString().split('\n').slice(0,3),
            disk: (await device.shell('df -k /data')).toString()
        };
        await cdp.send('HeapProfiler.collectGarbage');
        report.before = await memorySnapshot(cdp, processes);
        await page.evaluate(() => {
            window.__apkHeartbeat = { last: performance.now(), maxGap: 0, ticks: 0, gaps: [] };
            window.__apkTimer = setInterval(() => { const h = window.__apkHeartbeat, now = performance.now(), gap = now - h.last; h.maxGap = Math.max(h.maxGap, gap); if (h.gaps.length < 10000) h.gaps.push(gap); h.last = now; h.ticks++; }, 100);
            window.__apkLongTasks = [];
            window.__apkTaskObserver = new PerformanceObserver(list => { for (const entry of list.getEntries()) if (window.__apkLongTasks.length < 10000) window.__apkLongTasks.push({ start: entry.startTime, duration: entry.duration }); });
            window.__apkTaskObserver.observe({ type: 'longtask' });
            window.__apkTimeline = { start: performance.now() };
            window.__apkProgressObserver = new MutationObserver(() => {
                const timeline = window.__apkTimeline, panel = document.getElementById('ot-stream-backup-progress'), button = document.getElementById('exportAllBtn');
                const now = performance.now() - timeline.start, text = panel?.textContent || button.textContent || '';
                if ((panel || button.disabled) && timeline.feedback == null) timeline.feedback = now;
                if (/(?:Written|已写入|已寫入)\s+[1-9]/.test(text) && timeline.firstBytes == null) timeline.firstBytes = now;
                if (/保存|Saving/.test(text) && timeline.firstBytes != null && timeline.saving == null) timeline.saving = now;
                if (!panel && !button.disabled && localStorage.getItem('opentavern-last-backup') && timeline.completed == null) timeline.completed = now;
            });
            window.__apkProgressObserver.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['disabled'] });
            localStorage.removeItem('opentavern-last-backup');
            document.getElementById('exportAllBtn').click();
        });
        const start = Date.now(); report.samples = [];
        for (;;) {
            await new Promise(resolve => setTimeout(resolve, 2000));
            const sample = await status(); sample.elapsedMs = Date.now() - start;
            sample.memory = await memorySnapshot(cdp, processes);
            report.samples.push(sample); save(); console.log(JSON.stringify(sample));
            if (!sample.progress && !sample.exportDisabled) break;
            assert.ok(Date.now() - start < 15 * 60_000, 'Export timed out');
        }
        Object.assign(report, await page.evaluate(() => {
            clearInterval(window.__apkTimer); window.__apkTaskObserver.disconnect(); window.__apkProgressObserver.disconnect();
            return { heartbeat: window.__apkHeartbeat, longTasks: window.__apkLongTasks, timeline: window.__apkTimeline };
        }));
        await cdp.send('HeapProfiler.collectGarbage');
        report.after = await memorySnapshot(cdp, processes);
        assert.ok(report.samples.at(-1).lastBackup, 'No verified backup completion');
    } else if (action === 'restore' || action === 'merge') {
        assert.ok(inputPath?.startsWith('/sdcard/Download/'), 'Pass a previously exported emulator Downloads file');
        report.emptyBefore = await page.evaluate(async () => {
            const req = indexedDB.open('OpenTavernSnapshotDB');
            const db = await new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
            const record = await new Promise((resolve, reject) => { const r = db.transaction('snapshots').objectStore('snapshots').get('main'); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); }); db.close();
            return !record || Object.values(record.data.conversations || {}).every(c => !(c.messages || []).length);
        });
        assert.equal(report.emptyBefore, action === 'restore', 'Restore expects empty storage; merge expects the local fixture');
        // Android's system picker grants the content URI permission. Direct CDP
        // filesystem paths cannot grant access to a file owned before pm clear.
        await page.evaluate(() => document.getElementById('convImportFile').click());
        await pickerTap('content-desc', 'Show roots');
        await pickerTap('text', 'Downloads');
        // Exports land in Downloads/OpenTavern; a pushed input file may sit in Downloads itself.
        if (inputPath.startsWith('/sdcard/Download/OpenTavern/')) await pickerTap('text', 'OpenTavern');
        const filename = inputPath.split('/').at(-1);
        assert.match(filename, /^[a-zA-Z0-9_.-]+$/);
        if (!await pickerTap('text', filename, true)) {
            await pickerTap('content-desc', 'Search');
            await pickerTap('resource-id', 'com.google.android.documentsui:id/search_src_text');
            await device.shell('input text ' + filename);
            await device.shell('input keyevent KEYCODE_ENTER');
            await pickerTap('text', filename);
        }
        const cdp = await page.context().newCDPSession(page), processes = await appProcesses();
        report.samples = []; const start = Date.now(); let answered = false;
        for (;;) {
            await new Promise(resolve => setTimeout(resolve, 2000));
            const sample = await status(); sample.elapsedMs = Date.now() - start;
            try { sample.memory = await memorySnapshot(cdp, processes); } catch (error) { sample.memoryError = error.message; }
            report.samples.push(sample); save(); console.log(JSON.stringify(sample));
            if (sample.dialog && !answered) {
                assert.match(sample.dialog, /设置|settings/);
                await page.evaluate(id => document.getElementById(id).click(), action === 'merge' ? 'appDialogCancelBtn' : 'appDialogOkBtn'); answered = true;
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
    } else if (action.startsWith('verify')) {
        report.persisted = await page.evaluate(async () => {
            const req = indexedDB.open('OpenTavernSnapshotDB');
            const db = await new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
            const record = await new Promise((resolve, reject) => { const r = db.transaction('snapshots').objectStore('snapshots').get('main'); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); }); const dbVersion = db.version; db.close();
            if (!record) throw new Error('No persisted snapshot');
            const data = record.data; const encoder = new TextEncoder(); const hashes = [];
            const digest = async text => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(text))), n => n.toString(16).padStart(2, '0')).join('');
            for (const [id, conv] of Object.entries(data.conversations)) {
                if (!id.startsWith('apk-')) continue;
                for (const message of conv.messages || []) hashes.push({ conversation: id, id: message.id, role: message.role,
                    length: message.content.length, sha256: await digest(message.content),
                    userVersions: await Promise.all((message.userVersions || []).map(async version => await digest(version.content))),
                    versions: await Promise.all((message.responseVersions || []).map(async version => ({ keys: Object.keys(version), sha256: typeof version.message?.content === 'string' ? await digest(version.message.content) : null }))) });
            }
            return { dbVersion, hashes, conversationOrder: data.conversationOrder, characters: data.characters,
                worldBooks: data.worldBooks, worldBookOrder: data.worldBookOrder,
                settings: { model: data.settings.model, userName: data.settings.userName,
                    secretsEmpty: !data.settings.apiKey && !data.settings.summarizeApiKey && !data.settings.ttsApiKey }, storageMeta: record.storageMeta };
        });
        const merge = action === 'verify-merge';
        assert.equal(report.persisted.hashes.length, merge ? 3 + 2 * fixtureCount : 1 + 4 * fixtureCount);
        for (const message of report.persisted.hashes) {
            const index = Number(message.id.split('-').at(-1));
            const body = '备'.repeat(size === 'small' ? 4096 : 1024 * 1024) + '份😀\\\"\n';
            const local = merge ? { 'control-u': 'local conflict 用户😀', 'local-history': 'local stored history', 'local-only': 'local only message' } : {};
            const expected = local[message.id] ?? (message.id === 'control-u' ? 'control 用户😀' : message.role === 'user'
                ? `question-${index}` : `${message.conversation}/${index}:` + body);
            const hash = createHash('sha256').update(expected).digest('hex');
            assert.equal(message.length, expected.length, message.id);
            assert.equal(message.sha256, hash, message.id);
            if (message.role === 'assistant') {
                assert.equal(message.versions.length, 1, message.id);
                assert.equal(message.versions[0].sha256, hash, message.id);
            } else if (message.role === 'user') {
                assert.deepEqual(message.userVersions, [hash], message.id);
            }
        }
        assert.equal(report.persisted.settings.userName, merge ? 'Local user' : 'APK roundtrip 用户😀');
        assert.equal(report.persisted.settings.model, merge ? 'local-model' : 'roundtrip-model');
        assert.equal(report.persisted.settings.secretsEmpty, true);
        assert.equal(report.persisted.characters['apk-character'].name, merge ? '本机角色' : '往返角色😀');
        assert.equal(report.persisted.worldBooks['apk-world'].entries[0].content, merge ? '本机世界书' : '世界书内容😀');
        if (merge) assert.deepEqual(report.persisted.conversationOrder, ['apk-large-1', 'apk-control', 'apk-large-0', 'apk-local-only']);
        else assert.deepEqual(report.persisted.conversationOrder.filter(id => id.startsWith('apk-')), ['apk-control', 'apk-large-0', 'apk-large-1']);
        assert.deepEqual(report.persisted.worldBookOrder, ['apk-world']);
        console.log('VERIFIED persisted message hashes:', report.persisted.hashes.length);
    } else report.status = await status();
    assert.deepEqual(report.errors, [], 'Unexpected page error');
    report.finished = new Date().toISOString(); save(); console.log('Evidence:', output);
} catch (error) {
    report.failure = error.stack; save(); throw error;
} finally {
    await device.close();
}
