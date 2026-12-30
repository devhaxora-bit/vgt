import CbsWorkspace from '../../../CbsWorkspace';

export default async function NewReceiptPage({ searchParams }: { searchParams: Promise<{ branch?: string }> }) {
    const { branch } = await searchParams;
    return <CbsWorkspace entryMode receiptPage="new" initialBranch={typeof branch === 'string' ? branch : ''} />;
}
