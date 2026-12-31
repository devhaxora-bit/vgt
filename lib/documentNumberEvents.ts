export const DOCUMENT_NUMBER_EVENT = 'vgt:document-number-changed';
export const DOCUMENT_NUMBER_STORAGE_KEY = 'vgt:document-number-revision';

/** Invalidate open previews in this tab and other tabs without storing bill data. */
export function notifyDocumentNumberChange() {
    window.dispatchEvent(new Event(DOCUMENT_NUMBER_EVENT));
    try {
        window.localStorage.setItem(DOCUMENT_NUMBER_STORAGE_KEY, `${Date.now()}-${Math.random()}`);
    } catch {
        // Focus/visibility refresh and polling still work when storage is blocked.
    }
}
