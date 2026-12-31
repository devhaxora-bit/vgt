'use client';

import React from 'react';
import { cn } from '@/lib/utils';
import { TableCell, TableRow } from '@/components/ui/table';

type LoaderSize = 'sm' | 'md' | 'lg';

const SIZE_CLASSES: Record<LoaderSize, { ring: string; dot: string; text: string }> = {
    sm: {
        ring: 'h-4 w-4 border-2',
        dot: 'h-1.5 w-1.5',
        text: 'text-xs',
    },
    md: {
        ring: 'h-7 w-7 border-[2.5px]',
        dot: 'h-2 w-2',
        text: 'text-xs',
    },
    lg: {
        ring: 'h-10 w-10 border-[3px]',
        dot: 'h-2.5 w-2.5',
        text: 'text-sm',
    },
};

export function DataLoader({
    label = 'Loading…',
    size = 'md',
    inline = false,
    className,
}: {
    label?: string;
    size?: LoaderSize;
    inline?: boolean;
    className?: string;
}) {
    const styles = SIZE_CLASSES[size];

    return (
        <div
            role="status"
            aria-live="polite"
            className={cn(
                'flex items-center justify-center',
                inline ? 'flex-row gap-2' : 'flex-col gap-2.5 py-2',
                className,
            )}
        >
            <span className="relative inline-flex items-center justify-center shrink-0">
                <span
                    className={cn(
                        'rounded-full border-primary/15 border-t-primary border-r-primary/40 animate-spin',
                        styles.ring,
                    )}
                />
                <span
                    className={cn(
                        'absolute rounded-full bg-primary/80 animate-pulse',
                        styles.dot,
                    )}
                />
            </span>
            {label ? (
                <span className={cn('font-medium text-muted-foreground tracking-tight', styles.text)}>
                    {label}
                </span>
            ) : null}
        </div>
    );
}

export function PageLoader({
    label = 'Loading…',
    className,
}: {
    label?: string;
    className?: string;
}) {
    return (
        <div className={cn('flex min-h-[240px] w-full items-center justify-center p-6', className)}>
            <DataLoader size="lg" label={label} />
        </div>
    );
}

export function TableLoader({
    colSpan,
    label = 'Loading…',
    className,
}: {
    colSpan: number;
    label?: string;
    className?: string;
}) {
    return (
        <TableRow className="hover:bg-transparent">
            <TableCell colSpan={colSpan} className={cn('h-32 text-center', className)}>
                <DataLoader size="md" label={label} />
            </TableCell>
        </TableRow>
    );
}
