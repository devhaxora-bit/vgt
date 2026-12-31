import assert from 'node:assert/strict';
import test from 'node:test';
import { DocumentNumberPreview } from '../../lib/documentNumberPreview';

function requests() {
    const pending: Array<{ url: string; options?: RequestInit; resolve: (response: Response) => void; reject: (error: Error) => void }> = [];
    const request = ((url: string, options?: RequestInit) => new Promise<Response>((resolve, reject) => {
        pending.push({ url, options, resolve, reject });
    })) as typeof fetch;
    return { pending, preview: new DocumentNumberPreview(request) };
}
const response = (field: string, value: string) => new Response(JSON.stringify({ [field]: value }));

test('branch switch clears a number immediately and ignores a late old response', async () => {
    const { pending, preview } = requests();
    preview.configure('/next?branch=A', 'nextNo');
    const old = preview.refresh();
    preview.configure('/next?branch=B', 'nextNo');
    assert.equal(preview.getSnapshot().suggestion, '');
    const fresh = preview.refresh();
    pending[1].resolve(response('nextNo', '200'));
    await fresh;
    // Simulate a transport which completes even after AbortController.abort().
    pending[0].resolve(response('nextNo', '100'));
    await old;
    assert.equal(preview.getSnapshot().suggestion, '200');
    assert.equal(preview.getSnapshot().url, '/next?branch=B');
    assert.equal(pending[0].options?.signal?.aborted, true);
    assert.equal(pending[1].options?.cache, 'no-store');
});

test('changing party or financial year clears manual input', () => {
    const { preview } = requests();
    preview.configure('/bill/party-A?prefix=26-27', 'next_suffix');
    preview.setManual('99');
    preview.configure('/bill/party-B?prefix=26-27', 'next_suffix');
    assert.equal(preview.getSnapshot().manual, null);
    preview.setManual('100');
    preview.configure('/bill/party-B?prefix=27-28', 'next_suffix');
    assert.equal(preview.getSnapshot().manual, null);
    assert.equal(preview.getSnapshot().suggestion, '');
});

test('multiple refreshes never let an older response overwrite the latest number', async () => {
    const { preview, pending } = requests();
    preview.configure('/bill/next', 'next_suffix');
    const first = preview.refresh();
    const second = preview.refresh();
    pending[1].resolve(response('next_suffix', '106'));
    await second;
    pending[0].resolve(response('next_suffix', '101'));
    await first;
    assert.equal(preview.getSnapshot().suggestion, '106');
});

test('manual input is preserved against delayed preview and notification refresh', async () => {
    const { preview, pending } = requests();
    preview.configure('/bill/next', 'next_suffix');
    const inflight = preview.refresh();
    preview.setManual('999');
    pending[0].resolve(response('next_suffix', '101'));
    await inflight;
    await preview.refresh();
    assert.equal(preview.getSnapshot().manual, '999');
    assert.equal(pending.length, 1);
});

test('clearing manual input restores automatic numbering and fetches fresh preview', async () => {
    const { preview, pending } = requests();
    preview.configure('/bill/next', 'next_suffix');
    preview.setManual('999');
    preview.setManual('');
    assert.equal(preview.getSnapshot().manual, null);
    assert.equal(pending.length, 1);
    pending[0].resolve(response('next_suffix', '107'));
    // Await the response.json() continuation started by setManual().
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(preview.getSnapshot().suggestion, '107');
});

test('failed refresh clears a stale suggestion without disabling automatic save', async () => {
    const { preview, pending } = requests();
    preview.configure('/bill/next', 'next_suffix');
    const first = preview.refresh();
    pending[0].resolve(response('next_suffix', '101'));
    await first;
    const second = preview.refresh();
    pending[1].resolve(new Response('unavailable', { status: 503 }));
    await second;
    assert.equal(preview.getSnapshot().suggestion, '');
    assert.equal(preview.getSnapshot().manual, null);
});

test('closing a form cancels in-flight requests and reopening uses a fresh number', async () => {
    const { preview, pending } = requests();
    preview.configure('/bill/next', 'next_suffix');
    const old = preview.refresh();
    preview.stop();
    preview.configure(null, 'next_suffix');
    pending[0].resolve(response('next_suffix', '101'));
    await old;
    assert.equal(preview.getSnapshot().suggestion, '');
    preview.configure('/bill/next', 'next_suffix');
    const next = preview.refresh();
    pending[1].resolve(response('next_suffix', '106'));
    await next;
    assert.equal(preview.getSnapshot().suggestion, '106');
});

test('saving a document notifies this tab and broadcasts an invalidation token', async () => {
    const { notifyDocumentNumberChange, DOCUMENT_NUMBER_EVENT, DOCUMENT_NUMBER_STORAGE_KEY } = await import('../../lib/documentNumberEvents');
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
    const events = new EventTarget();
    const writes: Array<[string, string]> = [];
    let notified = 0;
    events.addEventListener(DOCUMENT_NUMBER_EVENT, () => notified++);
    Object.defineProperty(globalThis, 'window', { configurable: true, value: {
        dispatchEvent: events.dispatchEvent.bind(events),
        localStorage: { setItem: (key: string, value: string) => writes.push([key, value]) },
    } });
    try {
        notifyDocumentNumberChange();
        assert.equal(notified, 1);
        assert.equal(writes[0][0], DOCUMENT_NUMBER_STORAGE_KEY);
        assert.match(writes[0][1], /^\d+-[\d.]+$/);
    } finally {
        if (previous) Object.defineProperty(globalThis, 'window', previous);
        else Reflect.deleteProperty(globalThis, 'window');
    }
});

test('blocked browser storage does not prevent same-tab invalidation', async () => {
    const { notifyDocumentNumberChange, DOCUMENT_NUMBER_EVENT } = await import('../../lib/documentNumberEvents');
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
    const events = new EventTarget();
    let notified = 0;
    events.addEventListener(DOCUMENT_NUMBER_EVENT, () => notified++);
    Object.defineProperty(globalThis, 'window', { configurable: true, value: {
        dispatchEvent: events.dispatchEvent.bind(events),
        localStorage: { setItem: () => { throw new Error('Storage blocked'); } },
    } });
    try {
        assert.doesNotThrow(notifyDocumentNumberChange);
        assert.equal(notified, 1);
    } finally {
        if (previous) Object.defineProperty(globalThis, 'window', previous);
        else Reflect.deleteProperty(globalThis, 'window');
    }
});
