import { NextRequest } from 'next/server';
import { requireAuthz, requirePartyBranchAccess } from '@/lib/server/requireAuthz';
import { previewBillReference } from '@/lib/server/previewBillReference';

export async function GET(request: NextRequest, { params }: { params: Promise<{ partyId: string }> }) {
    const auth = await requireAuthz({ adminOnly: true });
    if (!auth.ok) return auth.response;
    const { partyId } = await params;
    const access = await requirePartyBranchAccess(auth, partyId);
    if (!access.ok) return access.response;
    return previewBillReference(auth.supabase, request.nextUrl.searchParams);
}
