'use client';

import { useDocumentNumber } from '@/hooks/useDocumentNumber';
import { notifyDocumentNumberChange } from '@/lib/documentNumberEvents';
import React, { useState, useEffect, useRef, Suspense, useMemo } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import {
    ArrowLeft, Save, RotateCcw, FileText, Truck, Users,
    CreditCard, Info, Link2
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
    Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Checkbox } from '@/components/ui/checkbox';
import { toast } from 'sonner';
import { useDebounce } from '@/hooks/use-debounce';
import { LinkedConsignmentsTable, type LinkedConsignmentRow } from '@/components/features/challans/LinkedConsignmentsTable';
import { mergeSortedLinkedConsignments, sortLinkedConsignments, type LinkedCnSortField } from '@/lib/sortLinkedConsignments';
import { useCurrentUserScope } from '@/lib/hooks/useCurrentUserScope';
import { roundMoney, formatMoney } from '@/lib/money';

// Branch interface
interface Branch {
    id: string;
    code: string;
    name: string;
    city: string;
}

type LinkedConsignment = LinkedConsignmentRow;

function NewChallanPageContent() {
    const router = useRouter();
    const searchParams = useSearchParams();
    const editId = searchParams.get('edit');
    const isEditMode = !!editId;
    const userScope = useCurrentUserScope();

    const [branches, setBranches] = useState<Branch[]>([]);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [isLoading, setIsLoading] = useState(isEditMode);
    // Basic Details — defaulted to logged-in user's branch once scope loads
    const [originBranch, setOriginBranch] = useState('');
    const [editedChallanNo, setEditedChallanNo] = useState('');
    const number = useDocumentNumber(
        !isEditMode && originBranch ? `/api/branches/next-challan?branch=${encodeURIComponent(originBranch)}` : null,
        'nextNo'
    );
    const challanNo = isEditMode ? editedChallanNo : number.value;
    const setChallanNo = isEditMode ? setEditedChallanNo : number.setManual;
    const [challanDate, setChallanDate] = useState(new Date().toISOString().split('T')[0]);
    const [truckScheduleDate, setTruckScheduleDate] = useState('');
    const [challanTime, setChallanTime] = useState(new Date().toTimeString().slice(0, 5));
    const [loadingPoint, setLoadingPoint] = useState('');
    const [destinationPoint, setDestinationPoint] = useState('');
    const [linkedCnInput, setLinkedCnInput] = useState('');
    const [linkedConsignments, setLinkedConsignments] = useState<LinkedConsignment[]>([]);
    const [cnSortField, setCnSortField] = useState<LinkedCnSortField>('cn_no');
    const [cnSortDir, setCnSortDir] = useState<'asc' | 'desc'>('asc');
    const [cnSuggestions, setCnSuggestions] = useState<LinkedConsignment[]>([]);
    const [showCnSuggestions, setShowCnSuggestions] = useState(false);
    const [vehicleOwnerStatus, setVehicleOwnerStatus] = useState('');
    const [vehicleSuggestions, setVehicleSuggestions] = useState<any[]>([]);
    const [showVehicleSuggestions, setShowVehicleSuggestions] = useState(false);
    const vehicleFocusedRef = useRef(false);
    const brokerFocusedRef = useRef(false);
    const linkedConsignmentsRef = useRef<LinkedConsignment[]>([]);
    const editHireHydratedRef = useRef(false);
    useEffect(() => { linkedConsignmentsRef.current = linkedConsignments; }, [linkedConsignments]);

    const sortedLinkedConsignments = useMemo(
        () => sortLinkedConsignments(linkedConsignments, cnSortField, cnSortDir),
        [linkedConsignments, cnSortField, cnSortDir]
    );

    const toggleCnSort = (field: LinkedCnSortField) => {
        if (cnSortField === field) {
            setCnSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
        } else {
            setCnSortField(field);
            setCnSortDir('asc');
        }
    };

    const appendLinkedConsignment = (cn: LinkedConsignment) => {
        setLinkedConsignments((prev) => mergeSortedLinkedConsignments(prev, [cn], cnSortField, cnSortDir));
    };

    const removeLinkedConsignment = (id: string) => {
        setLinkedConsignments((prev) => prev.filter((item) => item.id !== id));
    };

    // Owner/Broker
    const [ownerPan, setOwnerPan] = useState('');
    const [ownerName, setOwnerName] = useState('');
    const [ownerMobile, setOwnerMobile] = useState('');
    const [ownerAddress, setOwnerAddress] = useState('');
    const [ownerTel, setOwnerTel] = useState('');
    // Engagement
    const [engagementType, setEngagementType] = useState<'broker' | 'direct'>('broker');
    const [brokerId, setBrokerId] = useState('');
    const [brokerName, setBrokerName] = useState('');
    const [brokerCode, setBrokerCode] = useState('');
    const [brokerMobile, setBrokerMobile] = useState('');
    const [brokerAddress, setBrokerAddress] = useState('');
    const [brokerFetching, setBrokerFetching] = useState(false);
    const [brokerStatus, setBrokerStatus] = useState('');
    const [brokerSuggestions, setBrokerSuggestions] = useState<any[]>([]);
    const [showBrokerSuggestions, setShowBrokerSuggestions] = useState(false);
    const [slipNo, setSlipNo] = useState('');
    const [slipDate, setSlipDate] = useState('');

    // Vehicle
    const [vehicleNo, setVehicleNo] = useState('');
    const [vehicleType, setVehicleType] = useState('open');
    const [permitNo, setPermitNo] = useState('');
    const [permitValidity, setPermitValidity] = useState('');
    const [vehicleMake, setVehicleMake] = useState('tata');
    const [engineNo, setEngineNo] = useState('');
    const [chasisNo, setChasisNo] = useState('');
    const [taxTokenNo, setTaxTokenNo] = useState('');
    const [taxTokenValidity, setTaxTokenValidity] = useState('');
    const [taxTokenIssuedBy, setTaxTokenIssuedBy] = useState('');
    const [vehicleModel, setVehicleModel] = useState('lpt');

    // Driver
    const [driverDlNo, setDriverDlNo] = useState('');
    const [driverName, setDriverName] = useState('');
    const [driverDlValidity, setDriverDlValidity] = useState('');
    const [driverMobile, setDriverMobile] = useState('');
    const [driverAddress, setDriverAddress] = useState('');

    // Insurance & eWaybill
    const [policyNo, setPolicyNo] = useState('');
    const [policyValidity, setPolicyValidity] = useState('');
    const [insCompany, setInsCompany] = useState('');
    const [insCity, setInsCity] = useState('');
    const [financeDetail, setFinanceDetail] = useState('');

    // ITDS Declaration
    const [itdsRefBranch, setItdsRefBranch] = useState('');
    const [itdsDeclareDate, setItdsDeclareDate] = useState('');
    const [itdsFinYear, setItdsFinYear] = useState('2025-2026');

    // Other Info
    const [remarks, setRemarks] = useState('');
    const [changeReason, setChangeReason] = useState('');
    const [tripTracking, setTripTracking] = useState(false);

    // Financial state for Hire Details computed fields
    const [hireDetails, setHireDetails] = useState({
        noOfCns: 0, noOfPackage: 0, actualWeight: 0, chargeWeight: 0,
        rateType: 'mt', rate: 0, hire: 0,
        extraOverWeight: 0, overLength: 0, overWidth: 0, overHeight: 0, extraKmCharges: 0,
        detentCharges: 0, unloadingCharges: 0, totalExtra: 0, totalHire: 0,
        advPayment: 0, tdsPercent: 0, lessTds: 0,
        balAmount: 0,
    });

    // Auto-recalculate aggregates from linked CNs
    useEffect(() => {
        const count = linkedConsignments.length;
        const totalPkg = linkedConsignments.reduce((sum, c) => {
            let pCount = 0;
            if (Array.isArray(c.packages) && c.packages.length > 0) {
                pCount = c.packages.reduce((acc, p) => acc + (Number(p.qty) || 0), 0);
            }
            if (pCount === 0) pCount = Number(c.no_of_pkg || c.total_qty) || 0;
            return sum + pCount;
        }, 0);
        const totalWt = linkedConsignments.reduce((sum, c) => sum + (Number(c.actual_weight) || 0), 0);
        const totalChargeWt = linkedConsignments.reduce((sum, c) => sum + (Number(c.charged_weight) || 0), 0);

        setHireDetails((prev) => {
            // Edit mode: linked CNs load after saved hire — keep stored totals, only refresh CN aggregates.
            if (isEditMode && editHireHydratedRef.current) {
                return {
                    ...prev,
                    noOfCns: count,
                    noOfPackage: totalPkg,
                    actualWeight: totalWt,
                    chargeWeight: totalChargeWt > 0 ? totalChargeWt : prev.chargeWeight,
                };
            }

            const next = {
                ...prev,
                noOfCns: count,
                noOfPackage: totalPkg,
                actualWeight: totalWt,
                chargeWeight: totalChargeWt,
            };

            next.totalExtra = (next.extraOverWeight || 0) + (next.overLength || 0) + (next.overWidth || 0) + (next.overHeight || 0) + (next.extraKmCharges || 0) + (next.unloadingCharges || 0);
            if (next.rateType === 'mt') {
                next.hire = roundMoney((next.chargeWeight || 0) * (next.rate || 0));
            }
            next.totalHire = roundMoney((next.hire || 0) + (next.totalExtra || 0) + (next.detentCharges || 0));
            next.lessTds = roundMoney(next.totalHire * ((next.tdsPercent || 0) / 100));
            next.balAmount = roundMoney(next.totalHire - (next.advPayment || 0) - next.lessTds);
            return next;
        });
    }, [linkedConsignments, isEditMode]);

    // Load challan data for edit mode
    useEffect(() => {
        if (isEditMode && editId) {
            const loadChallan = async () => {
                try {
                    const res = await fetch(`/api/challans/${editId}`);
                    if (!res.ok) throw new Error('Failed to load challan');
                    const data = await res.json();
                    populateFormData(data);

                    // Fetch and populate linked consignments
                    if (Array.isArray(data.linked_cn_nos) && data.linked_cn_nos.length > 0) {
                        try {
                            const cnRes = await fetch(`/api/consignments/by-cn?cns=${data.linked_cn_nos.join(',')}`);
                            if (cnRes.ok) {
                                const cnData = await cnRes.json();
                                if (Array.isArray(cnData)) {
                                    setCnSortField('cn_no');
                                    setCnSortDir('asc');
                                    setLinkedConsignments(sortLinkedConsignments(cnData, 'cn_no', 'asc'));
                                }
                            }
                        } catch (cnErr) {
                            console.error('Failed to load linked CNs:', cnErr);
                        }
                    }
                } catch (error) {
                    console.error('Failed to load challan:', error);
                    toast.error('Failed to load challan data');
                } finally {
                    setIsLoading(false);
                }
            };
            loadChallan();
        } else {
            setIsLoading(false);
        }
    }, [editId, isEditMode]);

    const populateFormData = (data: any) => {
        setEditedChallanNo(data.challan_no || '');
        setChallanDate(data.date_from?.split('T')[0] || new Date().toISOString().split('T')[0]);
        setTruckScheduleDate(data.truck_schedule_date?.split('T')[0] || '');
        setOriginBranch(data.origin_branch_code || '');
        setLoadingPoint(data.loading_point || '');
        setDestinationPoint(data.destination_point || '');
        setVehicleNo(data.vehicle_no || '');
        setVehicleType(data.vehicle_type || 'open');
        setVehicleMake(data.vehicle_make || 'tata');
        setVehicleModel(data.vehicle_model || 'lpt');
        setEngineNo(data.engine_no || '');
        setChasisNo(data.chasis_no || '');
        setPermitNo(data.permit_no || '');
        setPermitValidity(data.permit_validity || '');
        setTaxTokenNo(data.tax_token_no || '');
        setTaxTokenValidity(data.tax_token_validity || '');
        setTaxTokenIssuedBy(data.tax_token_issued_by || '');

        setOwnerPan(data.owner_pan || '');
        setOwnerName(data.owner_name || '');
        setOwnerMobile(data.owner_mobile || '');
        setOwnerAddress(data.owner_address || '');
        setOwnerTel(data.owner_tel || '');

        setEngagementType(data.engagement_type || 'broker');
        setBrokerId(data.broker_id || '');
        setBrokerName(data.broker_name || '');
        setBrokerCode(data.broker_code || '');
        setBrokerMobile(data.broker_mobile || '');
        setBrokerAddress(data.broker_address || '');
        setSlipNo(data.slip_no || '');
        setSlipDate(data.slip_date || '');

        setDriverDlNo(data.driver_dl_no || '');
        setDriverName(data.driver_name || '');
        setDriverDlValidity(data.driver_dl_validity || '');
        setDriverMobile(data.driver_mobile || '');
        setDriverAddress(data.driver_address || '');

        setPolicyNo(data.insurance_policy_no || '');
        setPolicyValidity(data.insurance_validity || '');
        setInsCompany(data.insurance_company_name || '');
        setInsCity(data.insurance_city || '');
        setFinanceDetail(data.finance_detail || '');

        setItdsRefBranch(data.itds_ref_branch || '');
        setItdsDeclareDate(data.itds_declare_date || '');
        setItdsFinYear(data.itds_financial_year || '2025-2026');

        setRemarks(data.remarks || '');
        setChangeReason('');
        setTripTracking(data.trip_tracking_consent || false);

        const totalHire = Number(data.total_hire_amount) || 0;
        const advPayment = Number(data.advance_amount) || 0;
        const lessTds = Number(data.less_tds) || 0;
        const hireRate = Number(data.hire_rate_per_kg) || 0;
        const hireAmount = Number(data.hire_amount) || 0;

        setHireDetails({
            noOfCns: data.linked_cn_nos?.length || 0,
            noOfPackage: 0,
            actualWeight: 0,
            chargeWeight: hireRate > 0 ? hireAmount / hireRate : 0,
            rateType: hireRate > 0 ? 'mt' : 'fixed',
            rate: hireRate,
            hire: hireAmount,
            extraOverWeight: data.extra_over_weight || 0,
            overLength: data.extra_over_length || 0,
            overWidth: data.extra_over_width || 0,
            overHeight: data.extra_over_height || 0,
            extraKmCharges: data.extra_km_charges || 0,
            detentCharges: data.detent_charges || 0,
            unloadingCharges: data.unloading_charges || 0,
            totalExtra: data.total_extra_charges || 0,
            totalHire,
            advPayment,
            tdsPercent: data.tds_percent ?? 0,
            lessTds,
            balAmount: totalHire - advPayment - lessTds,
        });
        editHireHydratedRef.current = true;
    };

    useEffect(() => {
        const fetchBranches = async () => {
            try {
                const res = await fetch('/api/references/branches');
                if (res.ok) {
                    const data = await res.json();
                    setBranches(data);
                }
            } catch (error) {
                console.error('Failed to fetch branches', error);
                toast.error('Failed to load branches');
            }
        };
        fetchBranches();
    }, []);

    // Default challan branch to logged-in user's branch (create mode only)
    useEffect(() => {
        if (isEditMode || !userScope.ready || !userScope.branchCode) return;
        setOriginBranch((prev) => {
            if (prev) return prev;
            const home = userScope.branchCode!;
            const matched = branches.find((b) => b.code.toUpperCase() === home)?.code;
            return matched || home;
        });
    }, [userScope.ready, userScope.branchCode, isEditMode, branches]);

    const handleReset = () => {
        editHireHydratedRef.current = false;
        setLoadingPoint(''); setDestinationPoint('');
        setLinkedCnInput(''); setLinkedConsignments([]); setCnSuggestions([]); setShowCnSuggestions(false);
        setVehicleNo(''); setVehicleOwnerStatus(''); setVehicleSuggestions([]); setShowVehicleSuggestions(false);
        setVehicleType('open'); setVehicleMake('tata'); setVehicleModel('lpt');
        setPermitNo(''); setPermitValidity(''); setEngineNo(''); setChasisNo('');
        setTaxTokenNo(''); setTaxTokenValidity(''); setTaxTokenIssuedBy('');
        setOwnerPan(''); setOwnerName(''); setOwnerMobile(''); setOwnerAddress(''); setOwnerTel('');
        setEngagementType('broker');
        setBrokerId(''); setBrokerName(''); setBrokerCode(''); setBrokerMobile(''); setBrokerAddress('');
        setBrokerFetching(false); setBrokerStatus(''); setBrokerSuggestions([]); setShowBrokerSuggestions(false);
        setSlipNo(''); setSlipDate('');
        setDriverDlNo(''); setDriverName(''); setDriverDlValidity(''); setDriverMobile(''); setDriverAddress('');
        setPolicyNo(''); setPolicyValidity(''); setInsCompany(''); setInsCity(''); setFinanceDetail('');
        setItdsRefBranch(''); setItdsDeclareDate(''); setItdsFinYear('2025-2026');
        setRemarks(''); setTripTracking(false);
        setChangeReason('');
        setChallanDate(new Date().toISOString().split('T')[0]);
        setChallanTime(new Date().toTimeString().slice(0, 5));
        setHireDetails({
            noOfCns: 0, noOfPackage: 0, actualWeight: 0, chargeWeight: 0,
            rateType: 'mt', rate: 0, hire: 0,
            extraOverWeight: 0, overLength: 0, overWidth: 0, overHeight: 0, extraKmCharges: 0,
            detentCharges: 0, unloadingCharges: 0, totalExtra: 0, totalHire: 0,
            advPayment: 0, tdsPercent: 0, lessTds: 0, balAmount: 0,
        });
    };

    const applyVehicleDetails = (v: any) => {
        // Owner
        setOwnerPan(v.owner_pan || '');
        setOwnerName(v.owner_name || '');
        setOwnerMobile(v.owner_mobile || '');
        setOwnerAddress(v.owner_address || '');
        setOwnerTel(v.owner_tel || '');

        // Vehicle details
        setVehicleType(v.vehicle_type || 'open');
        setVehicleMake(v.vehicle_make || '');
        setVehicleModel(v.vehicle_model || '');
        setEngineNo(v.engine_no || '');
        setChasisNo(v.chasis_no || '');
        setPermitNo(v.permit_no || '');
        setPermitValidity(v.permit_validity ? String(v.permit_validity).slice(0, 10) : '');
        setTaxTokenNo(v.tax_token_no || '');
        setTaxTokenValidity(v.tax_token_validity ? String(v.tax_token_validity).slice(0, 10) : '');
        setTaxTokenIssuedBy(v.tax_token_issued_by || '');

        // Insurance & eWaybill
        setPolicyNo(v.insurance_policy_no || '');
        setPolicyValidity(v.insurance_validity ? String(v.insurance_validity).slice(0, 10) : '');
        setInsCompany(v.insurance_company || '');
        setInsCity(v.insurance_city || '');
        setFinanceDetail(v.finance_detail || '');

        // TDS / ITDS — only overwrite when the vehicle record actually has values
        if (v.itds_ref_branch) setItdsRefBranch(v.itds_ref_branch);
        if (v.itds_declare_date) setItdsDeclareDate(String(v.itds_declare_date).slice(0, 10));
        if (v.itds_financial_year) setItdsFinYear(v.itds_financial_year);

        setVehicleOwnerStatus('✓ Vehicle details auto-filled from master');
    };

    useEffect(() => {
        const normalizedVehicleNo = vehicleNo.trim().toUpperCase();
        if (normalizedVehicleNo.length < 2) {
            // Batch these into one state update to avoid multiple re-renders
            setVehicleOwnerStatus('');
            setVehicleSuggestions([]);
            setShowVehicleSuggestions(false);
            return;
        }

        // Use a longer debounce and only update if component is still mounted
        let cancelled = false;
        const timeout = window.setTimeout(async () => {
            if (cancelled) return;
            try {
                const res = await fetch(`/api/vehicles?q=${encodeURIComponent(normalizedVehicleNo)}`);
                if (!res.ok || cancelled) return;

                const data = await res.json();
                if (cancelled) return;

                if (Array.isArray(data)) {
                    setVehicleSuggestions(data);
                    // Only auto-open the dropdown if user is actively focused (not on initial load)
                    if (vehicleFocusedRef.current) {
                        setShowVehicleSuggestions(data.length > 0);
                    }

                    const exactMatch = data.find((v: any) => v.vehicle_no === normalizedVehicleNo);
                    if (exactMatch) {
                        applyVehicleDetails(exactMatch);
                    } else if (data.length === 0) {
                        setVehicleOwnerStatus('⚠ Vehicle not found in master.');
                    } else {
                        setVehicleOwnerStatus('Type to search or select from list.');
                    }
                }
            } catch {
                if (!cancelled) setVehicleOwnerStatus('Failed to fetch vehicle details');
            }
        }, 500);

        return () => {
            cancelled = true;
            window.clearTimeout(timeout);
        };
    }, [vehicleNo]);

    const debouncedCnInput = useDebounce(linkedCnInput, 300);
    const debouncedBrokerName = useDebounce(brokerName, 300);

    // Debounced CN Fetch — partial match search, show all matching CNs
    useEffect(() => {
        const val = debouncedCnInput.trim().toUpperCase();
        if (val.length < 2) {
            setCnSuggestions([]);
            setShowCnSuggestions(false);
            return;
        }
        const fetchCns = async () => {
            try {
                const res = await fetch(`/api/consignments/by-cn?search=${encodeURIComponent(val)}`);
                if (!res.ok) return;
                const list = await res.json();
                const already = new Set(linkedConsignmentsRef.current.map(c => c.cn_no));
                const filtered = (list as LinkedConsignment[]).filter(c => !already.has(c.cn_no));
                setCnSuggestions(filtered);
                setShowCnSuggestions(filtered.length > 0);
            } catch { /* silent */ }
        };
        fetchCns();
    }, [debouncedCnInput]);

    // Debounced Broker Fetch
    useEffect(() => {
        const val = debouncedBrokerName.trim();
        if (val.length < 2 || engagementType === 'direct') {
            setBrokerSuggestions([]);
            setShowBrokerSuggestions(false);
            return;
        }
        // Only fetch if we don't already have an exact matched broker selected
        if (brokerId && brokerName === val) return;

        const fetchBrokers = async () => {
            setBrokerFetching(true);
            try {
                const res = await fetch(`/api/brokers?q=${encodeURIComponent(val)}`);
                const list = await res.json();
                if (Array.isArray(list)) {
                    setBrokerSuggestions(list);
                    // Only auto-open the dropdown if user is actively focused (not on initial load)
                    if (brokerFocusedRef.current) {
                        setShowBrokerSuggestions(list.length > 0);
                    }
                    if (list.length === 0) setBrokerStatus('No broker found');
                    else setBrokerStatus(`${list.length} brokers found`);
                }
            } catch {
                setBrokerStatus('Error fetching brokers');
            } finally {
                setBrokerFetching(false);
            }
        };
        fetchBrokers();
    }, [debouncedBrokerName, engagementType, brokerId]);

    const updateHire = (field: string, value: number | string) => {
        setHireDetails(prev => {
            const next = { ...prev, [field]: value };

            // 1. If changing Rate Type, maintain current values but recalculate
            if (next.rateType === 'mt') {
                next.hire = roundMoney((Number(next.chargeWeight) || 0) * (Number(next.rate) || 0));
            }

            // 2. Recalculate derived fields: Extras
            next.totalExtra = (Number(next.extraOverWeight) || 0) + (Number(next.overLength) || 0) + (Number(next.overWidth) || 0) + (Number(next.overHeight) || 0) + (Number(next.extraKmCharges) || 0) + (Number(next.unloadingCharges) || 0);

            // 3. Recalculate Total Hire
            next.totalHire = roundMoney((Number(next.hire) || 0) + (next.totalExtra || 0) + (Number(next.detentCharges) || 0));

            // 4. Recalculate Final Balance and TDS
            next.lessTds = roundMoney(next.totalHire * ((Number(next.tdsPercent) || 0) / 100));
            next.balAmount = roundMoney(next.totalHire - (Number(next.advPayment) || 0) - next.lessTds);

            return next;
        });
    };

    const handleAddCn = async () => {
        const cnNo = linkedCnInput.trim().toUpperCase();
        if (!cnNo) return;

        if (linkedConsignments.some((item) => item.cn_no.toUpperCase() === cnNo)) {
            toast.error('CN already linked');
            return;
        }

        try {
            // First try exact match
            const exactRes = await fetch(`/api/consignments/by-cn?cn=${encodeURIComponent(cnNo)}`);
            if (exactRes.ok) {
                const data = await exactRes.json();
                if (data && data.cn_no) {
                    appendLinkedConsignment(data);
                    setLinkedCnInput('');
                    return;
                }
            }

            // Fall back to partial search and pick exact match if found, or first result
            const searchRes = await fetch(`/api/consignments/by-cn?search=${encodeURIComponent(cnNo)}`);
            if (searchRes.ok) {
                const list = await searchRes.json();
                if (Array.isArray(list) && list.length > 0) {
                    const already = new Set(linkedConsignments.map((c) => c.cn_no.toUpperCase()));
                    const available = list.filter((c: any) => !already.has(String(c.cn_no).toUpperCase()));
                    if (available.length === 0) {
                        toast.error('All matching CNs are already linked');
                        return;
                    }
                    // Prefer exact match, otherwise show suggestions to pick from
                    const exact = available.find((c: any) => String(c.cn_no).toUpperCase() === cnNo);
                    if (exact) {
                        appendLinkedConsignment(exact);
                        setLinkedCnInput('');
                        return;
                    }
                    // Multiple partial matches — show dropdown so user can pick
                    setCnSuggestions(available);
                    setShowCnSuggestions(true);
                    toast.info(`${available.length} matching CN${available.length > 1 ? 's' : ''} found — pick from the list`);
                    return;
                }
            }

            toast.error(`No CN found matching "${cnNo}"`);
        } catch (error) {
            toast.error(error instanceof Error ? error.message : 'Failed to fetch CN');
        }
    };

    const generatePDF = async () => {
        if (!challanNo) {
            toast.error('Save challan first to generate PDF');
            return;
        }

        try {
            const response = await fetch(`/api/challans/${editId || challanNo}/pdf`);
            if (!response.ok) throw new Error('Failed to generate PDF');

            const blob = await response.blob();
            const url = window.URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `challan-${challanNo}.pdf`;
            document.body.appendChild(a);
            a.click();
            window.URL.revokeObjectURL(url);
            document.body.removeChild(a);
            toast.success('PDF downloaded successfully');
        } catch (error) {
            toast.error(error instanceof Error ? error.message : 'Failed to generate PDF');
        }
    };

    const handleSave = async () => {
        if (!vehicleNo) {
            toast.error('Vehicle Number is required');
            return;
        }

        if (isEditMode && !changeReason.trim()) {
            toast.error('Enter a reason for this challan edit');
            return;
        }

        setIsSubmitting(true);
        try {
            const body = {
                challan_no: challanNo,
                ...(!isEditMode && { auto_number: number.automatic }),
                date_from: challanDate,
                truck_schedule_date: truckScheduleDate || null,
                origin_branch_code: originBranch,
                destination_branch_code: null,
                engagement_type: engagementType,
                vehicle_no: vehicleNo.toUpperCase(),
                driver_name: driverName,
                driver_mobile: driverMobile,
                loading_point: loadingPoint,
                destination_point: destinationPoint,

                // Owner/Broker
                owner_pan: ownerPan.toUpperCase(),
                owner_name: ownerName,
                owner_mobile: ownerMobile,
                owner_address: ownerAddress,
                owner_tel: ownerTel,
                broker_name: brokerName,
                broker_code: brokerCode,
                broker_mobile: brokerMobile,
                broker_address: brokerAddress,
                slip_no: slipNo,
                slip_date: slipDate || null,

                // Vehicle
                vehicle_type: vehicleType,
                permit_no: permitNo,
                permit_validity: permitValidity || null,
                vehicle_make: vehicleMake,
                engine_no: engineNo,
                chasis_no: chasisNo,
                tax_token_no: taxTokenNo,
                tax_token_validity: taxTokenValidity || null,
                tax_token_issued_by: taxTokenIssuedBy,
                vehicle_model: vehicleModel,

                // Insurance
                insurance_policy_no: policyNo,
                insurance_validity: policyValidity || null,
                insurance_company_name: insCompany,
                insurance_city: insCity,
                finance_detail: financeDetail,

                // ITDS
                itds_ref_branch: itdsRefBranch,
                itds_declare_date: itdsDeclareDate || null,
                itds_financial_year: itdsFinYear,

                // Driver
                driver_dl_no: driverDlNo,
                driver_dl_validity: driverDlValidity || null,
                driver_address: driverAddress,
                trip_tracking_consent: tripTracking,

                // Financials
                total_hire_amount: hireDetails.totalHire,
                extra_hire_amount: hireDetails.totalExtra,
                advance_amount: hireDetails.advPayment,
                hire_rate_per_kg: hireDetails.rate, // Repurposed for rate
                hire_amount: hireDetails.hire,
                extra_over_weight: hireDetails.extraOverWeight,
                extra_over_length: hireDetails.overLength,
                extra_over_width: hireDetails.overWidth,
                extra_over_height: hireDetails.overHeight,
                extra_km_charges: hireDetails.extraKmCharges,
                detent_charges: hireDetails.detentCharges,
                unloading_charges: hireDetails.unloadingCharges,
                total_extra_charges: hireDetails.totalExtra,
                tds_percent: hireDetails.tdsPercent,
                less_tds: hireDetails.lessTds,

                // Others
                remarks,
                linked_cn_nos: sortedLinkedConsignments.map((item) => item.cn_no),
                ...(isEditMode ? { change_reason: changeReason.trim() } : {}),
            };

            const method = isEditMode ? 'PUT' : 'POST';
            const url = isEditMode ? `/api/challans/${editId}` : '/api/challans';

            const res = await fetch(url, {
                method,
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
            });

            if (!res.ok) {
                const error = await res.json();
                throw new Error(error.error || `Failed to ${isEditMode ? 'update' : 'save'} challan`);
            }

            notifyDocumentNumberChange();
            toast.success(isEditMode ? 'Challan updated' : `Challan ${(await res.json()).challan_no} saved`);
            router.push('/dashboard/challans');
        } catch (error) {
            toast.error(error instanceof Error ? error.message : 'Failed to save');
        } finally {
            setIsSubmitting(false);
        }
    };

    // Reusable field label style (matches consignment form)
    const cardCls = "min-w-0 gap-0 rounded-md py-0 shadow-sm";
    const labelCls = "text-xs font-medium text-muted-foreground";
    const inputCls = "h-8 w-full min-w-0 px-2 text-xs";
    const dateCls = inputCls + " gap-1 [&_svg]:mr-0";
    const amountCls = "h-7 w-28 bg-background text-right text-xs tabular-nums";
    const formatDate = (value: string) => value ? value.split('-').reverse().join('/') : '';
    const vehicleFields = [
        ['Owner', ownerName], ['Mobile', ownerMobile], ['PAN', ownerPan], ['Telephone', ownerTel],
        ['Address', ownerAddress], ['Type', vehicleType], ['Make', vehicleMake], ['Model', vehicleModel],
        ['Engine no.', engineNo], ['Chassis no.', chasisNo], ['Permit no.', permitNo],
        ['Permit valid until', formatDate(permitValidity)], ['Tax token', taxTokenNo],
        ['Tax valid until', formatDate(taxTokenValidity)], ['Issued by', taxTokenIssuedBy],
        ['Policy no.', policyNo], ['Policy valid until', formatDate(policyValidity)],
        ['Insurer', insCompany], ['Insurance city', insCity], ['Finance', financeDetail],
    ].filter(([, value]) => value);
    const extraCharges = [
        ['overLength', 'Over length'], ['overHeight', 'Over height'], ['overWidth', 'Over width'],
        ['extraKmCharges', 'Extra km'], ['detentCharges', 'Detention'],
        ['extraOverWeight', 'Extra weight'], ['unloadingCharges', 'Unloading'],
    ] as const;

    function amountField(field: keyof typeof hireDetails, label: string) {
        return (
            <div key={field} className="flex items-center justify-between gap-2">
                <Label htmlFor={`hire-${field}`} className="text-xs">{label}</Label>
                <Input id={`hire-${field}`} type="number" step="any" inputMode="decimal"
                    className={amountCls} value={hireDetails[field]}
                    onFocus={e => e.target.select()}
                    onChange={e => {
                        const value = Number(e.target.value);
                        if (Number.isFinite(value) && (field !== 'tdsPercent' || value >= 0)) updateHire(field, value);
                    }} />
            </div>
        );
    }

    return (
        <div className="bg-muted/30">
            <header className="sticky top-0 z-40 border-b bg-background">
                <div className="mx-auto flex max-w-[1920px] items-center justify-between gap-2 px-2 py-1.5 md:px-4">
                    <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-1.5 text-xs">
                        <Link href="/dashboard/challans" aria-label="Back to challans" className="flex items-center gap-1 text-muted-foreground hover:text-primary">
                            <ArrowLeft className="size-4" /><span className="hidden sm:inline">Challans /</span>
                        </Link>
                        <h1 className="truncate font-semibold" title={challanNo}>
                            {isLoading ? 'Loading…' : <>
                                <span className={challanNo ? 'hidden sm:inline' : ''}>{isEditMode ? 'Edit challan' : 'New challan'}{challanNo && ' · '}</span>
                                {challanNo}
                            </>}
                        </h1>
                    </nav>
                    <div className="flex shrink-0 items-center gap-1.5">
                        <Button variant="outline" size="sm" onClick={handleReset} title="Reset form" aria-label="Reset form" className="h-8 px-2 text-xs" disabled={isLoading || isSubmitting}>
                            <RotateCcw /><span className="hidden sm:inline">Reset</span>
                        </Button>
                        <Button size="sm" onClick={handleSave} disabled={isSubmitting || isLoading} className="h-8 text-xs">
                            <Save />{isSubmitting ? 'Saving…' : isEditMode ? 'Update' : 'Save challan'}
                        </Button>
                    </div>
                </div>
            </header>
            <div className="mx-auto w-full max-w-[1920px] p-2 md:px-4">
                <Tabs defaultValue="challan-details" className="w-full">
                    <TabsList className="w-full h-9 p-1">
                        <TabsTrigger value="challan-details" className="min-w-0 gap-1 px-1 text-xs font-semibold data-[state=active]:bg-white data-[state=active]:text-primary data-[state=active]:shadow-sm">
                            <FileText className="hidden size-3.5 sm:block" /> Details
                        </TabsTrigger>
                        <TabsTrigger value="consignment-list" className="min-w-0 gap-1 px-1 text-xs font-semibold data-[state=active]:bg-white data-[state=active]:text-primary data-[state=active]:shadow-sm">
                            Linked CNs ({sortedLinkedConsignments.length})
                        </TabsTrigger>
                        <TabsTrigger value="vehicle-challan-list" className="min-w-0 gap-1 px-1 text-xs font-semibold data-[state=active]:bg-white data-[state=active]:text-primary data-[state=active]:shadow-sm">
                            <span className="hidden sm:inline">Vehicle challans</span><span className="sm:hidden">Vehicle</span>
                        </TabsTrigger>
                    </TabsList>

                    {/* ===================== CHALLAN DETAILS TAB ===================== */}
                    <TabsContent value="challan-details">
                        <div className="grid gap-2 lg:grid-cols-[minmax(0,1fr)_minmax(290px,24%)]">
                            <div className="min-w-0 space-y-2">


                            {/* ---- SECTION 1: General Details ---- */}
                            <Card className={cardCls}>
                                <CardHeader className="flex items-center bg-muted/50 py-1.5 px-3 border-b">
                                    <CardTitle className="text-sm font-semibold flex items-center gap-2">
                                        <Info className="h-4 w-4" /> General Details</CardTitle>
                                    <a href="#challan-hire" className="ml-auto text-xs font-semibold text-primary lg:hidden">Hire ↓</a>
                                </CardHeader>
                                <CardContent className="p-2">
                                    <div className="grid grid-cols-2 md:grid-cols-4 gap-2 [&>div]:min-w-0">
                                        <div className="space-y-1">
                                            <Label htmlFor="challan-branch" className={labelCls}>Challan Branch</Label>
                                            <Select
                                                value={originBranch}
                                                onValueChange={setOriginBranch}
                                                disabled={branches.length === 0 || isEditMode || userScope.isBranchScoped}
                                            >
                                                <SelectTrigger id="challan-branch" size="sm" className={inputCls + " bg-slate-50 [&>span]:truncate"}>
                                                    <SelectValue placeholder={branches.length === 0 ? "Loading..." : "Select Branch"} />
                                                </SelectTrigger>
                                                <SelectContent>
                                                    {branches.map(b => (
                                                        <SelectItem key={b.code} value={b.code}>{b.code} - {b.name}</SelectItem>
                                                    ))}
                                                </SelectContent>
                                            </Select>
                                        </div>
                                        <div className="space-y-1">
                                            <Label htmlFor="challan-no" className={labelCls}>Challan No</Label>
                                            <Input id="challan-no" className={inputCls + " font-mono font-bold bg-yellow-50/60 border-yellow-200"} value={challanNo} onChange={(e) => setChallanNo(e.target.value)} placeholder="Assigned on save" />
                                            {!isEditMode && <p className="text-xs text-muted-foreground">{number.automatic ? 'Suggested number · confirmed on save' : 'Manually entered number'}</p>}
                                        </div>

                                        <div className="col-span-2 space-y-1">
                                            <Label className={labelCls}>Challan date and time</Label>
                                            <div className="flex gap-1">
                                                <DatePicker className={dateCls + " flex-1"} value={challanDate} onChange={setChallanDate} />
                                                <Input aria-label="Challan time" type="time" className="h-8 w-28 px-1 text-xs" value={challanTime} onChange={(e) => setChallanTime(e.target.value)} />
                                            </div>
                                        </div>
                                        <div className="space-y-1">
                                            <Label className={labelCls}>Reach by</Label>
                                            <DatePicker className={dateCls} value={truckScheduleDate} onChange={setTruckScheduleDate} />
                                        </div>
                                        <div className="space-y-1 relative">
                                            <Label htmlFor="challan-vehicle-no" className={labelCls}>Vehicle No</Label>
                                            <Input id="challan-vehicle-no"
                                                className={inputCls + " uppercase"}
                                                value={vehicleNo}
                                                onChange={(e) => setVehicleNo(e.target.value.toUpperCase())}
                                                onFocus={() => { vehicleFocusedRef.current = true; if (vehicleSuggestions.length > 0) setShowVehicleSuggestions(true); }}
                                                onBlur={() => setTimeout(() => { vehicleFocusedRef.current = false; setShowVehicleSuggestions(false); }, 200)}
                                                placeholder="Vehicle no."
                                                autoComplete="off"
                                            />
                                            {showVehicleSuggestions && vehicleSuggestions.length > 0 && (
                                                <div className="absolute z-50 top-full left-0 right-0 mt-1 bg-white border rounded-md shadow-lg overflow-hidden max-h-60 overflow-y-auto">
                                                    {vehicleSuggestions.map((v) => (
                                                        <button
                                                            key={v.id}
                                                            type="button"
                                                            className="w-full text-left px-3 py-2 text-xs hover:bg-primary/5 border-b last:border-b-0 flex flex-col gap-1"
                                                            onMouseDown={() => {
                                                                setVehicleNo(v.vehicle_no);
                                                                applyVehicleDetails(v);
                                                                setVehicleSuggestions([]);
                                                                setShowVehicleSuggestions(false);
                                                            }}
                                                        >
                                                            <div className="flex justify-between items-center">
                                                                <span className="font-mono font-bold text-primary">{v.vehicle_no}</span>
                                                                <span className="text-muted-foreground uppercase">{v.vehicle_type}</span>
                                                            </div>
                                                            <div className="text-slate-500 truncate">{v.owner_name} {v.owner_mobile ? `(${v.owner_mobile})` : ''}</div>
                                                        </button>
                                                    ))}
                                                </div>
                                            )}
                                            {vehicleOwnerStatus && <p className="text-[11px] text-muted-foreground mt-1">{vehicleOwnerStatus}</p>}
                                        </div>
                                        <div className="space-y-1">
                                            <Label htmlFor="challan-loading" className={labelCls}>Loading Point</Label>
                                            <Input id="challan-loading" className={inputCls} value={loadingPoint} onChange={(e) => setLoadingPoint(e.target.value)} placeholder="e.g. VERNA GOA" />
                                        </div>
                                        <div className="space-y-1">
                                            <Label htmlFor="challan-destination" className={labelCls}>Destination Point</Label>
                                            <Input id="challan-destination" className={inputCls} value={destinationPoint} onChange={(e) => setDestinationPoint(e.target.value)} placeholder="e.g. MUMBAI" />
                                        </div>
                                    </div>
                                </CardContent>
                            </Card>

                            {/* ---- LINKED CNS ---- */}
                            <Card className={cardCls}>
                                <CardContent className="p-2 space-y-2">
                                    <div className="flex items-center gap-2">
                                        <Label htmlFor="linked-cn" className="hidden gap-2 px-1 text-sm font-semibold sm:flex">
                                            <Link2 className="size-4" /> Linked CNs
                                        </Label>
                                        <div className="relative min-w-0 flex-1">
                                            <Input id="linked-cn" aria-label="Search CN number"
                                                className={inputCls + " font-mono uppercase"}
                                                value={linkedCnInput}
                                                onChange={(e) => setLinkedCnInput(e.target.value.toUpperCase())}
                                                onFocus={() => { if (cnSuggestions.length > 0) setShowCnSuggestions(true); }}
                                                onKeyDown={(e) => {
                                                    if (e.key === 'Enter') { e.preventDefault(); handleAddCn(); }
                                                    if (e.key === 'Escape') setShowCnSuggestions(false);
                                                }}
                                                onBlur={() => setTimeout(() => setShowCnSuggestions(false), 150)}
                                                placeholder="Search CN no."
                                            />
                                            {showCnSuggestions && cnSuggestions.length > 0 && (
                                                <div className="absolute z-50 top-full left-0 right-0 mt-1 bg-white border rounded-md shadow-lg overflow-hidden">
                                                    {cnSuggestions.map((cn) => {
                                                        const weight = cn.charged_weight || cn.actual_weight || 0;
                                                        return (
                                                            <button
                                                                key={cn.id}
                                                                type="button"
                                                                className="w-full text-left px-3 py-2 text-xs hover:bg-primary/5 border-b last:border-b-0 flex items-center justify-between gap-4"
                                                                onMouseDown={() => {
                                                                    appendLinkedConsignment(cn);
                                                                    setLinkedCnInput('');
                                                                    setCnSuggestions([]);
                                                                    setShowCnSuggestions(false);
                                                                }}
                                                            >
                                                                <span className="font-mono font-bold text-primary">{cn.cn_no}</span>
                                                                <span className="text-muted-foreground truncate flex-1 mx-2">{cn.goods_desc || cn.goods_class || '---'}</span>
                                                                <span className="font-mono text-slate-500 shrink-0">{weight} {cn.load_unit || 'KG'}</span>
                                                                <span className="text-slate-400 shrink-0">{cn.delivery_point || cn.dest_branch || ''}</span>
                                                            </button>
                                                        );
                                                    })}
                                                </div>
                                            )}
                                            {showCnSuggestions && cnSuggestions.length === 0 && linkedCnInput.length >= 2 && (
                                                <div className="absolute z-50 top-full left-0 right-0 mt-1 bg-white border rounded-md shadow-lg px-3 py-2 text-xs text-muted-foreground">
                                                    No matching CNs found
                                                </div>
                                            )}
                                        </div>
                                        <Button type="button" onClick={handleAddCn} size="sm" className="h-8 text-xs">
                                            <Link2 className="h-4 w-4" /> Add CN
                                        </Button>
                                    </div>

                                    {sortedLinkedConsignments.length > 0 && <LinkedConsignmentsTable
                                        items={sortedLinkedConsignments}
                                        sortField={cnSortField}
                                        sortDir={cnSortDir}
                                        onSort={toggleCnSort}
                                        onRemove={removeLinkedConsignment}
                                    />}
                                </CardContent>
                            </Card>


                            <Card className={cardCls}>
                                <CardHeader className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/50 px-3 py-1">
                                    <CardTitle className="flex items-center gap-2 text-sm font-semibold"><Users className="size-4" /> Engagement</CardTitle>
                                        <Select value={engagementType} onValueChange={(v) => {
                                            setEngagementType(v as 'broker' | 'direct');
                                            if (v === 'direct') {
                                                setBrokerId(''); setBrokerName(''); setBrokerCode('');
                                                setBrokerAddress(''); setBrokerStatus('');
                                            }
                                        }}>
                                            <SelectTrigger size="sm" aria-label="Engaged via" className="h-7 w-32 text-xs">
                                                <SelectValue />
                                            </SelectTrigger>
                                            <SelectContent>
                                                <SelectItem value="broker">Broker</SelectItem>
                                                <SelectItem value="direct">Direct</SelectItem>
                                            </SelectContent>
                                        </Select>
                                </CardHeader>
                                <CardContent className="grid grid-cols-2 gap-2 p-2 md:grid-cols-4 [&>div]:min-w-0">
                                    {engagementType === 'broker' && <>
                                                <div className="col-span-2 min-w-0 space-y-1">
                                                    <Label htmlFor="challan-broker-name" className={labelCls}>Broker Name</Label>
                                                    <div className="relative">
                                                        <Input id="challan-broker-name"
                                                            className={inputCls}
                                                            value={brokerName}
                                                            onChange={(e) => {
                                                                setBrokerName(e.target.value);
                                                                setBrokerId(''); setBrokerCode(''); setBrokerAddress('');
                                                                setBrokerStatus('');
                                                            }}
                                                            onFocus={() => { brokerFocusedRef.current = true; if (brokerSuggestions.length > 0) setShowBrokerSuggestions(true); }}
                                                            onBlur={() => setTimeout(() => { brokerFocusedRef.current = false; setShowBrokerSuggestions(false); }, 200)}
                                                            placeholder="Search broker"
                                                            autoComplete="off"
                                                        />
                                                        {brokerFetching && <span className="absolute right-2 top-2 text-[10px] text-muted-foreground animate-pulse">Searching...</span>}

                                                        {showBrokerSuggestions && brokerSuggestions.length > 0 && (
                                                            <div className="absolute z-50 top-full left-0 right-0 mt-1 bg-white border rounded-md shadow-lg overflow-hidden max-h-60 overflow-y-auto">
                                                                {brokerSuggestions.map((b) => (
                                                                    <button
                                                                        key={b.id}
                                                                        type="button"
                                                                        className="w-full text-left px-3 py-2 text-xs hover:bg-primary/5 border-b last:border-b-0 flex flex-col gap-1"
                                                                        onMouseDown={() => {
                                                                            setBrokerId(b.id);
                                                                            setBrokerName(b.name);
                                                                            setBrokerCode(b.code);
                                                                            setBrokerMobile(b.mobile || '');
                                                                            setBrokerAddress(b.address || '');
                                                                            setBrokerStatus('Broker details auto-filled');
                                                                            setBrokerSuggestions([]);
                                                                            setShowBrokerSuggestions(false);
                                                                        }}
                                                                    >
                                                                        <div className="font-bold text-primary">{b.name} <span className="text-muted-foreground text-[10px] ml-1">({b.code})</span></div>
                                                                        <div className="text-slate-500 truncate">{b.mobile} {b.address ? `- ${b.address}` : ''}</div>
                                                                    </button>
                                                                ))}
                                                            </div>
                                                        )}
                                                    </div>
                                                    {brokerStatus && <p className="text-[11px] text-muted-foreground">{brokerStatus}</p>}
                                                </div>
                                    </>}
                                    <div className="space-y-1">
                                        <Label htmlFor="broker-mobile" className={labelCls}>{engagementType === 'broker' ? 'Broker mobile' : 'Contact mobile'}</Label>
                                        <Input id="broker-mobile" className={inputCls} value={brokerMobile} onChange={(e) => setBrokerMobile(e.target.value)} placeholder="Phone number" />
                                    </div>
                                    {engagementType === 'broker' && <>
                                        <div className="space-y-1">
                                            <Label className={labelCls}>Broker code</Label>
                                            <div className="flex h-8 items-center text-xs font-medium">{brokerCode || '—'}</div>
                                        </div>
                                        <div className="space-y-1">
                                            <Label htmlFor="slip" className={labelCls}>Slip no.</Label>
                                            <Input id="slip" className={inputCls} value={slipNo} onChange={(e) => setSlipNo(e.target.value)} />
                                        </div>
                                        <div className="space-y-1">
                                            <Label className={labelCls}>Slip date</Label>
                                            <DatePicker className={dateCls} value={slipDate} onChange={setSlipDate} />
                                        </div>
                                        {brokerAddress && <div className="col-span-2 space-y-1 text-xs"><span className="text-muted-foreground">Address</span><p className="break-words">{brokerAddress}</p></div>}
                                    </>}
                                </CardContent>
                            </Card>

                            {vehicleNo.trim() && vehicleFields.length > 0 && (
                                <details className="rounded-md border bg-card text-xs shadow-sm">
                                    <summary className="cursor-pointer px-3 py-2 font-semibold">
                                        <Truck className="mx-1 inline size-4" /> Vehicle, owner and insurance
                                        <span className="ml-2 break-words font-normal text-muted-foreground">{[ownerName, ownerMobile, vehicleType].filter(Boolean).join(' · ')}</span>
                                    </summary>
                                    <dl className="grid grid-cols-2 gap-2 border-t p-3 md:grid-cols-4">
                                        {vehicleFields.map(([label,value]) => <div key={label}>
                                            <dt className="text-muted-foreground">{label}</dt>
                                            <dd className="font-medium [overflow-wrap:anywhere]">{value}</dd>
                                        </div>)}
                                    </dl>
                                </details>
                            )}

                            <Card className={cardCls}>
                                <CardHeader className="flex items-center bg-muted/50 py-1.5 px-3 border-b">
                                    <CardTitle className="text-sm font-semibold flex items-center gap-2">
                                        <Users className="h-4 w-4" /> Driver Details
                                    </CardTitle>
                                </CardHeader>
                                <CardContent className="p-2">
                                    <div className="grid grid-cols-2 md:grid-cols-4 gap-2 [&>div]:min-w-0">
                                        <div className="space-y-1">
                                            <Label htmlFor="challan-driver-dl" className={labelCls}>Driver DL No</Label>
                                            <Input id="challan-driver-dl" className={inputCls} value={driverDlNo} onChange={(e) => setDriverDlNo(e.target.value)} placeholder="DL No" />
                                        </div>
                                        <div className="space-y-1">
                                            <Label htmlFor="challan-driver-name" className={labelCls}>Driver Name</Label>
                                            <Input id="challan-driver-name" className={inputCls} value={driverName} onChange={(e) => setDriverName(e.target.value)} placeholder="Driver Name" />
                                        </div>
                                        <div className="space-y-1">
                                            <Label className={labelCls}>DL Validity Date</Label>
                                            <DatePicker className={dateCls} value={driverDlValidity} onChange={setDriverDlValidity} />
                                        </div>
                                        <div className="space-y-1">
                                            <Label htmlFor="challan-driver-mobile" className={labelCls}>Driver Mobile</Label>
                                            <Input id="challan-driver-mobile" className={inputCls} value={driverMobile} onChange={(e) => setDriverMobile(e.target.value)} placeholder="Driver Mobile" />
                                        </div>
                                        <div className="space-y-1 col-span-2">
                                            <Label htmlFor="challan-driver-address" className={labelCls}>Driver Address</Label>
                                            <Input id="challan-driver-address" className={inputCls} value={driverAddress} onChange={(e) => setDriverAddress(e.target.value)} placeholder="Driver Address" />
                                        </div>
                                        <div className="flex col-span-2 items-center">
                                            <label className="flex items-center gap-2 cursor-pointer">
                                                <Checkbox checked={tripTracking} onCheckedChange={(checked) => setTripTracking(!!checked)} />
                                                <span className="text-xs font-bold text-slate-700">Trip Tracking Consent?</span>
                                            </label>
                                        </div>
                                    </div>
                                </CardContent>
                            </Card>

                            <Card className={cardCls}>
                                <CardHeader className="flex border-b bg-muted/50 px-3 py-1.5">
                                    <CardTitle className="text-sm font-semibold">Owner declaration · Section 194C</CardTitle>
                                </CardHeader>
                                <CardContent className="p-2">
                                    <div className="grid gap-2 sm:grid-cols-3">
                                        <div className="space-y-1">
                                            <Label htmlFor="challan-ref-branch" className={labelCls}>Ref Branch</Label>
                                            <Input id="challan-ref-branch" className={inputCls + " bg-white"} placeholder="Branch Code & Name" value={itdsRefBranch} onChange={(e) => setItdsRefBranch(e.target.value)} />
                                        </div>
                                        <div className="space-y-1">
                                            <Label className={labelCls}>Declare Date</Label>
                                            <DatePicker className={dateCls} value={itdsDeclareDate} onChange={setItdsDeclareDate} />
                                        </div>
                                        <div className="space-y-1">
                                            <Label htmlFor="challan-year" className={labelCls}>Financial Year</Label>
                                            <Input id="challan-year" className={inputCls + " bg-white"} placeholder="2025-2026" value={itdsFinYear} onChange={(e) => setItdsFinYear(e.target.value)} />
                                        </div>
                                    </div>
                                </CardContent>
                            </Card>

                            <Card className={cardCls}>
                                <CardContent className="p-2">
                                    <div className="grid grid-cols-1 md:grid-cols-1 gap-x-6 gap-y-4">
                                        <div className="space-y-1">
                                            <Label htmlFor="challan-remarks" className={labelCls}>Remarks</Label>
                                            <Input id="challan-remarks" className={inputCls} value={remarks} onChange={(e) => setRemarks(e.target.value)} placeholder="Remarks" />
                                            {isEditMode && (
                                                <div className="space-y-1.5 pt-2">
                                                    <Label htmlFor="challan-reason" className={labelCls}>Edit reason (required)</Label>
                                                    <Input id="challan-reason"
                                                        className={inputCls}
                                                        value={changeReason}
                                                        onChange={(e) => setChangeReason(e.target.value)}
                                                        placeholder="Why is this challan being changed?"
                                                        required
                                                    />
                                                </div>
                                            )}
                                        </div>
                                    </div>
                                </CardContent>
                            </Card>

                        </div>
                        <aside id="challan-hire" tabIndex={-1} className="min-w-0 scroll-mt-14">
                            <Card className="gap-0 overflow-hidden rounded-md py-0 shadow-sm lg:sticky lg:top-[54px] lg:max-h-[calc(100dvh-156px)]">
                                <CardHeader className="flex bg-primary px-3 py-2 text-primary-foreground">
                                    <CardTitle className="text-sm font-semibold">Hire details</CardTitle>
                                </CardHeader>
                                <CardContent className="flex min-h-0 flex-col p-0 text-xs">
                                    <div className="min-h-0 space-y-1.5 overflow-y-auto p-2.5">
                                        <dl className="flex justify-between border-b pb-2 text-center">
                                            <div><dt>CNs</dt><dd className="font-semibold">{hireDetails.noOfCns}</dd></div>
                                            <div><dt>Packages</dt><dd className="font-semibold">{hireDetails.noOfPackage}</dd></div>
                                            <div><dt>Actual MT</dt><dd className="font-semibold">{hireDetails.actualWeight}</dd></div>
                                        </dl>
                                        {amountField('chargeWeight', 'Charged MT')}
                                        <div className="flex items-center justify-between">
                                            <Label htmlFor="hire-rateType" className="text-xs">Rate type</Label>
                                            <Select value={hireDetails.rateType} onValueChange={v => updateHire('rateType', v)}>
                                                <SelectTrigger size="sm" id="hire-rateType" className="w-28 text-xs"><SelectValue /></SelectTrigger>
                                                <SelectContent>
                                                    <SelectItem value="mt">Per MT</SelectItem>
                                                    <SelectItem value="fixed">Fixed</SelectItem>
                                                </SelectContent>
                                            </Select>
                                        </div>
                                        {hireDetails.rateType === 'mt' ? <>
                                            {amountField('rate', 'Rate per MT')}
                                            <div className="flex justify-between font-semibold">Hire <span>₹{formatMoney(hireDetails.hire)}</span></div>
                                        </> : amountField('hire', 'Fixed hire')}
                                        <div className="space-y-1.5 border-t pt-2">
                                            {extraCharges.map(([key,label]) => amountField(key,label))}
                                        </div>
                                    </div>
                                    <div className="shrink-0 space-y-1.5 border-t bg-muted/40 px-3 py-2">
                                        <div className="flex justify-between font-semibold">Total hire <span>₹{formatMoney(hireDetails.totalHire)}</span></div>
                                        {amountField('advPayment', 'Advance payment')}
                                        {amountField('tdsPercent', 'TDS (%)')}
                                        <div className="flex justify-between">TDS deducted <span>₹{formatMoney(hireDetails.lessTds)}</span></div>
                                        <div className="flex justify-between border-t pt-2 text-sm font-bold text-primary">Balance due <span>₹{formatMoney(hireDetails.balAmount)}</span></div>
                                    </div>
                                </CardContent>
                            </Card>
                        </aside>
                        </div>
                    </TabsContent>

                    {/* ===================== CONSIGNMENT LIST TAB ===================== */}
                    <TabsContent value="consignment-list">
                        <Card className={cardCls}>
                            <CardHeader className="flex items-center bg-muted/50 py-1.5 px-3 border-b">
                                <CardTitle className="text-sm font-semibold flex items-center gap-2">
                                    <Link2 className="h-4 w-4" /> Linked Consignments ({sortedLinkedConsignments.length})
                                </CardTitle>
                            </CardHeader>
                            <CardContent className="p-2">
                                <LinkedConsignmentsTable
                                    items={sortedLinkedConsignments}
                                    sortField={cnSortField}
                                    sortDir={cnSortDir}
                                    onSort={toggleCnSort}
                                    onRemove={removeLinkedConsignment}
                                    emptyMessage="No consignments linked yet. Add CNS numbers from the Challan Details tab."
                                />
                            </CardContent>
                        </Card>
                    </TabsContent>

                    {/* ===================== VEHICLE CHALLAN LIST TAB ===================== */}
                    <TabsContent value="vehicle-challan-list">
                        <Card className={cardCls}>
                            <CardContent className="p-6">
                                <p className="text-sm text-muted-foreground">Vehicle challan list will appear here after saving the challan.</p>
                            </CardContent>
                        </Card>
                    </TabsContent>

                </Tabs>
            </div>
        </div>
    );
}

export default function NewChallanPage() {
    return (
        <Suspense fallback={<div className="flex justify-center items-center h-screen">Loading form details...</div>}>
            <NewChallanPageContent />
        </Suspense>
    );
}
