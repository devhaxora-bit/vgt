import { redirect } from 'next/navigation';
import CbsWorkspace from '../../CbsWorkspace';

export default async function ReceiptsPage({ searchParams }: { searchParams: Promise<{ branch?: string; query?: string }> }) {
    const { branch, query } = await searchParams;
    if (query === '1') return <CbsWorkspace entryMode receiptPage="list" initialBranch={typeof branch === 'string' ? branch : ''} />;
    redirect('/dashboard/cbs/entry/receipts/new' + (branch ? '?branch=' + encodeURIComponent(branch) : ''));
}
