export type LoyaltyMode = 'hybrid' | 'qr' | 'physical_card';
export type CafeStatus = 'pilot' | 'active' | 'paused';
export type AgencyRole = 'admin' | 'manager' | 'employee';

export interface AgencyMember {
  email: string;
  name: string;
  role: AgencyRole;
  canApproveDelete?: boolean;
  addedBy: string;
  createdAt: string;
}

export interface CafeProfile {
  id: string;
  ownerId: string;
  ownerEmail: string;
  name: string;
  slug: string;
  city: string;
  loyaltyMode: LoyaltyMode;
  status: CafeStatus;
  avgOrderInr: number;
  createdAt: string;
}

export interface Customer {
  id: string;
  ownerId: string;
  ownerEmail: string;
  cafeId: string;
  loyaltyId: string;
  name: string;
  phone: string;
  dob: string;
  cardType: 'qr' | 'physical';
  visits: number;
  totalSpentInr: number;
  lastVisitAt: string;
  pendingCheckIn: boolean;
  activeOffer: string;
  offerRedeemed: boolean;
  optedInWhatsApp: boolean;
  createdAt: string;
}

export interface CampaignMessage {
  id: string;
  ownerId: string;
  ownerEmail: string;
  cafeId: string;
  customerId: string;
  customerName: string;
  loyaltyId: string;
  category: 'Marketing' | 'Utility';
  triggerType: 'birthday' | 'winback' | 'regular' | 'festival' | 'verification';
  costInr: number;
  body: string;
  createdAt: string;
  deliveryStatus?: 'sent' | 'delivered' | 'read' | 'failed' | 'queued';
  waMessageId?: string;
  deliveryError?: string;
  deliveryUpdatedAt?: string;
  sendMode?: 'template' | 'text';
  templateName?: string;
}

export interface PythonAnalyticsReport {
  engine: string;
  analyzedAt: string;
  cafeName: string;
  summary: {
    totalCustomers: number;
    qrMembers: number;
    physicalCardMembers: number;
    repeatCustomers: number;
    repeatRatePct: number;
    totalVerifiedVisits: number;
    meanVisitsPerCustomer: number;
    medianVisitsPerCustomer: number;
    totalRevenueInr: number;
    avgTicketInr: number;
    totalMessagesSent: number;
    marketingMessages: number;
    utilityMessages: number;
    totalWhatsAppCostInr: number;
  };
  cohortCounts: {
    birthday: number;
    inactive: number;
    regular: number;
    new: number;
  };
  recommendations: {
    trigger: 'birthday' | 'winback' | 'regular';
    title: string;
    summary: string;
    estCostInr: number;
    sampleCopy: string;
  }[];
}

export interface VisitRecord {
  id: string;
  ownerId: string;
  ownerEmail: string;
  cafeId: string;
  customerId: string;
  customerName: string;
  loyaltyId: string;
  grossAmountInr: number;
  discountAmountInr: number;
  netAmountInr: number;
  couponId: string;
  isFirstVisit: boolean;
  visitedAt: string;
  createdAt: string;
}

export interface CouponRecord {
  id: string;
  ownerId: string;
  ownerEmail: string;
  cafeId: string;
  customerId: string;
  customerName: string;
  loyaltyId: string;
  campaignName: string;
  triggerType: 'birthday' | 'winback' | 'regular' | 'festival' | 'welcome';
  offerText: string;
  discountValueInr: number;
  msgCostInr: number;
  status: 'issued' | 'redeemed' | 'expired';
  issuedAt: string;
  redeemedAt: string;
  redeemedVisitId: string;
  redeemedBillInr: number;
}

export type RfmSegmentKey =
  | 'champions'
  | 'loyal'
  | 'potential_loyalists'
  | 'at_risk'
  | 'lost';

export interface CafeAnalyticsReport {
  engine: string;
  analyzedAt: string;
  timezone: string;
  cafeId: string;
  cafeName: string;
  dataReadiness: {
    hasVisitLedger: boolean;
    hasCouponLedger: boolean;
    visitCount: number;
    couponCount: number;
    messageCount: number;
    dateSpanDays: number;
    earliestVisitAt: string | null;
    latestVisitAt: string | null;
    warnings: string[];
  };
  sales: {
    available: boolean;
    totalRevenueInr: number;
    totalGrossInr: number;
    totalDiscountInr: number;
    totalTransactions: number;
    avgOrderValueInr: number;
    salesGrowthPct: number | null;
    daily: { date: string; revenueInr: number; transactions: number }[];
    weekly: { week: string; revenueInr: number; transactions: number }[];
    monthly: { month: string; revenueInr: number; transactions: number }[];
    bestDays: { day: string; revenueInr: number; transactions: number }[];
  };
  customers: {
    totalCustomers: number;
    newCustomersLast30d: number;
    returningCustomers: number;
    repeatPurchaseRatePct: number;
    avgVisitsPerCustomer: number;
    medianVisitsPerCustomer: number;
    avgSpendPerCustomerInr: number;
    lifetimeRevenueInr: number;
    lifetimeVisits: number;
    qrMembers: number;
    physicalCardMembers: number;
  };
  rfm: {
    scoringMethod: 'quantile_1_5' | 'rule_1_5' | 'insufficient';
    note: string;
    segmentCounts: {
      champions: number;
      loyal: number;
      potential_loyalists: number;
      at_risk: number;
      lost: number;
    };
    segmentMeta: {
      key: RfmSegmentKey;
      label: string;
      meaning: string;
      suggestedAction: string;
    }[];
    customers: {
      id: string;
      loyaltyId: string;
      name: string;
      rScore: number;
      fScore: number;
      mScore: number;
      rfmTotal: number;
      recencyDays: number | null;
      visits: number;
      totalSpentInr: number;
      segment: RfmSegmentKey;
      segmentLabel: string;
      suggestedAction: string;
    }[];
  };
  retention: {
    available: boolean;
    repeatVisitRatePct: number;
    avgVisitIntervalDays: number | null;
    medianVisitIntervalDays: number | null;
    inactiveBuckets: {
      label: string;
      minDays: number;
      maxDays: number | null;
      count: number;
    }[];
    monthlyCohorts: {
      cohortMonth: string;
      cohortSize: number;
      retentionByMonth: {
        monthOffset: number;
        activeCustomers: number;
        retentionPct: number;
      }[];
    }[];
    firstTimeVsRepeatTrend: {
      month: string;
      firstTimeVisits: number;
      repeatVisits: number;
    }[];
  };
  coupons: {
    available: boolean;
    couponsIssued: number;
    couponsRedeemed: number;
    redemptionRatePct: number;
    redemptionRevenueInr: number;
    totalDiscountGivenInr: number;
    totalMessageCostInr: number;
    netAttributedRevenueInr: number;
    campaigns: {
      triggerType: string;
      issued: number;
      redeemed: number;
      redemptionRatePct: number;
      revenueInr: number;
      discountInr: number;
      msgCostInr: number;
    }[];
  };
  messaging: {
    totalMessagesSent: number;
    marketingMessages: number;
    utilityMessages: number;
    totalWhatsAppCostInr: number;
  };
  recommendations: {
    trigger: 'birthday' | 'winback' | 'regular' | string;
    title: string;
    summary: string;
    estCostInr: number;
    sampleCopy: string;
  }[];
}

export interface AgencyAnalyticsReport {
  engine: string;
  analyzedAt: string;
  timezone: string;
  dataReadiness: {
    totalCafes: number;
    cafesWithVisitLedger: number;
    warnings: string[];
  };
  portfolio: {
    totalCafes: number;
    activeCafes: number;
    pilotCafes: number;
    pausedCafes: number;
    totalCustomers: number;
    totalRevenueInr: number;
    avgRepeatRatePct: number;
    totalWhatsAppCostInr: number;
    totalCouponsIssued: number;
    totalCouponsRedeemed: number;
    decliningCafeCount: number;
  };
  cafes: {
    cafeId: string;
    cafeName: string;
    city: string;
    status: string;
    totalCustomers: number;
    totalRevenueInr: number;
    recent30dRevenueInr: number;
    prior30dRevenueInr: number;
    revenueChangePct: number | null;
    repeatRatePct: number;
    avgOrderValueInr: number;
    whatsappCostInr: number;
    couponsIssued: number;
    couponsRedeemed: number;
    trendStatus: 'growing' | 'stable' | 'declining' | 'insufficient_data';
    trendNote: string;
  }[];
}

