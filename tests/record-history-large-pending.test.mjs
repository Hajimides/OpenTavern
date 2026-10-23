import assert from 'node:assert/strict';
import { RecordValue } from '../src/record-value.mjs';
import { normalizeRecordMessageHistory } from '../src/record-message-history.mjs';
// Larger than the engine's apply/spread argument limit: recovery must concatenate
// references, not call splice with every pending message as a separate argument.
const count = 140000;
const conv = RecordValue.value({ messages: [{ id: 'tail', role: 'system' }],
    _pendingResponseRegeneration: { insertIndex: 0, messages: Array.from({ length: count }, (_, n) => ({ id: 'p-' + n, role: 'system' })) } });
let ticks = 0;
const heartbeat = setInterval(() => { ticks++; }, 1);
try {
    await normalizeRecordMessageHistory(conv);
    const messages = await (await conv.get('messages')).items();
    assert.equal(messages.length, count + 1);
    assert.equal(await (await messages[0].get('id')).native(), 'p-0');
    assert.equal(await (await messages[count - 1].get('id')).native(), 'p-139999');
    assert.equal(await (await messages[count].get('id')).native(), 'tail');
    assert.equal(await conv.has('_pendingResponseRegeneration'), false);
    assert.ok(ticks > 1, 'normalization did not release the event loop');
    console.log('Record history: 140000 pending messages recovered in order without argument overflow; event-loop heartbeat ran', ticks);
} finally { clearInterval(heartbeat); }
