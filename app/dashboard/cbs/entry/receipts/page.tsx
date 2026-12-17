import CbsWorkspace from '../../CbsWorkspace';

export default async function ReceiptsPage({ searchParams }: { searchParams: Promise<{ branch?: string }> }) {
    const { branch } = await searchParams;
    return <CbsWorkspace entryMode receiptPage="list" initialBranch={typeof branch === 'string' ? branch : ''} />;
}
