import CbsWorkspace from './CbsWorkspace';

export default async function CbsPage({ searchParams }: { searchParams: Promise<{ branch?: string }> }) {
    const { branch } = await searchParams;
    return <CbsWorkspace initialBranch={typeof branch === 'string' ? branch : ''} />;
}
