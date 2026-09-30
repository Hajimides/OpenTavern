// Self-contained so both the browser regression and UI baseline can run it via page.evaluate.
export function auditMobileLayout() {
    if (innerWidth > 767) return [];
    const issues = [];
    const visible = (el) => el && el.getClientRects().length && !el.closest('.hidden, [hidden]');
    const rect = (el) => el.getBoundingClientRect();
    const check = (ok, message) => { if (!ok) issues.push(message); };
    const inside = (el, parent) => {
        const a = rect(el), b = rect(parent);
        return a.left >= b.left - 1 && a.right <= b.right + 1 && a.top >= b.top - 1 && a.bottom <= b.bottom + 1;
    };
    const chat = document.getElementById('chatView');
    const settings = document.getElementById('settingsDialog');
    const sidebar = document.getElementById('sidebar');
    if (visible(chat) && !visible(settings) && !sidebar?.classList.contains('open')) {
        const header = document.getElementById('chatTopBar');
        const title = document.getElementById('chatTitle');
        const actions = header.querySelector('.topbar-actions');
        check(Math.abs(rect(header).height - 56) <= 2, `chat header height ${rect(header).height}, expected 56`);
        check(rect(title).right <= rect(actions).left - 3, 'chat title overlaps header actions');
        for (const id of ['chatMessageSearchBtn', 'favoritesManagerBtn', 'chatMoreBtn']) {
            const el = document.getElementById(id), r = rect(el);
            check(Math.abs(r.width - 32) <= 1 && Math.abs(r.height - 32) <= 1, `${id} ${r.width}x${r.height}, expected 32x32`);
            check(inside(el, header), `${id} is clipped by header`);
        }
        const messages = document.getElementById('messagesContainer');
        for (const row of messages.querySelectorAll('.msg-actions')) {
            const buttons = Array.from(row.querySelectorAll('button'));
            if (innerWidth >= 375 && buttons.length <= 9 && !row.querySelector('.msg-swipe-note')) {
                check(rect(row).height <= 31, `standard message actions wrap (${rect(row).height}px)`);
            }
            check(rect(row).right <= rect(messages).right + 1, 'message actions overflow horizontally');
            for (const button of buttons) check(inside(button, row), 'message action is clipped by its row');
        }
        const composer = chat.querySelector('.ot-composer');
        const shell = document.getElementById('main-layout');
        for (const id of ['composerPlusBtn', 'messageInput', 'sendBtn']) {
            const el = document.getElementById(id);
            if (visible(el)) check(inside(el, composer) && inside(el, shell), `${id} is outside visible app shell`);
        }
        const hint = document.getElementById('apiSetupHint');
        if (visible(hint)) check(rect(document.getElementById('apiSetupBtn')).height === 32, 'API setup button must stay 32px high');
    }
    if (sidebar?.classList.contains('open') && !visible(settings)) {
        check(inside(document.getElementById('sidebarSettingsBtn'), sidebar), 'sidebar settings button is clipped');
        check(inside(document.getElementById('sidebarCloseBtn'), sidebar), 'sidebar close button is clipped');
        check(sidebar.scrollWidth <= sidebar.clientWidth + 1, 'sidebar overflows horizontally');
    }
    if (visible(settings)) {
        const shellHeight = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--app-height')) || innerHeight;
        const r = rect(settings);
        check(r.left >= 11 && r.right <= innerWidth - 11, 'settings lost horizontal margins');
        const shellTop = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--app-top')) || 0;
        check(r.top >= shellTop + 11 && r.bottom <= shellTop + shellHeight - 11, 'settings exceeds available viewport height');
        check(parseFloat(getComputedStyle(settings).borderRadius) >= 16, 'settings lost rounded corners');
        check(!/rgba\(/.test(getComputedStyle(settings).backgroundColor), 'settings background is translucent');
        const content = document.getElementById('settingsContent');
        check(rect(content).height > 0, 'settings body has no scrollable space');
        for (const id of ['settingsCloseBtn', 'settingsDoneBtn', 'settingsDiscardBtn']) {
            check(inside(document.getElementById(id), settings), `${id} is clipped by settings`);
        }
        for (const id of ['settingsDoneBtn', 'settingsDiscardBtn']) {
            check(Math.abs(rect(document.getElementById(id)).height - 36) <= 1, `${id} must stay 36px high`);
        }
    }
    return issues;
}
