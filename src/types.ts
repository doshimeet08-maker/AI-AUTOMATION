export type LoyaltyMode = 'hybrid' | 'qr' | 'physical_card';
export type CafeStatus = 'pilot' | 'active' | 'paused';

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
