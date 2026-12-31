import CbsWorkspace from '../../CbsWorkspace';

export default async function OnAccountPage({
    searchParams,
}: {
    searchParams: Promise<{ branch?: string; query?: string }>;
}) {
    const { branch, query } = await searchParams;
    return (
        <CbsWorkspace
            entryMode
            onAccount
            onAccountQuery={query === '1'}
            initialBranch={typeof branch === 'string' ? branch : ''}
        />
    );
}
