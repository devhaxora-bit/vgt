'use client';

import { useEffect, useState } from 'react';

// Keep manual input separate so a delayed preview can never overwrite it.
export function useDocumentNumber(url: string | null, field: 'next_suffix' | 'nextNo') {
    const [suggestion, setSuggestion] = useState('');
    const [manual, setManual] = useState<string | null>(null);

    useEffect(() => {
        setSuggestion('');
        setManual(null);
    }, [url]);

    useEffect(() => {
        if (!url || manual !== null) return;
        let controller: AbortController | undefined;
        const refresh = async () => {
            if (document.hidden) return;
            controller?.abort();
            const request = new AbortController();
            controller = request;
            try {
                const res = await fetch(url, { cache: 'no-store', signal: request.signal });
                if (!res.ok) return;
                const data = await res.json();
                if (!request.signal.aborted) setSuggestion(String(data[field] ?? ''));
            } catch {
                // Save assigns the number even if the preview is unavailable.
            }
        };
        void refresh();
        window.addEventListener('focus', refresh);
        const timer = window.setInterval(refresh, 30000);
        return () => {
            controller?.abort();
            window.removeEventListener('focus', refresh);
            window.clearInterval(timer);
        };
    }, [url, field, manual]);

    return { value: manual ?? suggestion, automatic: manual === null, setManual };
}
