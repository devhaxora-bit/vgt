export type DocumentNumberField = 'next_suffix' | 'nextNo';

type PreviewState = {
    url: string | null;
    field: DocumentNumberField;
    suggestion: string;
    manual: string | null;
};

/** One preview per form; an old branch/request must never supply its number. */
export class DocumentNumberPreview {
    private state: PreviewState = { url: null, field: 'next_suffix', suggestion: '', manual: null };
    private listeners = new Set<() => void>();
    private controller: AbortController | null = null;
    private revision = 0;

    constructor(private readonly request: typeof fetch = fetch) {}

    getSnapshot = () => this.state;
    subscribe = (listener: () => void) => {
        this.listeners.add(listener);
        return () => { this.listeners.delete(listener); };
    };

    private publish(state: PreviewState) {
        this.state = state;
        this.listeners.forEach((listener) => listener());
    }

    stop = () => {
        this.revision++;
        this.controller?.abort();
        this.controller = null;
    };

    configure(url: string | null, field: DocumentNumberField) {
        this.stop();
        this.publish({ url, field, suggestion: '', manual: null });
    }

    setManual(value: string | null) {
        this.stop();
        const manual = value === '' ? null : value;
        this.publish({ ...this.state, manual, suggestion: manual === null ? '' : this.state.suggestion });
        if (manual === null) void this.refresh();
    }

    refresh = async () => {
        const { url, field, manual } = this.state;
        if (!url || manual !== null) return;
        this.stop();
        const revision = this.revision;
        const controller = new AbortController();
        this.controller = controller;
        try {
            const response = await this.request(url, { cache: 'no-store', signal: controller.signal });
            if (!response.ok) throw new Error('Number preview unavailable');
            const data = await response.json();
            if (revision !== this.revision || controller.signal.aborted) return;
            this.publish({ ...this.state, suggestion: String(data[field] ?? '') });
        } catch {
            if (revision !== this.revision || controller.signal.aborted) return;
            // Do not retain a previously fetched number after a failed refresh.
            // Automatic numbering is still assigned by the server when saving.
            this.publish({ ...this.state, suggestion: '' });
        }
    };
}
