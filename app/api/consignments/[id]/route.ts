import { NextRequest, NextResponse } from "next/server";

import { resolveBillingPartyId } from "@/lib/server/resolveBillingParty";
import { requireAuthz, requirePartyBranchAccess } from "@/lib/server/requireAuthz";

const parseNumber = (value: unknown, fallback = 0) => {
    if (value === null || value === undefined || value === "") return fallback;
    const parsed = Number(value);
    return Number.isNaN(parsed) ? fallback : parsed;
};

const parseInteger = (value: unknown, fallback = 0) => {
    if (value === null || value === undefined || value === "") return fallback;
    const parsed = parseInt(String(value), 10);
    return Number.isNaN(parsed) ? fallback : parsed;
};

const normalizeDate = (value: unknown) => {
    const normalized = String(value ?? "").trim();
    return normalized || null;
};

export async function GET(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const auth = await requireAuthz();
        if (!auth.ok) return auth.response;

        const { id } = await params;
        const { data, error } = await auth.supabase
            .from("consignments")
            .select("*")
            .eq("id", id)
            .single();

        if (error) {
            return NextResponse.json({ error: error.message }, { status: 404 });
        }

        const forbidden = auth.forbidIfForeignBranch(data.booking_branch);
        if (forbidden) return forbidden;

        // Check if this CN has child CNs
        const { count } = await auth.supabase
            .from("consignments")
            .select("*", { count: "exact", head: true })
            .eq("parent_cn_id", id);

        const responseData = {
            ...data,
            has_children: count ? count > 0 : false,
            child_count: count || 0
        };

        return NextResponse.json(responseData);
    } catch (error) {
        console.error("Failed to fetch consignment:", error);
        return NextResponse.json({ error: "Internal server error" }, { status: 500 });
    }
}

export async function PATCH(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const auth = await requireAuthz({ adminOnly: true });
        if (!auth.ok) return auth.response;

        const supabase = auth.supabase;
        const { id } = await params;

        const { data: existing, error: existingError } = await supabase
            .from("consignments")
            .select("id, booking_branch, cn_no, cancel_cn, billing_party_id")
            .eq("id", id)
            .single();

        if (existingError || !existing) {
            return NextResponse.json({ error: "Consignment not found" }, { status: 404 });
        }

        const forbiddenExisting = auth.forbidIfForeignBranch(existing.booking_branch);
        if (forbiddenExisting) return forbiddenExisting;

        const body = await request.json();

        if (body.force_move_bill_to_new_party && !body.bill_id_to_move) {
            return NextResponse.json({ error: 'Select the bill to move.' }, { status: 400 });
        }

        // ── Resolve new billing party ID early (needed for change detection) ─
        const { billingPartyId: newBillingPartyId, error: billingPartyError } = await resolveBillingPartyId(supabase, body);
        if (billingPartyError) {
            return NextResponse.json({ error: billingPartyError }, { status: 400 });
        }
        const isBillingPartyChanging =
            String(newBillingPartyId ?? '') !== String(existing.billing_party_id ?? '');

        // Helper: fetch active bills covering this CN and return 409 if any found
        const checkAndReturnBillConflict = async (reason: 'cancel' | 'reassign') => {
            const { data: coveringBills, error: billCheckError } = await supabase.rpc(
                'find_active_bills_covering_cns',
                { p_cn_nos: [String(existing.cn_no)], p_exclude_billing_record_id: null },
            );
            if (billCheckError) {
                return NextResponse.json({ error: 'Failed to verify active bill coverage. Please retry.' }, { status: 503 });
            }
            if (!coveringBills || coveringBills.length === 0) return null;
            const billList = (coveringBills as Array<{ id: string; bill_ref_no: string | null; covered_cn_nos: string[] | null }>)
                .map((b) => ({
                    id: b.id,
                    bill_ref_no: b.bill_ref_no || null,
                    // how many CNs are in this bill — if exactly 1, the whole bill can be moved
                    cn_count: Array.isArray(b.covered_cn_nos) ? b.covered_cn_nos.length : 0,
                }));
            return NextResponse.json({
                error: 'CN_IN_ACTIVE_BILL',
                reason,
                message: reason === 'cancel'
                    ? `CN ${existing.cn_no} is covered by an active bill. Cancelling it will remove it from that bill.`
                    : `CN ${existing.cn_no} is covered by an active bill for the current billing party. Reassigning the billing party will remove it from that bill.`,
                bill_ref_no: billList[0].bill_ref_no,
                bill_id: billList[0].id,
                bills: billList,
            }, { status: 409 });
        };

        // ── Bill-coverage check when cancelling a CN ─────────────────────────
        const isCancelling = body.cancel_cn === true && !existing.cancel_cn;
        if (isCancelling && !body.force_remove_from_bills) {
            const conflict = await checkAndReturnBillConflict('cancel');
            if (conflict) return conflict;
        }

        // ── Bill-coverage check when reassigning billing party ────────────────
        if (isBillingPartyChanging && !body.force_remove_from_bills && !body.force_move_bill_to_new_party) {
            const conflict = await checkAndReturnBillConflict('reassign');
            if (conflict) return conflict;
        }
        // ─────────────────────────────────────────────────────────────────────

        if (auth.isBranchScoped) {
            body.booking_branch = auth.branchCode;
        } else if (body.booking_branch) {
            const forbiddenNew = auth.forbidIfForeignBranch(body.booking_branch);
            // full access users can change freely — only branch-scoped blocked above
            void forbiddenNew;
        }

        const requestedCnRaw = body.cn_no !== undefined ? body.cn_no : existing.cn_no;
        const parsedCnNo = parseInteger(requestedCnRaw, Number.NaN);
        if (!Number.isFinite(parsedCnNo)) {
            return NextResponse.json({ error: "CN number must be numeric." }, { status: 400 });
        }
        const canonicalCnNo = String(parsedCnNo);
        const existingParsedCnNo = parseInteger(existing.cn_no, Number.NaN);
        if (parsedCnNo !== existingParsedCnNo) {
            const { data: cnAlreadyUsed, error: cnExistsError } = await supabase.rpc(
                "live_consignment_cn_exists",
                { p_cn: parsedCnNo },
            );
            if (cnExistsError) {
                return NextResponse.json({ error: cnExistsError.message }, { status: 500 });
            }
            if (cnAlreadyUsed) {
                return NextResponse.json(
                    { error: `CN ${canonicalCnNo} is already used. Enter a different CN number.` },
                    { status: 409 },
                );
            }
        }

        const updateData: Record<string, unknown> = {
            cn_no: canonicalCnNo,
            bkg_date: normalizeDate(body.bkg_date),
            booking_branch: body.booking_branch,
            dest_branch: body.dest_branch,
            loading_point: body.loading_point,
            delivery_point: body.delivery_point,
            delivery_type: body.delivery_type,
            distance_km: parseInteger(body.distance_km),
            owner_risk: body.owner_risk ?? true,
            door_collection: body.door_collection ?? false,
            cancel_cn: body.cancel_cn ?? false,
            bkg_basis: body.bkg_basis,
            consignor_name: body.consignor_name,
            consignor_code: body.consignor_code,
            consignor_gst: body.consignor_gst,
            consignor_address: body.consignor_address,
            consignor_pincode: body.consignor_pincode,
            consignor_mobile: body.consignor_mobile,
            consignor_email: body.consignor_email,
            consignee_name: body.consignee_name,
            consignee_code: body.consignee_code,
            consignee_gst: body.consignee_gst,
            consignee_address: body.consignee_address,
            consignee_pincode: body.consignee_pincode,
            consignee_mobile: body.consignee_mobile,
            consignee_email: body.consignee_email,
            billing_party: body.billing_party,
            billing_party_code: body.billing_party_code,
            billing_party_gst: body.billing_party_gst,
            billing_party_address: body.billing_party_address,
            billing_branch: body.billing_branch,
            no_of_pkg: parseInteger(body.no_of_pkg),
            total_qty: parseInteger(body.total_qty),
            is_loose: body.is_loose ?? false,
            packages: body.packages || [],
            goods_value: parseNumber(body.goods_value),
            hsn_desc: body.hsn_desc,
            goods_desc: body.goods_desc,
            actual_weight: parseNumber(body.actual_weight),
            charged_weight: parseNumber(body.charged_weight),
            load_unit: body.load_unit || "KG",
            dimension_l: parseNumber(body.dimension_l),
            dimension_w: parseNumber(body.dimension_w),
            dimension_h: parseNumber(body.dimension_h),
            volume: parseNumber(body.volume),
            private_mark: body.private_mark,
            freight_pending: body.freight_pending ?? false,
            freight_rate: parseNumber(body.freight_rate),
            basic_freight: parseNumber(body.basic_freight),
            unload_charges: parseNumber(body.unload_charges),
            retention_charges: parseNumber(body.retention_charges),
            extra_km_charges: parseNumber(body.extra_km_charges),
            mhc_charges: parseNumber(body.mhc_charges),
            door_coll_charges: parseNumber(body.door_coll_charges),
            door_del_charges: parseNumber(body.door_del_charges),
            traffic_challan_charges: parseNumber(body.traffic_challan_charges),
            other_charges: parseNumber(body.other_charges),
            total_freight: parseNumber(body.total_freight),
            advance_amount: parseNumber(body.advance_amount),
            balance_amount: parseNumber(body.balance_amount),
            invoice_no: body.invoice_no,
            invoice_date: normalizeDate(body.invoice_date),
            invoice_amount: parseNumber(body.invoice_amount),
            invoices: Array.isArray(body.invoices) ? body.invoices : [],
            eway_bill: body.eway_bill,
            eway_from_date: normalizeDate(body.eway_from_date),
            eway_to_date: normalizeDate(body.eway_to_date),
            insurance_company: body.insurance_company,
            policy_no: body.policy_no,
            policy_date: normalizeDate(body.policy_date),
            policy_amount: parseNumber(body.policy_amount),
            po_no: body.po_no,
            po_date: normalizeDate(body.po_date),
            stf_no: body.stf_no,
            stf_date: normalizeDate(body.stf_date),
            stf_valid_upto: normalizeDate(body.stf_valid_upto),
            business_type: body.business_type || "REGULAR",
            transport_mode: body.transport_mode || "BY ROAD",
            doc_prepared_by: body.doc_prepared_by,
            vehicle_no: body.vehicle_no,
            remarks: body.remarks,
            amount_in_words: body.amount_in_words,

            // Parent-child freight include
            parent_cn_id: body.parent_cn_id || null,
            freight_included: body.freight_included ?? false,
        };

        updateData.billing_party_id = newBillingPartyId;

        if (newBillingPartyId && isBillingPartyChanging) {
            const partyAccess = await requirePartyBranchAccess(auth, newBillingPartyId);
            if (!partyAccess.ok) return partyAccess.response;
        }

        // CN edits and their bill changes must commit or roll back together.
        const { data, error } = await supabase.rpc('update_consignment_with_billing', {
            p_consignment_id: id,
            p_patch: updateData,
            p_remove_from_bills: body.force_remove_from_bills === true,
            p_move_bill_id: body.force_move_bill_to_new_party ? body.bill_id_to_move || null : null,
        });

        if (error) {
            const status = error.code === 'P0409' ? 409
                : error.code === '42501' ? 403 : 400;
            return NextResponse.json({ error: error.message }, { status });
        }

        return NextResponse.json(data);
    } catch (error) {
        console.error("Failed to update consignment:", error);
        return NextResponse.json({ error: "Internal server error" }, { status: 500 });
    }
}
