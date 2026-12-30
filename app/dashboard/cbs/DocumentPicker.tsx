'use client';
import { useEffect, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { formatMoney } from '@/lib/money';
import type { CbsEntryInput } from '@/lib/schemas/cbs.schema';

export type Source = {
    displayName?: string;
    id: string;
    type: NonNullable<CbsEntryInput['source_type']>;
    ref: string;
    label: string;
    amount: number;
    details: string;
    payment_mode?: string;
    bank_name?: string;
    bank_reference?: string;
};
export const sourceLabels = {
    CN: 'CN',
    BILL: 'CN bill',
    BROKER_BILL: 'Challan bill',
    CHALLAN: 'Challan',
    PARTY_RECEIPT: 'Party receipt',
    LORRY_PAYMENT: 'Lorry hire voucher',
    BROKER_PAYMENT: 'Broker payment voucher',
};
export function DocumentPicker({
    type,
    branch,
    selected,
    onClear,
    onSelect,
}: {
    type: Source['type'];
    branch: string;
    selected: string;
    onClear: () => void;
    onSelect: (source: Source) => void;
}) {
    const [expanded, setExpanded] = useState(false);
    const [query, setQuery] = useState('');
    const [offset, setOffset] = useState(0);
    const [items, setItems] = useState<Source[]>([]);
    const [more, setMore] = useState(false);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const [active, setActive] = useState(-1);
    const list = useRef<HTMLDivElement>(null);
    const label = sourceLabels[type];
    const show = (text: string) => {
        setExpanded(true);
        setQuery(text);
        setOffset(0);
        setActive(-1);
        setItems([]);
        setMore(false);
        setLoading(true);
        setError('');
    };
    useEffect(() => {
        if (!expanded) return;
        const controller = new AbortController();
        const timer = window.setTimeout(
            async () => {
                try {
                    const params = new URLSearchParams({ branch, type, search: query, offset: String(offset) });
                    const response = await fetch('/api/cbs/sources?' + params, {
                        signal: controller.signal,
                        cache: 'no-store',
                    });
                    const result = await response.json();
                    if (!response.ok) throw new Error(result.error || 'Search failed');
                    if (controller.signal.aborted) return;
                    setItems((old) => (offset ? [...old, ...result.items] : result.items));
                    setMore(result.more);
                } catch (cause) {
                    if (!controller.signal.aborted)
                        setError(cause instanceof Error ? cause.message : 'Search failed');
                } finally {
                    if (!controller.signal.aborted) setLoading(false);
                }
            },
            query && !offset ? 200 : 0,
        );
        return () => {
            window.clearTimeout(timer);
            controller.abort();
        };
    }, [expanded, branch, type, query, offset]);
    useEffect(() => {
        if (active >= 0) list.current?.children[active]?.scrollIntoView({ block: 'nearest' });
    }, [active]);
    const choose = (item: Source) => {
        setExpanded(false);
        setQuery('');
        onSelect(item);
    };
    return (
        <div
            className="relative space-y-2"
            onBlur={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget)) setExpanded(false);
            }}
        >
            <Label htmlFor="cbs-find">Find {label}</Label>
            <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-2.5 size-4 text-muted-foreground" />
                <Input
                    id="cbs-find"
                    role="combobox"
                    autoComplete="off"
                    aria-autocomplete="list"
                    aria-expanded={expanded}
                    aria-controls="cbs-results"
                    aria-activedescendant={expanded && active >= 0 ? 'cbs-result-' + active : undefined}
                    className="pl-9"
                    placeholder="Search by number or name"
                    maxLength={200}
                    value={expanded ? query : selected || query}
                    onFocus={() => {
                        if (!expanded) show('');
                    }}
                    onClick={() => {
                        if (!expanded) show('');
                    }}
                    onChange={(e) => {
                        onClear();
                        show(e.target.value);
                    }}
                    onKeyDown={(e) => {
                        if (e.key === 'Escape' && expanded) {
                            e.preventDefault();
                            e.stopPropagation();
                            setExpanded(false);
                        } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                            e.preventDefault();
                            if (!expanded) show('');
                            else if (items.length)
                                setActive((i) =>
                                    e.key === 'ArrowDown' ? Math.min(items.length - 1, i + 1) : Math.max(0, i - 1),
                                );
                        } else if (e.key === 'Enter') {
                            e.preventDefault();
                            if (expanded && items[active]) choose(items[active]);
                            else if (expanded && items.length === 1) choose(items[0]);
                        }
                    }}
                />
            </div>
            {expanded && (
                <div className="absolute inset-x-0 top-full z-20 mt-1 max-h-56 overflow-y-auto overscroll-contain rounded-md border bg-popover text-popover-foreground shadow-md">
                    <div id="cbs-results" role="listbox" ref={list} aria-label={label}>
                        {items.map((item, index) => (
                            <button
                                key={item.id}
                                id={'cbs-result-' + index}
                                type="button"
                                role="option"
                                aria-selected={active === index}
                                tabIndex={-1}
                                onMouseDown={(e) => e.preventDefault()}
                                onClick={() => choose(item)}
                                className="flex w-full items-start justify-between gap-3 border-b px-3 py-2 text-left text-sm hover:bg-muted aria-selected:bg-muted"
                            >
                                <span className="min-w-0 break-words">
                                    <span className="font-medium">
                                        {type === 'CN' && item.displayName
                                            ? item.ref + ' · ' + item.displayName
                                            : item.label}
                                    </span>
                                    {type !== 'CN' && item.displayName && (
                                        <span className="block text-xs">{item.displayName}</span>
                                    )}
                                    <span className="block text-xs text-muted-foreground">{item.details}</span>
                                </span>
                                <span className="whitespace-nowrap font-medium tabular-nums">
                                    {'₹' + formatMoney(item.amount)}
                                </span>
                            </button>
                        ))}
                    </div>
                    {loading ? (
                        <p role="status" className="p-3 text-sm">
                            Searching…
                        </p>
                    ) : error ? (
                        <p role="alert" className="p-3 text-sm text-destructive">
                            {error}
                        </p>
                    ) : !items.length ? (
                        <p role="status" className="p-3 text-sm">
                            No matching records for {branch.trim()}.
                        </p>
                    ) : (
                        more && (
                            <Button
                                type="button"
                                variant="ghost"
                                className="w-full"
                                onMouseDown={(e) => e.preventDefault()}
                                onClick={() => {
                                    setLoading(true);
                                    setOffset(offset + 20);
                                }}
                            >
                                Show more
                            </Button>
                        )
                    )}
                </div>
            )}
        </div>
    );
}
