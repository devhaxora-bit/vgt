'use client';

import { formatMoney } from '@/lib/money';

import React, { useRef } from 'react';
import Link from 'next/link';
import {
    X,
    User,
    Building,
    Package,
    Truck,
    Info,
    Calculator,
    Calendar as CalendarIcon,
    Hash,
    MapPin,
    FileText,
    Printer,
    Pencil
} from 'lucide-react';
import {
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    DialogDescription,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { formatLoadWeightDisplay, normalizeLoadUnit, resolveLoadWeight } from '@/lib/loadWeightDisplay';
import { loadPdfLogo, PDF_HEADER_TITLE_COLOR, PDF_LOGO_BOX_IMG_CSS, tintPdfLogoBackground, VGT_LOGO_PATH } from '@/lib/pdfLogo';
import { applyPdfWatermarks } from '@/lib/pdfWatermark';

interface ConsignmentDetailsDialogProps {
    isOpen: boolean;
    onClose: () => void;
    consignment: any;
    isAdmin?: boolean;
}

type CopyType = 'consigner' | 'consignee' | 'lorry' | 'office';

const COPY_CONFIG: Record<CopyType, { label: string; paperTint: string }> = {
    consigner: { label: 'CONSIGNOR COPY', paperTint: '#ffd9df' },
    consignee: { label: 'CONSIGNEE COPY', paperTint: '#ffffff' },
    lorry: { label: 'LORRY COPY', paperTint: '#fff6a6' },
    office: { label: 'OFFICE COPY', paperTint: '#cdefff' },
};

const BRANCH_MAP: Record<string, string> = {
    'MRG': 'MRG - VERNA GOA',
    'PNJ': 'PNJ - PANAJI',
    'PTLG': 'PTLG - PATALGANGA',
    'NSK': 'NSK - NASHIK',
    'JGN': 'JGN - JALGAON',
    'TPR': 'TPR - TIRUPUR',
};

const getFullBranchName = (code?: string) => {
    if (!code) return '---';
    const upperCode = code.toUpperCase();
    return BRANCH_MAP[upperCode] || upperCode;
};

export function ConsignmentDetailsDialog({ isOpen, onClose, consignment, isAdmin = false }: ConsignmentDetailsDialogProps) {
    const iframeRef = useRef<HTMLIFrameElement>(null);
    const [copyType, setCopyType] = React.useState<CopyType>('consignee');
    const [issuingOfficerName, setIssuingOfficerName] = React.useState('---');
    const [logoBase64, setLogoBase64] = React.useState<string | null>(null);
    const [fullConsignment, setFullConsignment] = React.useState<any>(consignment);
    const [isLoadingDetails, setIsLoadingDetails] = React.useState(false);

    React.useEffect(() => {
        let isMounted = true;

        const loadCurrentUser = async () => {
            try {
                const response = await fetch('/api/auth/me');
                if (!response.ok) return;
                const result = await response.json();
                const fullName = result?.data?.full_name;
                if (isMounted && fullName) {
                    setIssuingOfficerName(fullName);
                }
            } catch (error) {
                console.error('Failed to load issuing officer name:', error);
            }
        };

        const loadLogo = async () => {
            try {
                const logoDataUrl = await loadPdfLogo();
                if (isMounted) setLogoBase64(logoDataUrl);
            } catch (err) {
                console.error('Failed to load logo base64:', err);
            }
        };

        loadCurrentUser();
        loadLogo();

        return () => {
            isMounted = false;
        };
    }, []);

    React.useEffect(() => {
        let cancelled = false;
        setFullConsignment(consignment || null);

        const loadFull = async () => {
            if (!isOpen || !consignment?.id) return;
            setIsLoadingDetails(true);
            try {
                const res = await fetch(`/api/consignments/${consignment.id}`);
                if (!res.ok) return;
                const json = await res.json();
                const detail = json?.data && typeof json.data === 'object' ? json.data : json;
                if (!cancelled && detail && typeof detail === 'object' && !detail.error) {
                    setFullConsignment({ ...consignment, ...detail });
                }
            } catch (error) {
                console.error('Failed to load full consignment details:', error);
            } finally {
                if (!cancelled) setIsLoadingDetails(false);
            }
        };

        void loadFull();
        return () => {
            cancelled = true;
        };
    }, [isOpen, consignment]);

    if (!fullConsignment) return null;

    const c = fullConsignment;
    const invoiceRows: Array<{
        invoice_no: string;
        date: string;
        amount: number;
        eway_bill: string;
        eway_from_date?: string;
        eway_to_date?: string;
    }> = (() => {
        if (Array.isArray(c.invoices) && c.invoices.length > 0) {
            return c.invoices.map((inv: Record<string, unknown>) => ({
                invoice_no: String(inv.invoice_no || '---'),
                date: String(inv.invoice_date || inv.date || '---'),
                amount: Number(inv.invoice_amount ?? inv.amount ?? 0),
                eway_bill: String(inv.eway_bill || '---'),
                eway_from_date: inv.eway_from_date ? String(inv.eway_from_date) : undefined,
                eway_to_date: inv.eway_to_date ? String(inv.eway_to_date) : undefined,
            }));
        }
        if (Array.isArray(c.invoice_details?.invoices) && c.invoice_details.invoices.length > 0) {
            return c.invoice_details.invoices.map((inv: Record<string, unknown>) => ({
                invoice_no: String(inv.invoice_no || '---'),
                date: String(inv.date || inv.invoice_date || '---'),
                amount: Number(inv.amount ?? inv.invoice_amount ?? 0),
                eway_bill: String(inv.eway_bill || '---'),
                eway_from_date: inv.eway_from_date ? String(inv.eway_from_date) : undefined,
                eway_to_date: inv.eway_to_date ? String(inv.eway_to_date) : undefined,
            }));
        }
        if (c.invoice_no || c.invoice_amount || c.eway_bill) {
            return [{
                invoice_no: String(c.invoice_no || '---'),
                date: String(c.invoice_date || '---'),
                amount: Number(c.invoice_amount || 0),
                eway_bill: String(c.eway_bill || '---'),
                eway_from_date: c.eway_from_date ? String(c.eway_from_date) : undefined,
                eway_to_date: c.eway_to_date ? String(c.eway_to_date) : undefined,
            }];
        }
        return [];
    })();
    const consignor = {
        name: c.consignor_name || '---',
        code: c.consignor_code || '---',
        address: c.consignor_address || '---',
        gst: c.consignor_gst || '---',
        mobile: c.consignor_mobile || '---',
        email: c.consignor_email || '---',
        pincode: c.consignor_pincode || '',
    };
    const consignee = {
        name: c.consignee_name || '---',
        code: c.consignee_code || '---',
        address: c.consignee_address || '---',
        gst: c.consignee_gst || '---',
        mobile: c.consignee_mobile || '---',
        email: c.consignee_email || '---',
        pincode: c.consignee_pincode || '',
        state: '',
    };
    const billing = {
        billing_party: c.billing_party || '---',
        billing_party_gst: c.billing_party_gst || '---',
        address: c.billing_party_address || '---',
        party_code: c.billing_party_code || '---',
        bill_for_station: c.billing_branch || '---',
    };
    const freight = {
        rate: c.freight_rate || c.rate_kg || 0,
        basic_freight: c.basic_freight || 0,
        unloading: c.unload_charges || 0,
        retention: c.retention_charges || 0,
        extraKm: c.extra_km_charges || 0,
        loading: c.mhc_charges || 0,
        doorColl: c.door_coll_charges || 0,
        doorDel: c.door_del_charges || 0,
        trafficChallan: c.traffic_challan_charges || 0,
        other: c.other_charges || 0,
        total_freight: c.total_freight || 0,
        advance: c.advance_amount || 0,
        balance: c.balance_amount || 0,
        amount_in_words: c.amount_in_words || '',
    };
    const history = c.tracking_history || [];

    // Print/Download handler
    const handlePrint = async (type: CopyType, mode: 'print' | 'download' = 'print') => {
        const config = COPY_CONFIG[type];
        const formatDate = (dateValue: string | null | undefined) => {
            if (!dateValue) return '---';
            const parsed = new Date(dateValue);
            if (Number.isNaN(parsed.getTime())) return dateValue;
            const day = String(parsed.getDate()).padStart(2, '0');
            const month = String(parsed.getMonth() + 1).padStart(2, '0');
            const year = String(parsed.getFullYear());
            return `${day}/${month}/${year}`;
        };

        const toUpperValue = (value: unknown) => {
            const normalized = String(value ?? '').trim();
            return normalized ? normalized.toUpperCase() : '---';
        };

        const invoiceNo = invoiceRows[0]?.invoice_no || c.invoice_no || '---';
        const invoiceDate = formatDate(invoiceRows[0]?.date || c.invoice_date);
        const remarks = String(c.remarks || '').trim();
        const ewayNo = invoiceRows[0]?.eway_bill || c.eway_bill || '---';
        const ewayValidUpto = formatDate(invoiceRows[0]?.eway_to_date || c.eway_to_date || c.invoice_details?.eway_to_date);
        const cnDate = formatDate(c.bkg_date);
        const invoiceAmountValue = Number(invoiceRows[0]?.amount || c.invoice_amount || 0);
        const loadUnitDisplay = normalizeLoadUnit(c.load_unit || c.goods_details?.load_unit);
        const actualWeight = resolveLoadWeight(c.actual_weight, c.goods_details?.actual_weight);
        const chargedWeight = resolveLoadWeight(c.charged_weight, c.goods_details?.charged_weight);

        const packageText = c.is_loose ? 'LOOSE' : (c.no_of_pkg || c.package_details?.total_pkg || '---');
        let packageDetailsStr = '';
        const totalPackageNos = c.is_loose ? 'LOOSE' : (c.total_qty || c.package_details?.total_qty || c.no_of_pkg || c.package_details?.total_pkg || '---');
        if (Array.isArray(c.packages) && c.packages.length > 0) {
            packageDetailsStr = c.packages.map((p: any) => {
                const method = String(p.method || '').charAt(0).toUpperCase() + String(p.method || '').slice(1).toLowerCase();
                return `${method}`;
            }).join('<br/>');
        } else if (c.package_details?.packages && Array.isArray(c.package_details.packages) && c.package_details.packages.length > 0) {
            packageDetailsStr = c.package_details.packages.map((p: any) => {
                const method = String(p.method || '').charAt(0).toUpperCase() + String(p.method || '').slice(1).toLowerCase();
                return `${method}`;
            }).join('<br/>');
        }
        const packagesList = packageDetailsStr || packageText;

        const goodsDescription = c.hsn_desc || c.goods_details?.hsn_desc || '---';
        const invoiceDescription = c.goods_desc || c.goods_details?.goods_desc || '';
        const topayLabel = c.bkg_basis || 'TOPAY';
        const totalFreight = Number(freight.total_freight || c.total_freight || 0);
        const truckNo = c.vehicle_no || c.truck_no || '---';
        const issuingOffice = getFullBranchName(c.booking_branch || c.bkg_branch);
        const officerName = toUpperValue(issuingOfficerName);
        const rawLogoUrl = logoBase64 || `${window.location.origin}${VGT_LOGO_PATH}`;
        const logoUrl = await tintPdfLogoBackground(rawLogoUrl, config.paperTint);
        const consignorName = toUpperValue(consignor.name);
        const consignorAddress = toUpperValue(`${consignor.address}${consignor.pincode ? ', ' + consignor.pincode : ''}`);
        const consigneeName = toUpperValue(consignee.name);
        const consigneeAddress = toUpperValue(`${consignee.address}${consignee.pincode ? ', ' + consignee.pincode : ''}`);
        const consigneeLocation = toUpperValue(`${toUpperValue(c.delivery_point || getFullBranchName(c.dest_branch))} ${consignee.state || ''}`.trim());
        const normalizeName = (value: unknown) => String(value ?? '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
        const normalizeGst = (value: unknown) => String(value ?? '').trim().toUpperCase();
        const normalizedBillingParty = normalizeName(billing.billing_party);
        const normalizedBillingGst = normalizeGst(billing.billing_party_gst);
        const billedPartyType = normalizedBillingGst !== '' && normalizedBillingGst !== '---'
            ? (
                normalizedBillingGst === normalizeGst(consignor.gst)
                    ? 'consignor'
                    : normalizedBillingGst === normalizeGst(consignee.gst)
                        ? 'consignee'
                        : ''
            )
            : normalizedBillingParty !== ''
            ? (
                normalizedBillingParty === normalizeName(consignor.name)
                    ? 'consignor'
                    : normalizedBillingParty === normalizeName(consignee.name)
                        ? 'consignee'
                        : ''
            )
            : '';
        const isConsignorBilled = billedPartyType === 'consignor';
        const isConsigneeBilled = billedPartyType === 'consignee';
        const freightRateValue = Number(c.freight_rate || freight.rate || 0);
        const basicFreightValue = Number(c.basic_freight || freight.basic_freight || 0);
        const rateLabel = freightRateValue > 0 ? 'Per Tonne:' : 'Fixed:';
        const rateValue = freightRateValue > 0 ? freightRateValue.toFixed(2) : formatMoney(basicFreightValue);
        const html = `<!DOCTYPE html>
<html>
<head>
<title>${config.label} - ${c.cn_no}</title>
<style>
@page { size: A4 landscape; margin: 5mm; }
* { margin: 0; padding: 0; box-sizing: border-box; }
html, body { background: ${config.paperTint}; }
body { font-family: "Times New Roman", Georgia, serif; font-size: 11px; color: #111; }
.page { position: relative; background: ${config.paperTint}; width: 274mm; min-height: 189mm; margin: 0 auto; padding: 0 2.5mm 8mm 0; overflow: visible; border: 2.5px solid #1d2f7a; box-sizing: border-box; }
.row { display: flex; width: 100%; }
.box { border: 1px solid #1d2f7a; border-radius: 6px; padding: 4px 6px; background: ${config.paperTint}; }
.tiny { font-size: 11px; line-height: 1.25; }
.mini { font-size: 10px; line-height: 1.2; }
.lbl { font-size: 11px; font-weight: 700; color: ${PDF_HEADER_TITLE_COLOR}; }
.strong { font-weight: 700; color: #111; }
.val, .ink, .address-value { font-family: Arial, Helvetica, sans-serif; color: #111; font-weight: 700; letter-spacing: 0.2px; }
.head-blue { color: ${PDF_HEADER_TITLE_COLOR}; font-weight: 800; }
.lr-red { color: #cc1a1a; font-weight: 900; font-size: 23px; letter-spacing: 1px; }
.invoice-no-red { color: #cc1a1a; font-weight: 700; }
.line { border-bottom: 1px solid #1d2f7a; min-height: 24px; display: flex; align-items: center; }
.hdr { border-bottom: 2px solid #1d2f7a; padding: 8px 10px 28px; background: ${config.paperTint}; }
.logo-box { width: 120px; height: 60px; display:flex; align-items:center; justify-content:center; background:${config.paperTint}; }
.logo-box img { ${PDF_LOGO_BOX_IMG_CSS} }
.top-grid { display: grid; grid-template-columns: 1.22fr 1.1fr 1.02fr 0.72fr; gap: 6px; padding: 6px; border-bottom: 1px solid #1d2f7a; align-items: stretch; }
.top-grid > div { display: flex; flex-direction: column; gap: 6px; min-height: 100%; }
.top-grid > div > .box { flex: 1 0 auto; min-height: auto; }
.top-grid > .box { height: 100%; }
.top-grid > div:first-child > .box {
    display: flex;
    flex-direction: column;
    justify-content: center;
    gap: 8px;
    padding: 10px 12px;
    font-size: 14px;
    line-height: 1.45;
}
.top-grid > div:first-child > .box .lbl {
    font-size: 15px;
    margin-bottom: 2px;
}
.mid-grid { display:grid; grid-template-columns: 1.8fr 0.58fr 0.82fr; gap: 6px; padding: 6px; border-bottom:1px solid #1d2f7a; }
.right-stack > div { border-bottom: 1px solid #1d2f7a; padding: 4px 5px; min-height: 28px; }
.right-stack > div:last-child { border-bottom: none; }
.main-table-wrap { border: 1.5px solid #1d2f7a; margin: 0; background: ${config.paperTint}; }
.main-table { width:100%; border-collapse: separate; border-spacing: 0; background: ${config.paperTint}; }
.main-table th, .main-table td { border-right:1px solid #1d2f7a; border-bottom:1px solid #1d2f7a; background: ${config.paperTint}; }
.main-table th:last-child, .main-table td:last-child { border-right: none; }
.main-table tbody tr:last-child > td { border-bottom: none; }
.main-table td { padding: 4px 6px; vertical-align: top; }
.main-table thead th { background: ${config.paperTint}; color: ${PDF_HEADER_TITLE_COLOR}; font-size: 12px; font-weight: 700; text-align: center; vertical-align: middle; padding: 6px 6px 16px 6px; line-height: 1.1; }
.main-table thead .subhead-cell { font-size: 11px; height: 24px; padding: 0 4px; line-height: 24px; vertical-align: middle; box-sizing: border-box; }
.charges-list { font-size: 12px; line-height: 1.4; }
.charge-label { color: ${PDF_HEADER_TITLE_COLOR}; font-weight: 700; }
.charge-val { color: #111; font-weight: 700; }
.footer { display:flex; justify-content:space-between; padding:10px 12px; align-items:flex-end; }
.copy-title { text-align:center; font-size: 24px; font-weight: 800; color:#163082; letter-spacing: 1px; border-bottom: 1px solid #1d2f7a; padding: 0 0 6px; margin: -4px -6px 6px; }
.address-wrap { padding-top: 2px; }
.address-line { border-bottom: 1px solid #1d2f7a; min-height: 40px; padding: 5px 8px; display:flex; flex-direction:column; align-items:flex-start; justify-content:center; gap:3px; line-height: 1.12; overflow: visible; }
.address-line.tall { min-height: 50px; padding: 5px 8px 8px; justify-content:flex-start; line-height: 1.2; }
.address-label { font-size: 10px; color: ${PDF_HEADER_TITLE_COLOR}; margin: 0; font-weight: 700; }
.address-value { width:100%; font-size: 15px; font-weight: 700; letter-spacing: 0.1px; white-space: normal; overflow-wrap: anywhere; color: #111; }
.address-value.small { font-size: 11px; font-weight: 600; letter-spacing: 0; color: #111; }
.payable-cell { padding-bottom: 8px !important; min-height: 40px; }
.payable-line { display:flex; gap:8px; align-items:baseline; justify-content:flex-start; flex-wrap:nowrap; margin-top: 7px; }
.payable-option { display:inline-flex; align-items:baseline; gap:3px; font-size: 11px; line-height: 1; white-space: nowrap; }
.payable-box { display:inline-flex; width: 11px; height: 11px; border: 1px solid #1d2f7a; align-items:center; justify-content:center; font-size:8px; line-height:1; flex: 0 0 auto; position: relative; top: 10px; }
.payable-box.checked { border-color:#14803c; color:#14803c; font-weight:900; }
.payable-box.checked::before { content: "✓"; position: relative; top: -0.5px; }
.route-box .line { min-height: 54px; padding: 6px; font-size: 18px; font-weight: 700; align-items: center; }
.top-grid > div > .consignment-note-box { flex: 1 0 auto; min-height: 142px; }
.consignment-note-box { padding: 0; overflow: visible; }
.consignment-note-box .note-head { text-align:center; font-size: 15px; font-weight: 700; color:${PDF_HEADER_TITLE_COLOR}; padding: 4px 0; border-bottom: 1px solid #1d2f7a; }
.consignment-note-box .note-row { display:flex; align-items:flex-end; gap:8px; padding: 8px 8px 4px; min-height: 58px; }
.consignment-note-box .note-date { border-top: 1px dotted #1d2f7a; margin: 4px 8px 8px; padding-top: 6px; font-size: 16px; }
.top-label { font-size: 10px; color:${PDF_HEADER_TITLE_COLOR}; font-weight: 700; }
.amount-box { text-align:center; }
.amount-total { margin-top: 18px; font-weight: 700; }
.top-grid .right-stack .lbl { font-size: 8.5px; line-height: 1.05; }
.top-grid .right-stack .val { font-size: 9.5px; line-height: 1.1; color: #111; }
.eway-entry-box { margin-top: 4px; padding: 4px 6px; }
.eway-entry-box .val { font-size: 15px !important; }
.eway-valid { font-size: 15px !important; color: #111 !important; }
/* ARC-style faint name watermark — even overlay on consignee (white) copy only */
.name-wm {
    position: absolute;
    inset: 0;
    z-index: 20;
    pointer-events: none;
    overflow: hidden;
    color: ${PDF_HEADER_TITLE_COLOR};
    opacity: 0.07;
    font-family: Arial, Helvetica, sans-serif;
    font-size: 7.5px;
    font-weight: 700;
    letter-spacing: 0.6px;
    line-height: 1.45;
    text-transform: uppercase;
    white-space: nowrap;
}
.name-wm-line { display: block; width: 200%; margin: 0; padding: 0; }
</style>
</head>
<body>
<div class="page">
    ${type === 'consignee' ? (() => {
        const phrase = 'VISAKHA GOLDEN TRANSPORT ';
        const line = phrase.repeat(28);
        const lines = Array.from({ length: 100 }, () => `<div class="name-wm-line">${line}</div>`).join('');
        return `<div class="name-wm" aria-hidden="true">${lines}</div>`;
    })() : ''}
    <div class="hdr">
        <div class="row" style="gap:10px; align-items:center;">
            <div class="logo-box"><img src="${logoUrl}" alt="VGT Logo" /></div>
            <div style="flex:1; text-align:center;">
                <div class="head-blue" style="font-size:64px; line-height:1; margin-bottom:40px;">Visakha Golden Transport</div>
                <div class="strong" style="font-size:18px; margin-bottom:6px;">D.No. 8-19-58/A, Gopal Nagar, Near Bank Colony, Vizianagaram-535003 (A.P.)</div>
                <div style="font-size:16px;">Cell : 9392223404, Website : https://visakhagolden.com, Email : support@visakhagolden.com</div>
            </div>
        </div>
    </div>

    <div class="top-grid">
        <div>
            <div class="box tiny">
                <div class="lbl">SCHEDULE OF DEMURRAGE CHARGES</div>
                <div>Demurrage chargeable after .......... days from today @ Rs. .......... per day per Qtl / on weight charged.</div>
            </div>
            <div class="box tiny">
                <div class="lbl">NOTICE</div>
                <div>The consignment covered by this Lorry Receipt shall be stored at destination under the control of transporter. Delivery only on consignee bank instruction.</div>
            </div>
        </div>

        <div>
            <div class="box tiny">
                <div class="copy-title">${config.label}</div>
                <div class="lbl" style="text-align:center; font-size:19px;">AT/CARRIER'S RISK/OWNER'S RISK</div>
                <div class="lbl" style="text-align:center; font-size:22px;">INSURANCE</div>
                <div class="line" style="padding:2px 6px 6px; min-height:30px; align-items:flex-start; line-height:1.25;">The consignor has stated that he has not insured the consignment</div>
                <div class="line" style="padding:0 6px;">OR he has insured the consignment</div>
                <div class="line" style="padding:0 6px;">Company ..................... Policy No ............. Date .............</div>
                <div>Amount ..................... Risk .............</div>
            </div>
        </div>

        <div>
            <div class="box tiny">
                <div class="lbl" style="text-align:center;">CAUTION</div>
                <div>The consignment will not be detained/diverted/re-routed without Consignee Bank's written permission.</div>
                <div class="line">Address of Delivery office :</div>
                <div class="line">&nbsp;</div>
                <div class="line">&nbsp;</div>
            </div>

            <div class="box tiny consignment-note-box">
                <div class="note-head">CONSIGNMENT NOTE</div>
                <div class="note-row">
                    <span class="lbl" style="font-size:16px;">No.</span>
                    <span class="lr-red">${c.cn_no || '---'}</span>
                </div>
                <div class="note-date"><span class="lbl">Date</span>&nbsp;&nbsp;<span class="val ink" style="font-size:18px;">${cnDate}</span></div>
            </div>
        </div>

        <div class="box right-stack tiny">
            <div style="font-size:16px;"><span class="lbl" style="font-size:15px;">PAN NO : </span><span class="val" style="font-size:15px;">AAWFV7670H</span></div>
            <div style="font-size:16px;"><span class="lbl" style="font-size:15px;">GSTIN : </span><span class="val" style="font-size:15px;">37AAWFV7670H1Z8</span></div>
            <div style="font-size:16px;">
                <span class="lbl" style="font-size:15px;">E-Way Bill No. : </span>
                <div class="eway-entry-box">
                    <span class="val">${ewayNo}</span><br/>
                    <span class="lbl" style="font-size:15px;">valid upto : </span><span class="val eway-valid">${ewayValidUpto}</span>
                </div>
            </div>
            <div style="font-size:15px;"><span class="lbl" style="font-size:15px;">HSN Desc : </span><span class="val ink" style="font-size:15px;">${toUpperValue(goodsDescription)}</span></div>
            <div style="font-size:15px;"><span class="lbl" style="font-size:15px;">Vehicle No. : </span><span class="val ink" style="font-size:15px;">${toUpperValue(c.vehicle_no || truckNo)}</span></div>
        </div>
    </div>

    <div class="mid-grid">
        <div class="address-wrap">
            <div class="address-line">
                <span class="address-label">Consignor's Name & Address</span>
                <span class="address-value ink">${consignorName}</span>
            </div>
            <div class="address-line tall">
                <span class="address-value small ink">${consignorAddress}</span>
            </div>
            <div class="address-line">
                <span class="address-label">Consignee's Name & Address</span>
                <span class="address-value ink">${consigneeName}</span>
            </div>
            <div class="address-line tall">
                <span class="address-value small ink">${consigneeAddress}</span>
            </div>

        </div>

        <div class="box tiny route-box">
            <div class="lbl">From</div>
            <div class="line ink">${toUpperValue(c.loading_point || getFullBranchName(c.booking_branch || c.bkg_branch))}</div>
            <div class="lbl">To</div>
            <div class="line ink">${toUpperValue(c.delivery_point || getFullBranchName(c.dest_branch))}</div>
            <div style="margin-top:6px; text-align:center;">
                <span style="font-size:18px; font-weight:900; color:#cc1a1a; letter-spacing:1px;">${toUpperValue(topayLabel)}</span>
            </div>
        </div>

        <div class="box right-stack tiny">
            <div><span class="lbl">Address of issuing office or name and address of agenta</span><br/><span class="val ink">${toUpperValue(issuingOffice)}</span></div>
            <div><span class="lbl">GST No. of Consignor</span><br/><span class="val ink" style="font-size:18px;">${toUpperValue(consignor.gst || '---')}</span></div>
            <div><span class="lbl">GST No. of Consignee</span><br/><span class="val ink" style="font-size:18px;">${toUpperValue(consignee.gst || '---')}</span></div>
            <div class="payable-cell">
                <span class="lbl">GST payable by</span><br/>
                <div class="strong payable-line">
                    <span class="payable-option">
                        <span class="payable-box ${isConsignorBilled ? 'checked' : ''}"></span>
                        <span>Consignor</span>
                    </span>
                    <span class="payable-option">
                        <span class="payable-box ${isConsigneeBilled ? 'checked' : ''}"></span>
                        <span>Consignee</span>
                    </span>
                </div>
            </div>
        </div>
    </div>

    <div class="main-table-wrap">
    <table class="main-table">
        <thead>
            <tr>
                <th rowspan="2" style="width:11%;">Packages</th>
                <th rowspan="2" style="width:36%;">Description (Said to Contain)</th>
                <th colspan="2" style="width:16%;">Weight</th>
                <th rowspan="2" style="width:12%;">Rate</th>
                <th colspan="2" style="width:25%;">Amount to pay / paid</th>
            </tr>
            <tr>
                <th class="subhead-cell">Actual</th>
                <th class="subhead-cell">Charged</th>
                <th class="subhead-cell">Rs.</th>
                <th class="subhead-cell">P</th>
            </tr>
        </thead>
        <tbody>
            <tr style="height:162px;">
                <td class="val ink" style="font-size:16px; text-align:center; padding-top: 15px;">${packagesList}<br/><span style="display:block; margin-top:10px; font-size:15px;"><span class="lbl">Nos:</span> ${totalPackageNos}</span></td>
                <td>
                    ${invoiceDescription ? `<div class="val ink" style="font-size:17px; line-height:1.15; margin-bottom:8px;">${toUpperValue(invoiceDescription)}</div>` : ''}
                    <div style="margin-top:${invoiceDescription ? '8px' : '42px'}; font-size:16px;"><span class="lbl">Invoice No.</span> <span class="val ink invoice-no-red" style="font-size:15px;">${invoiceNo}</span></div>
                    <div style="margin-top:8px; font-size:16px;"><span class="lbl">Invoice Date .</span> <span class="val ink">${invoiceDate}</span></div>
                    ${remarks ? `<div style="margin-top:8px; font-size:16px;"><span class="lbl">Remarks .</span> <span class="val ink">${toUpperValue(remarks)}</span></div>` : ''}
                </td>
                <td class="val ink" style="text-align:center; font-size:20px;">${formatLoadWeightDisplay(actualWeight, loadUnitDisplay, 'cn')}</td>
                <td class="val ink" style="text-align:center; font-size:20px;">${formatLoadWeightDisplay(chargedWeight, loadUnitDisplay, 'cn')}</td>
                <td class="charges-list">
                    <span class="charge-label" style="font-size:16px;">${rateLabel}</span><br/>
                    <span class="charge-val" style="font-size:16px; display:block; margin-bottom:8px;">${rateValue}</span>
                    <span class="charge-label" style="font-size:16px;">Basic Freight</span><br/>
                    ${Number(c.unload_charges || 0) > 0 ? `<span class="charge-label" style="font-size:16px;">Unloading Ch.</span><br/>` : ''}
                    ${Number(c.retention_charges || 0) > 0 ? `<span class="charge-label" style="font-size:16px;">Detention Ch.</span><br/>` : ''}
                    ${Number(c.extra_km_charges || 0) > 0 ? `<span class="charge-label" style="font-size:16px;">Extra KM Ch.</span><br/>` : ''}
                    ${Number(c.mhc_charges || 0) > 0 ? `<span class="charge-label" style="font-size:16px;">Loading Ch.</span><br/>` : ''}
                    ${Number(c.door_coll_charges || 0) > 0 ? `<span class="charge-label" style="font-size:16px;">Door Coll. Ch.</span><br/>` : ''}
                    ${Number(c.door_del_charges || 0) > 0 ? `<span class="charge-label" style="font-size:16px;">Door Del. Ch.</span><br/>` : ''}
                    ${Number(c.traffic_challan_charges || 0) > 0 ? `<span class="charge-label" style="font-size:16px;">Traffic Challan Ch.</span><br/>` : ''}
                    ${Number(c.other_charges || 0) > 0 ? `<span class="charge-label" style="font-size:16px;">Other Ch. ${topayLabel}</span><br/>` : ''}
                    <br/><span class="charge-label" style="font-size:16px;">TOTAL</span>
                </td>
                <td class="charges-list amount-box">
                    <span style="display:block; height:42px;"></span>
                    <span class="charge-val" style="font-size:16px;">Rs. ${formatMoney(c.basic_freight)}</span><br/>
                    ${Number(c.unload_charges || 0) > 0 ? `<span class="charge-val" style="font-size:16px;">Rs. ${formatMoney(c.unload_charges)}</span><br/>` : ''}
                    ${Number(c.retention_charges || 0) > 0 ? `<span class="charge-val" style="font-size:16px;">Rs. ${formatMoney(c.retention_charges)}</span><br/>` : ''}
                    ${Number(c.extra_km_charges || 0) > 0 ? `<span class="charge-val" style="font-size:16px;">Rs. ${formatMoney(c.extra_km_charges)}</span><br/>` : ''}
                    ${Number(c.mhc_charges || 0) > 0 ? `<span class="charge-val" style="font-size:16px;">Rs. ${formatMoney(c.mhc_charges)}</span><br/>` : ''}
                    ${Number(c.door_coll_charges || 0) > 0 ? `<span class="charge-val" style="font-size:16px;">Rs. ${formatMoney(c.door_coll_charges)}</span><br/>` : ''}
                    ${Number(c.door_del_charges || 0) > 0 ? `<span class="charge-val" style="font-size:16px;">Rs. ${formatMoney(c.door_del_charges)}</span><br/>` : ''}
                    ${Number(c.traffic_challan_charges || 0) > 0 ? `<span class="charge-val" style="font-size:16px;">Rs. ${formatMoney(c.traffic_challan_charges)}</span><br/>` : ''}
                    ${Number(c.other_charges || 0) > 0 ? `<span class="charge-val" style="font-size:16px;">Rs. ${formatMoney(c.other_charges)}</span><br/>` : ''}
                    <br/><span class="charge-val amount-total" style="font-size:16px;">Rs. ${formatMoney(totalFreight)}</span>
                </td>
                <td class="charges-list amount-box">&nbsp;</td>
            </tr>
        </tbody>
    </table>
    </div>

    <div class="footer">
        <div style="font-size:19px; font-weight:700;"><span class="lbl" style="font-size:19px;">Value .</span> <span class="val ink">${formatMoney(invoiceAmountValue)}</span></div>
        <div style="font-size:19px; font-weight:700; margin-left:auto; text-align:right;">
            <div class="val ink" style="font-size:16px; margin-bottom:3px;">${officerName}</div>
            <div><span class="lbl" style="font-size:19px;">Signature of the Issuing Officer</span> .......................................</div>
        </div>
    </div>
</div>
</body>
</html>`;

        // Use hidden iframe to avoid screen blink
        const iframe = iframeRef.current;
        if (!iframe) return;
        const doc = iframe.contentDocument || iframe.contentWindow?.document;
        if (!doc) return;
        doc.open();
        doc.write(html);
        doc.close();

        await Promise.all(
            Array.from(doc.images).map((image) => {
                if (image.complete) {
                    return Promise.resolve();
                }
                return new Promise<void>((resolve) => {
                    image.onload = () => resolve();
                    image.onerror = () => resolve();
                });
            })
        );

        await new Promise((resolve) => setTimeout(resolve, 400));

        if (mode === 'print') {
            iframe.contentWindow?.focus();
            iframe.contentWindow?.print();
            return;
        }

        const page = doc.querySelector('.page') as HTMLElement | null;
        const tableWrap = doc.querySelector('.main-table-wrap') as HTMLElement | null;
        if (!page) return;

        const [{ default: html2canvas }, { jsPDF }] = await Promise.all([
            import('html2canvas'),
            import('jspdf'),
        ]);

        const canvas = await html2canvas(page, {
            scale: 3,
            useCORS: true,
            backgroundColor: config.paperTint,
            logging: false,
        });

        const imageData = canvas.toDataURL('image/png');
        const pdf = new jsPDF({
            orientation: 'landscape',
            unit: 'mm',
            format: 'a4',
            compress: true,
        });

        // Fill A4 landscape like previous CN PDFs (297×210 with ~5mm margin)
        const drawX = 5;
        const drawY = 5;
        const drawW = 287;
        const drawH = 200;
        pdf.addImage(imageData, 'PNG', drawX, drawY, drawW, drawH, undefined, 'FAST');

        await applyPdfWatermarks(pdf, {
            showCancel: Boolean(c.cancel_cn),
        });

        // Outer frame + table frame drawn last so edges stay visible
        pdf.setDrawColor(29, 47, 122);
        pdf.setLineWidth(0.55);
        pdf.rect(drawX + 0.3, drawY + 0.3, drawW - 0.6, drawH - 0.6);

        if (tableWrap) {
            const pageRect = page.getBoundingClientRect();
            const tableRect = tableWrap.getBoundingClientRect();
            const x = drawX + ((tableRect.left - pageRect.left) / pageRect.width) * drawW;
            const y = drawY + ((tableRect.top - pageRect.top) / pageRect.height) * drawH;
            const w = (tableRect.width / pageRect.width) * drawW;
            const h = (tableRect.height / pageRect.height) * drawH;
            pdf.setLineWidth(0.4);
            pdf.rect(x + 0.2, y + 0.2, Math.max(0, w - 0.4), Math.max(0, h - 0.4));
        }

        const safeCopyLabel = config.label.toLowerCase().replace(/\s+/g, '-');
        const safeCn = String(c.cn_no || 'cns').replace(/[^a-zA-Z0-9-_]/g, '');
        pdf.save(`${safeCn}-${safeCopyLabel}.pdf`);
    };

    return (
        <Dialog open={isOpen} onOpenChange={onClose}>
            <DialogContent className="max-w-[95vw] w-[95vw] h-[95vh] p-0 overflow-hidden border-none shadow-2xl flex flex-col sm:max-w-[95vw]">
                {/* Hidden iframe for printing */}
                <iframe
                    ref={iframeRef}
                    style={{
                        position: 'fixed',
                        left: '-10000px',
                        top: 0,
                        width: '1800px',
                        height: '1400px',
                        border: 'none',
                        opacity: 0,
                        pointerEvents: 'none',
                    }}
                />

                {/* Header */}
                <DialogHeader className="bg-primary px-6 py-4 flex-shrink-0 flex flex-row items-center justify-between space-y-0 text-white">
                    <div className="flex flex-col">
                        <div className="flex items-center gap-3">
                            <DialogTitle className="text-xl font-bold flex items-center gap-2">
                                <FileText className="h-5 w-5 opacity-80" />
                                <span className="opacity-70">CN No:</span>
                                <span className="tracking-wide">{c.cn_no}</span>
                            </DialogTitle>
                            <Badge className="bg-white/20 text-white border-white/20 hover:bg-white/30 text-[10px] uppercase tracking-wider px-2 py-0.5">
                                {c.bkg_basis}
                            </Badge>
                        </div>
                        <DialogDescription className="text-white/70 text-xs mt-1">
                            Booked on <span className="font-mono">{c.bkg_date}</span> at <span className="font-bold">{c.booking_branch}</span>
                        </DialogDescription>
                    </div>
                </DialogHeader>

                <div className="flex-1 overflow-y-auto bg-slate-50/50">
                    <div className="p-6 space-y-6">
                            {isLoadingDetails && (
                                <div className="text-xs text-muted-foreground">Loading full details…</div>
                            )}
                            <div className="space-y-6">
                                {/* General Section */}
                                <Card>
                                    <CardHeader className="py-3 px-4 bg-slate-50 border-b">
                                        <CardTitle className="text-xs font-bold text-muted-foreground uppercase flex items-center gap-2">
                                            <Info className="h-3.5 w-3.5" /> General Details
                                        </CardTitle>
                                    </CardHeader>
                                    <CardContent className="p-4 grid grid-cols-2 md:grid-cols-4 gap-4">
                                        <InfoItem label="Booking Branch" value={getFullBranchName(c.booking_branch)} />
                                        <InfoItem label="CN Date" value={c.bkg_date} />
                                        <InfoItem label="Destination" value={getFullBranchName(c.dest_branch)} />
                                        <InfoItem label="Delivery Type" value={c.delivery_type} />
                                        <InfoItem label="Vehicle No" value={c.vehicle_no} />
                                        <InfoItem label="Loading Point" value={c.loading_point} />
                                        <InfoItem label="Delivery Point" value={c.delivery_point} />
                                        <InfoItem label="Risk Type" value={c.owner_risk ? "OWNER RISK" : "CARRIER RISK"} />
                                        <InfoItem label="Door Collection" value={c.door_collection ? "YES" : "NO"} />
                                        <InfoItem label="Packages" value={`${c.no_of_pkg} PKGS`} />
                                        <InfoItem label="Total Qty" value={c.total_qty} />
                                        <InfoItem label="Weight" value={`${c.actual_weight} / ${c.charged_weight} ${c.load_unit || 'KG'}`} />
                                    </CardContent>
                                </Card>

                                {/* Entities Grid */}
                                <div className="grid md:grid-cols-2 gap-6">
                                    {/* Consignor */}
                                    <Card>
                                        <CardHeader className="py-3 px-4 bg-slate-50 border-b">
                                            <CardTitle className="text-xs font-bold text-muted-foreground uppercase flex items-center gap-2">
                                                <User className="h-3.5 w-3.5" /> Consignor Details
                                            </CardTitle>
                                        </CardHeader>
                                        <CardContent className="p-4 space-y-3">
                                            <div className="text-sm font-bold">{consignor.name}</div>
                                            <Separator />
                                            <div className="grid grid-cols-2 gap-3">
                                                <InfoItem label="Code" value={consignor.code} />
                                                <InfoItem label="GST" value={consignor.gst} />
                                                <InfoItem label="Mobile" value={consignor.mobile} />
                                                <InfoItem label="Email" value={consignor.email} />
                                            </div>
                                            <div className="bg-slate-50 p-2 rounded text-xs text-slate-600 border border-slate-100">
                                                {consignor.address}
                                            </div>
                                        </CardContent>
                                    </Card>

                                    {/* Consignee */}
                                    <Card>
                                        <CardHeader className="py-3 px-4 bg-slate-50 border-b">
                                            <CardTitle className="text-xs font-bold text-muted-foreground uppercase flex items-center gap-2">
                                                <User className="h-3.5 w-3.5" /> Consignee Details
                                            </CardTitle>
                                        </CardHeader>
                                        <CardContent className="p-4 space-y-3">
                                            <div className="text-sm font-bold">{consignee.name}</div>
                                            <Separator />
                                            <div className="grid grid-cols-2 gap-3">
                                                <InfoItem label="Code" value={consignee.code} />
                                                <InfoItem label="GST" value={consignee.gst} />
                                                <InfoItem label="Mobile" value={consignee.mobile} />
                                                <InfoItem label="Email" value={consignee.email} />
                                            </div>
                                            <div className="bg-slate-50 p-2 rounded text-xs text-slate-600 border border-slate-100">
                                                {consignee.address}
                                            </div>
                                        </CardContent>
                                    </Card>
                                </div>
                            </div>

                            <div className="space-y-6">
                                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                                    <Card className="h-full">
                                        <CardHeader className="py-3 px-4 bg-slate-50 border-b">
                                            <CardTitle className="text-xs font-bold text-muted-foreground uppercase flex items-center gap-2">
                                                <Package className="h-3.5 w-3.5" /> Package Details
                                            </CardTitle>
                                        </CardHeader>
                                        <CardContent className="p-4 space-y-4">
                                            <div className="flex justify-between text-xs py-1 border-b border-dashed">
                                                <span>Door Collection</span>
                                                <span className="font-mono">₹ {formatMoney(freight.doorColl)}</span>
                                            </div>
                                            <div className="flex justify-between text-xs py-1 border-b border-dashed">
                                                <span>Door Delivery</span>
                                                <span className="font-mono">₹ {formatMoney(freight.doorDel)}</span>
                                            </div>
                                            <div className="flex items-center justify-between bg-yellow-50 p-2 rounded border border-yellow-100">
                                                <span className="text-xs font-bold text-yellow-800 uppercase">Loose / Zero Pkg</span>
                                                <Badge variant={c.is_loose ? "default" : "outline"} className="bg-white text-yellow-800 border-yellow-200">
                                                    {c.is_loose ? "YES" : "NO"}
                                                </Badge>
                                            </div>

                                            <div className="border rounded-md overflow-hidden">
                                                <div className="grid grid-cols-12 bg-slate-100 p-2 text-[10px] font-bold text-muted-foreground uppercase border-b">
                                                    <div className="col-span-2 text-center">Sr.No.</div>
                                                    <div className="col-span-8 px-2">Package Method</div>
                                                    <div className="col-span-2 text-center">Qty</div>
                                                </div>
                                                <div className="max-h-60 overflow-y-auto">
                                                    {Array.isArray(c.packages) && c.packages.length > 0 ? (
                                                        c.packages.map((pkg: any, idx: number) => (
                                                            <div key={idx} className="grid grid-cols-12 p-2 text-xs border-b last:border-0 hover:bg-slate-50">
                                                                <div className="col-span-2 text-center text-muted-foreground">{idx + 1}</div>
                                                                <div className="col-span-8 px-2 font-medium">{pkg.method}</div>
                                                                <div className="col-span-2 text-center font-bold">{pkg.qty}</div>
                                                            </div>
                                                        ))
                                                    ) : (
                                                        <div className="p-4 text-center text-xs text-muted-foreground italic">No packages listed</div>
                                                    )}
                                                </div>
                                            </div>

                                            <div className="grid grid-cols-2 gap-4 pt-2">
                                                <InfoItem label="No. of Packages" value={c.no_of_pkg} />
                                                <InfoItem label="Total Quantity" value={c.total_qty} />
                                            </div>
                                        </CardContent>
                                    </Card>

                                    <Card className="h-full">
                                        <CardHeader className="py-3 px-4 bg-slate-50 border-b">
                                            <CardTitle className="text-xs font-bold text-muted-foreground uppercase flex items-center gap-2">
                                                <Package className="h-3.5 w-3.5" /> Goods Information
                                            </CardTitle>
                                        </CardHeader>
                                        <CardContent className="p-4 space-y-4">
                                            <div className="grid grid-cols-2 gap-4">
                                                <InfoItem label="Invoice Amount" value={`₹ ${formatMoney(c.invoice_amount)}`} />
                                                <InfoItem label="HSN Description" value={c.hsn_desc} />
                                            </div>
                                            <div className="grid grid-cols-2 gap-4">
                                                <InfoItem label="Dimensions" value={c.dimension_l ? `${c.dimension_l} x ${c.dimension_w} x ${c.dimension_h}` : '---'} />
                                                <InfoItem label="Volume" value={c.volume} />
                                            </div>
                                            <div className="space-y-1">
                                                <Label className="text-[10px] uppercase font-bold text-muted-foreground">Goods Description</Label>
                                                <div className="text-sm font-medium text-slate-700 bg-slate-50 p-2 rounded border border-slate-100 min-h-[40px]">
                                                    {c.goods_desc || '---'}
                                                </div>
                                            </div>
                                        </CardContent>
                                    </Card>
                                </div>
                            </div>

                            <div className="space-y-6">
                                {/* Billing Details */}
                                <Card>
                                    <CardHeader className="py-3 px-4 bg-slate-50 border-b">
                                        <CardTitle className="text-xs font-bold text-muted-foreground uppercase flex items-center gap-2">
                                            <Calculator className="h-3.5 w-3.5" /> Billing Information
                                        </CardTitle>
                                    </CardHeader>
                                    <CardContent className="p-4 grid grid-cols-2 lg:grid-cols-3 gap-4">
                                        <InfoItem label="Booking Basis" value={c.bkg_basis} />
                                        <InfoItem label="Billing Party" value={billing.billing_party} />
                                        <InfoItem label="Party Code" value={billing.party_code} />
                                        <InfoItem label="Party GST" value={billing.billing_party_gst} />
                                        <InfoItem label="Bill For Branch" value={billing.bill_for_station} />
                                        <div className="col-span-full">
                                            <InfoItem label="Billing Address" value={billing.address} />
                                        </div>
                                    </CardContent>
                                </Card>

                                {/* Freight Breakdown */}
                                <Card className="border-emerald-100/50 ring-1 ring-emerald-50">
                                    <CardHeader className="py-3 px-4 bg-emerald-50/30 border-b border-emerald-50">
                                        <CardTitle className="text-xs font-bold text-emerald-800 uppercase flex items-center gap-2">
                                            <Calculator className="h-3.5 w-3.5" /> Freight Charges Breakdown
                                        </CardTitle>
                                    </CardHeader>
                                    <CardContent className="p-0">
                                        <div className="grid grid-cols-2 md:grid-cols-4 divide-x divide-y border-b">
                                            <ChargeItem label="Rate" value={freight.rate} />
                                            <ChargeItem label="Basic Freight" value={freight.basic_freight} bold />
                                            <ChargeItem label="Unloading" value={freight.unloading} />
                                            <ChargeItem label="Retention" value={freight.retention} />
                                            <ChargeItem label="Extra KM" value={freight.extraKm} />
                                            <ChargeItem label="Loading (MHC)" value={freight.loading} />
                                            <ChargeItem label="Door Coll." value={freight.doorColl} />
                                            <ChargeItem label="Door Del." value={freight.doorDel} />
                                            <ChargeItem label="Traffic Challan" value={freight.trafficChallan} />
                                            <ChargeItem label="Other Charges" value={freight.other} />
                                        </div>
                                        <div className="p-4 bg-emerald-50/20 flex flex-col md:flex-row justify-between items-center gap-4">
                                            <div className="text-xs text-muted-foreground font-medium italic">
                                                {freight.amount_in_words}
                                            </div>
                                            <div className="flex items-center gap-3">
                                                <div className="text-right">
                                                    <div className="text-[10px] font-bold text-emerald-800 uppercase tracking-widest">Total Freight</div>
                                                    <div className="text-2xl font-black text-emerald-700">₹ {formatMoney(freight.total_freight)}</div>
                                                </div>
                                            </div>
                                        </div>
                                    </CardContent>
                                </Card>
                            </div>

                            <div className="space-y-6">
                                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                                    {/* Insurance & PO */}
                                    <Card className="h-full">
                                        <CardHeader className="py-3 px-4 bg-slate-50 border-b">
                                            <CardTitle className="text-xs font-bold text-muted-foreground uppercase flex items-center gap-2">
                                                <Truck className="h-3.5 w-3.5" /> Insurance & PO
                                            </CardTitle>
                                        </CardHeader>
                                        <CardContent className="p-4 space-y-4">
                                            <div className="grid grid-cols-2 gap-4">
                                                <InfoItem label="Insurance Co." value={c.insurance_company} />
                                                <InfoItem label="Policy Amount" value={c.policy_amount} />
                                                <InfoItem label="Policy No" value={c.policy_no} />
                                                <InfoItem label="Policy Date" value={c.policy_date} />
                                            </div>
                                            <Separator />
                                            <div className="grid grid-cols-2 gap-4">
                                                <InfoItem label="PO No" value={c.po_no} />
                                                <InfoItem label="PO Date" value={c.po_date} />
                                            </div>
                                            <Separator />
                                            <div className="grid grid-cols-2 gap-4">
                                                <InfoItem label="Transport Mode" value={c.transport_mode} />
                                                <InfoItem label="Business Type" value={c.business_type} />
                                                <InfoItem label="Prepared By" value={c.doc_prepared_by} />
                                            </div>
                                        </CardContent>
                                    </Card>

                                    {/* Other Details */}
                                    <Card className="h-full">
                                        <CardHeader className="py-3 px-4 bg-slate-50 border-b">
                                            <CardTitle className="text-xs font-bold text-muted-foreground uppercase flex items-center gap-2">
                                                <FileText className="h-3.5 w-3.5" /> Other Details
                                            </CardTitle>
                                        </CardHeader>
                                        <CardContent className="p-4 space-y-4">
                                            <div className="grid grid-cols-2 gap-4">
                                                <InfoItem label="Type of Business" value={c.business_type || c.other_details?.type_of_business} />
                                                <InfoItem label="Transport Mode" value={c.transport_mode || c.other_details?.transport_mode} />
                                            </div>
                                            <InfoItem label="Doc Prepared By" value={c.doc_prepared_by || c.other_details?.doc_prepared_by} />
                                            <Separator />
                                            <div className="space-y-2">
                                                <div className="text-[10px] font-bold text-muted-foreground uppercase">eWay Bill Dates</div>
                                                <div className="grid grid-cols-2 gap-4">
                                                    <InfoItem label="From" value={invoiceRows[0]?.eway_from_date || c.eway_from_date || c.invoice_details?.eway_from_date} />
                                                    <InfoItem label="To" value={invoiceRows[0]?.eway_to_date || c.eway_to_date || c.invoice_details?.eway_to_date} />
                                                </div>
                                            </div>
                                        </CardContent>
                                    </Card>
                                </div>

                                {/* Invoice Table */}
                                <Card>
                                    <CardHeader className="py-3 px-4 bg-slate-50 border-b">
                                        <CardTitle className="text-xs font-bold text-muted-foreground uppercase flex items-center gap-2">
                                            <Hash className="h-3.5 w-3.5" /> Invoice Details
                                        </CardTitle>
                                    </CardHeader>
                                    <CardContent className="p-0">
                                        <div className="grid grid-cols-4 bg-slate-100 p-3 text-[10px] font-bold text-muted-foreground uppercase border-b">
                                            <div>Invoice No</div>
                                            <div>Date</div>
                                            <div>Amount</div>
                                            <div>eWay Bill</div>
                                        </div>
                                        {invoiceRows.length > 0 ? (
                                            invoiceRows.map((inv, i) => (
                                                <div key={i} className="grid grid-cols-4 p-3 text-xs border-b last:border-0 hover:bg-slate-50">
                                                    <div className="font-medium">{inv.invoice_no}</div>
                                                    <div>{inv.date}</div>
                                                    <div className="font-mono">₹ {formatMoney(inv.amount)}</div>
                                                    <div className="text-muted-foreground">{inv.eway_bill}</div>
                                                </div>
                                            ))
                                        ) : (
                                            <div className="p-4 text-center text-xs text-muted-foreground italic">No invoices listed</div>
                                        )}
                                        <div className="p-3 bg-slate-50 border-t flex gap-8">
                                        </div>
                                    </CardContent>
                                </Card>
                            </div>

                            <div className="space-y-6">
                                <Card>
                                    <CardContent className="p-6">
                                        {history.length > 0 ? (
                                            <div className="relative border-l-2 border-slate-200 ml-3 space-y-8">
                                                {history.map((event: any, index: number) => (
                                                    <div key={index} className="relative pl-8">
                                                        <div className="absolute -left-[9px] top-1 h-4 w-4 rounded-full bg-primary border-4 border-white shadow-sm ring-1 ring-slate-200" />
                                                        <div className="flex flex-col sm:flex-row sm:justify-between sm:items-baseline gap-1 mb-1">
                                                            <span className="text-sm font-bold text-foreground">{event.status}</span>
                                                            <span className="text-xs font-mono text-muted-foreground">{event.date}</span>
                                                        </div>
                                                        <div className="text-sm text-muted-foreground">{event.description}</div>
                                                        <div className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-slate-500 bg-slate-100 px-2 py-0.5 rounded">
                                                            <MapPin className="h-3 w-3" /> {event.location}
                                                        </div>
                                                    </div>
                                                ))}
                                            </div>
                                        ) : (
                                            <div className="text-center text-muted-foreground text-sm py-8">No History</div>
                                        )}
                                    </CardContent>
                                </Card>

                                <div className="grid grid-cols-2 gap-4">
                                    <Card className="bg-yellow-50/50 border-yellow-100">
                                        <CardHeader className="py-2 px-4 border-b border-yellow-100">
                                            <CardTitle className="text-xs font-bold text-yellow-800 uppercase">Private Marks</CardTitle>
                                        </CardHeader>
                                        <CardContent className="p-4 text-sm font-medium text-yellow-900">
                                            {c.private_marks}
                                        </CardContent>
                                    </Card>
                                    <Card className="bg-slate-50 border-slate-100">
                                        <CardHeader className="py-2 px-4 border-b border-slate-100">
                                            <CardTitle className="text-xs font-bold text-slate-700 uppercase">Remarks</CardTitle>
                                        </CardHeader>
                                        <CardContent className="p-4 text-sm text-slate-600 italic">
                                            {c.remarks}
                                        </CardContent>
                                    </Card>
                                </div>
                            </div>
                        </div>
                </div>

                <div className="bg-white border-t p-3 flex justify-between items-center shadow-[0_-4px_10px_rgba(0,0,0,0.03)] z-20">
                    <div className="text-[10px] font-bold text-muted-foreground uppercase flex items-center gap-2">
                        <Info className="h-3 w-3 text-primary" /> System ID: <span className="text-foreground">VGT-{c.cn_no}</span>
                    </div>
                    <div className="flex items-center gap-3">
                        {/* Copy Type Selector */}
                        <div className="flex items-center gap-2 border rounded-md px-2 py-1 bg-slate-50">
                            <span className="text-[10px] font-bold text-muted-foreground uppercase">Copy:</span>
                            <select
                                value={copyType}
                                onChange={(e) => setCopyType(e.target.value as CopyType)}
                                className="text-xs font-bold border-none bg-transparent focus:outline-none cursor-pointer pr-1"
                            >
                                <option value="consigner">Consignor (Pink)</option>
                                <option value="consignee">Consignee (White)</option>
                                <option value="lorry">Lorry (Yellow)</option>
                                <option value="office">Office (Blue)</option>
                            </select>
                        </div>
                        <Button size="sm" variant="outline" onClick={() => handlePrint(copyType, 'print')} className="gap-2">
                            <Printer className="h-4 w-4" />
                            Print
                        </Button>
                        <Button size="sm" onClick={() => handlePrint(copyType, 'download')} className="gap-2">
                            <FileText className="h-4 w-4" />
                            Download PDF
                        </Button>
                        {isAdmin && c.id && (
                            <Button size="sm" variant="outline" asChild className="gap-2">
                                <Link href={`/dashboard/consignments/new?edit=${c.id}`}>
                                    <Pencil className="h-4 w-4" />
                                    Edit CNS
                                </Link>
                            </Button>
                        )}
                        <Button size="sm" onClick={onClose} className="bg-slate-900 text-white hover:bg-slate-800">Close</Button>
                    </div>
                </div>
            </DialogContent>
        </Dialog>
    );
}

function InfoItem({ label, value, sub }: { label: string, value: any, sub?: string }) {
    return (
        <div className="space-y-0.5">
            <Label className="text-[10px] uppercase font-bold text-muted-foreground tracking-wide">{label}</Label>
            <div className="text-sm font-semibold text-foreground truncate" title={String(value)}>{value || '---'}</div>
            {sub && <div className="text-[10px] text-muted-foreground truncate">{sub}</div>}
        </div>
    );
}

function ChargeItem({ label, value, bold }: { label: string, value: any, bold?: boolean }) {
    return (
        <div className="p-3">
            <div className="text-[10px] text-muted-foreground uppercase">{label}</div>
            <div className={`text-sm font-mono ${bold ? 'font-black text-foreground' : 'font-medium text-slate-700'}`}>
                {value !== undefined ? `₹ ${label === 'Rate' ? Number(value).toFixed(2) : formatMoney(value)}` : '---'}
            </div>
        </div>
    );
}
