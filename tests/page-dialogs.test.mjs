/**
 * Source check (UI-12): the page asks through its own dialogs and reports through toasts.
 * Native confirm()/prompt() are not called (they ignore the theme, block the page and look
 * different in the Android WebView); ad-hoc fixed-position notices are gone.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const lines = source.split(/\r?\n/);

const native = lines
    .map((line, index) => ({ line, index }))
    .filter(({ line }) => !/^\s*\/\//.test(line))
    .filter(({ line }) => /(^|[^A-Za-z_.$])(confirm|prompt)\(|window\.(confirm|prompt)\(/.test(line))
    // The glass dialog keeps a native fallback for when its own markup is missing.
    .filter(({ line }) => !/nativeConfirm\(|nativePrompt\(/.test(line))
    .map(({ line, index }) => `${index + 1}: ${line.trim().slice(0, 100)}`);
assert.deepEqual(native, [], 'No native confirm()/prompt() calls');

const toast = source.slice(source.indexOf('function showToast('), source.indexOf('function showBackgroundImportNotice('));
assert.ok(toast.length > 0, 'showToast exists');
assert.match(toast, /aria-live/, 'toast region is a live region');
assert.match(toast, /'alert' : 'status'/, 'errors are alerts, other toasts are status messages');
assert.match(toast, /ot-toast-close/, 'toasts can be dismissed');
assert.doesNotMatch(source, /toast\.className = 'fixed bottom-4/, 'import notice uses the toast component');
assert.doesNotMatch(source, /tip\.style\.cssText = 'position:fixed/, 'storage notice uses the toast component');

console.log('page-dialogs: ok');
