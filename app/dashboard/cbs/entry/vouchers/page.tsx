import { Suspense } from 'react';
import CbsWorkspace from '../../CbsWorkspace';

export default function VoucherEntryPage() {
    return <Suspense fallback={<p className="p-4 text-sm text-muted-foreground">Loading CBS…</p>}><CbsWorkspace entryMode voucherPage /></Suspense>;
}
