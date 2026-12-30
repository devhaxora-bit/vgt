import { NextRequest } from 'next/server';
import { requireAuthz, requireBrokerBranchAccess } from '@/lib/server/requireAuthz';
import { previewBillReference } from '@/lib/server/previewBillReference';

export async function GET(request: NextRequest, { params }: { params: Promise<{ brokerId: string }> }) {
    const auth = await requireAuthz({ adminOnly: true });
    if (!auth.ok) return auth.response;
    const { brokerId } = await params;
    const access = await requireBrokerBranchAccess(auth, brokerId);
    if (!access.ok) return access.response;
    return previewBillReference(auth.supabase, request.nextUrl.searchParams);
}
