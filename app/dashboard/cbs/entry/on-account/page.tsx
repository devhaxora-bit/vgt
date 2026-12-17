import CbsWorkspace from '../../CbsWorkspace';

export default async function OnAccountPage({searchParams}: {searchParams: Promise<{branch?: string}>}) {
    const {branch} = await searchParams;
    return <CbsWorkspace entryMode onAccount initialBranch={typeof branch === 'string' ? branch : ''} />;
}
