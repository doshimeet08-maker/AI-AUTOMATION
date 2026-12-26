"""Pydantic v2 request and response schemas for BrewLoop A-F analytics."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class _InputModel(BaseModel):
    model_config = ConfigDict(extra="ignore", populate_by_name=True)


# ---------------------------------------------------------------------------
# Input models
# ---------------------------------------------------------------------------


class CafeInput(_InputModel):
    id: str = Field(default="", max_length=128)
    ownerId: str = Field(default="", max_length=128)
    ownerEmail: str = Field(default="", max_length=320)
    name: str = Field(default="Cafe", max_length=80)
    slug: str = Field(default="", max_length=40)
    city: str = Field(default="", max_length=60)
    loyaltyMode: str = Field(default="hybrid", max_length=32)
    status: str = Field(default="pilot", max_length=32)
    avgOrderInr: float = 350.0
    createdAt: str = Field(default="", max_length=40)


class CustomerInput(_InputModel):
    id: str = Field(default="", max_length=128)
    ownerId: str = Field(default="", max_length=128)
    ownerEmail: str = Field(default="", max_length=320)
    cafeId: str = Field(default="", max_length=128)
    loyaltyId: str = Field(default="", max_length=16)
    name: str = Field(default="Guest", max_length=80)
    phone: str = Field(default="", max_length=32)
    dob: str = Field(default="", max_length=16)
    cardType: str = Field(default="qr", max_length=32)
    visits: int = 0
    totalSpentInr: float = 0.0
    lastVisitAt: str = Field(default="", max_length=40)
    pendingCheckIn: bool = False
    activeOffer: str = Field(default="", max_length=500)
    offerRedeemed: bool = False
    optedInWhatsApp: bool = False
    createdAt: str = Field(default="", max_length=40)


class MessageInput(_InputModel):
    id: str = Field(default="", max_length=128)
    ownerId: str = Field(default="", max_length=128)
    ownerEmail: str = Field(default="", max_length=320)
    cafeId: str = Field(default="", max_length=128)
    customerId: str = Field(default="", max_length=128)
    customerName: str = Field(default="", max_length=80)
    loyaltyId: str = Field(default="", max_length=16)
    category: str = Field(default="", max_length=32)
    triggerType: str = Field(default="", max_length=32)
    costInr: float = 0.0
    body: str = Field(default="", max_length=500)
    createdAt: str = Field(default="", max_length=40)


class VisitInput(_InputModel):
    id: str = Field(default="", max_length=128)
    ownerId: str = Field(default="", max_length=128)
    ownerEmail: str = Field(default="", max_length=320)
    cafeId: str = Field(default="", max_length=128)
    customerId: str = Field(default="", max_length=128)
    customerName: str = Field(default="", max_length=80)
    loyaltyId: str = Field(default="", max_length=16)
    grossAmountInr: float = 0.0
    discountAmountInr: float = 0.0
    netAmountInr: float = 0.0
    couponId: str = Field(default="", max_length=128)
    isFirstVisit: bool = False
    visitedAt: str = Field(default="", max_length=40)
    createdAt: str = Field(default="", max_length=40)


class CouponInput(_InputModel):
    id: str = Field(default="", max_length=128)
    ownerId: str = Field(default="", max_length=128)
    ownerEmail: str = Field(default="", max_length=320)
    cafeId: str = Field(default="", max_length=128)
    customerId: str = Field(default="", max_length=128)
    customerName: str = Field(default="", max_length=80)
    loyaltyId: str = Field(default="", max_length=16)
    campaignName: str = Field(default="", max_length=80)
    triggerType: str = Field(default="", max_length=32)
    offerText: str = Field(default="", max_length=500)
    discountValueInr: float = 0.0
    msgCostInr: float = 0.0
    status: str = Field(default="issued", max_length=16)
    issuedAt: str = Field(default="", max_length=40)
    redeemedAt: str = Field(default="", max_length=40)
    redeemedVisitId: str = Field(default="", max_length=128)
    redeemedBillInr: float = 0.0


class CafeAnalyticsRequest(_InputModel):
    cafe: CafeInput
    customers: list[CustomerInput] = Field(default_factory=list, max_length=5000)
    messages: list[MessageInput] = Field(default_factory=list, max_length=5000)
    visits: list[VisitInput] = Field(default_factory=list, max_length=5000)
    coupons: list[CouponInput] = Field(default_factory=list, max_length=5000)


class AgencyAnalyticsRequest(_InputModel):
    cafes: list[CafeInput] = Field(default_factory=list, max_length=1000)
    customers: list[CustomerInput] = Field(default_factory=list, max_length=5000)
    messages: list[MessageInput] = Field(default_factory=list, max_length=5000)
    visits: list[VisitInput] = Field(default_factory=list, max_length=5000)
    coupons: list[CouponInput] = Field(default_factory=list, max_length=5000)


class LegacyAnalyzeRequest(_InputModel):
    cafeId: str = Field(default="", max_length=128)
    ownerId: str = Field(default="", max_length=128)
    ownerEmail: str = Field(default="", max_length=320)
    cafeName: str = Field(default="Cafe", max_length=80)
    avgOrderInr: float = 350.0
    customers: list[CustomerInput] = Field(default_factory=list, max_length=5000)
    messages: list[MessageInput] = Field(default_factory=list, max_length=5000)


# ---------------------------------------------------------------------------
# Common / Health output models
# ---------------------------------------------------------------------------


class HealthResponse(BaseModel):
    status: Literal["ok"] = "ok"
    service: str
    engine: str


class RecommendationItem(BaseModel):
    trigger: Literal["birthday", "winback", "regular"]
    title: str
    summary: str
    estCostInr: float
    sampleCopy: str


class MessagingSummary(BaseModel):
    totalMessagesSent: int
    marketingMessages: int
    utilityMessages: int
    totalWhatsAppCostInr: float


# ---------------------------------------------------------------------------
# Cafe A-E output models
# ---------------------------------------------------------------------------


class CafeDataReadiness(BaseModel):
    hasVisitLedger: bool
    hasCouponLedger: bool
    visitCount: int
    couponCount: int
    messageCount: int
    dateSpanDays: int
    earliestVisitAt: str | None = None
    latestVisitAt: str | None = None
    warnings: list[str] = Field(default_factory=list)


class DailySalesPoint(BaseModel):
    date: str
    revenueInr: float
    transactions: int


class WeeklySalesPoint(BaseModel):
    week: str
    revenueInr: float
    transactions: int


class MonthlySalesPoint(BaseModel):
    month: str
    revenueInr: float
    transactions: int


class BestDayPoint(BaseModel):
    day: str
    revenueInr: float
    transactions: int


class SalesAnalytics(BaseModel):
    available: bool
    totalRevenueInr: float
    totalGrossInr: float
    totalDiscountInr: float
    totalTransactions: int
    avgOrderValueInr: float
    salesGrowthPct: float | None = None
    daily: list[DailySalesPoint] = Field(default_factory=list)
    weekly: list[WeeklySalesPoint] = Field(default_factory=list)
    monthly: list[MonthlySalesPoint] = Field(default_factory=list)
    bestDays: list[BestDayPoint] = Field(default_factory=list)


class CustomerAnalytics(BaseModel):
    totalCustomers: int
    newCustomersLast30d: int
    returningCustomers: int
    repeatPurchaseRatePct: float
    avgVisitsPerCustomer: float
    medianVisitsPerCustomer: float
    avgSpendPerCustomerInr: float
    lifetimeRevenueInr: float
    lifetimeVisits: int
    qrMembers: int
    physicalCardMembers: int


RfmSegmentKey = Literal[
    "champions", "loyal", "potential_loyalists", "at_risk", "lost"
]


class RfmSegmentCounts(BaseModel):
    champions: int = 0
    loyal: int = 0
    potential_loyalists: int = 0
    at_risk: int = 0
    lost: int = 0


class RfmSegmentMeta(BaseModel):
    key: RfmSegmentKey
    label: str
    meaning: str
    suggestedAction: str


class RfmCustomerRow(BaseModel):
    id: str
    loyaltyId: str
    name: str
    rScore: int
    fScore: int
    mScore: int
    rfmTotal: int
    recencyDays: int | None = None
    visits: int
    totalSpentInr: float
    segment: RfmSegmentKey
    segmentLabel: str
    suggestedAction: str


class RfmAnalytics(BaseModel):
    scoringMethod: Literal["quantile_1_5", "rule_1_5", "insufficient"]
    note: str
    segmentCounts: RfmSegmentCounts
    segmentMeta: list[RfmSegmentMeta]
    customers: list[RfmCustomerRow] = Field(default_factory=list)


class InactiveBucket(BaseModel):
    label: str
    minDays: int
    maxDays: int | None = None
    count: int


class CohortRetentionPoint(BaseModel):
    monthOffset: int
    activeCustomers: int
    retentionPct: float


class MonthlyCohortRow(BaseModel):
    cohortMonth: str
    cohortSize: int
    retentionByMonth: list[CohortRetentionPoint] = Field(default_factory=list)


class FirstTimeVsRepeatPoint(BaseModel):
    month: str
    firstTimeVisits: int
    repeatVisits: int


class RetentionAnalytics(BaseModel):
    available: bool
    repeatVisitRatePct: float
    avgVisitIntervalDays: float | None = None
    medianVisitIntervalDays: float | None = None
    inactiveBuckets: list[InactiveBucket] = Field(default_factory=list)
    monthlyCohorts: list[MonthlyCohortRow] = Field(default_factory=list)
    firstTimeVsRepeatTrend: list[FirstTimeVsRepeatPoint] = Field(default_factory=list)


class CouponCampaignRow(BaseModel):
    triggerType: str
    issued: int
    redeemed: int
    redemptionRatePct: float
    revenueInr: float
    discountInr: float
    msgCostInr: float


class CouponAnalytics(BaseModel):
    available: bool
    couponsIssued: int
    couponsRedeemed: int
    redemptionRatePct: float
    redemptionRevenueInr: float
    totalDiscountGivenInr: float
    totalMessageCostInr: float
    netAttributedRevenueInr: float
    campaigns: list[CouponCampaignRow] = Field(default_factory=list)


class CafeAnalyticsResponse(BaseModel):
    engine: str
    analyzedAt: str
    timezone: str
    cafeId: str
    cafeName: str
    dataReadiness: CafeDataReadiness
    sales: SalesAnalytics
    customers: CustomerAnalytics
    rfm: RfmAnalytics
    retention: RetentionAnalytics
    coupons: CouponAnalytics
    messaging: MessagingSummary
    recommendations: list[RecommendationItem] = Field(default_factory=list)


# ---------------------------------------------------------------------------
# Agency F output models
# ---------------------------------------------------------------------------


class AgencyDataReadiness(BaseModel):
    totalCafes: int
    cafesWithVisitLedger: int
    warnings: list[str] = Field(default_factory=list)


class AgencyPortfolioSummary(BaseModel):
    totalCafes: int
    activeCafes: int
    pilotCafes: int
    pausedCafes: int
    totalCustomers: int
    totalRevenueInr: float
    avgRepeatRatePct: float
    totalWhatsAppCostInr: float
    totalCouponsIssued: int
    totalCouponsRedeemed: int
    decliningCafeCount: int


TrendStatus = Literal["growing", "stable", "declining", "insufficient_data"]


class AgencyCafeRow(BaseModel):
    cafeId: str
    cafeName: str
    city: str
    status: str
    totalCustomers: int
    totalRevenueInr: float
    recent30dRevenueInr: float
    prior30dRevenueInr: float
    revenueChangePct: float | None = None
    repeatRatePct: float
    avgOrderValueInr: float
    whatsappCostInr: float
    couponsIssued: int
    couponsRedeemed: int
    trendStatus: TrendStatus
    trendNote: str


class AgencyAnalyticsResponse(BaseModel):
    engine: str
    analyzedAt: str
    timezone: str
    dataReadiness: AgencyDataReadiness
    portfolio: AgencyPortfolioSummary
    cafes: list[AgencyCafeRow] = Field(default_factory=list)


# ---------------------------------------------------------------------------
# Legacy /analyze output model
# ---------------------------------------------------------------------------


class LegacySummary(BaseModel):
    totalCustomers: int
    qrMembers: int
    physicalCardMembers: int
    repeatCustomers: int
    repeatRatePct: float
    totalVerifiedVisits: int
    meanVisitsPerCustomer: float
    medianVisitsPerCustomer: float
    totalRevenueInr: float
    avgTicketInr: float
    totalMessagesSent: int
    marketingMessages: int
    utilityMessages: int
    totalWhatsAppCostInr: float


class LegacyCohortCounts(BaseModel):
    birthday: int
    inactive: int
    regular: int
    new: int


class LegacyAnalyzeResponse(BaseModel):
    engine: str
    analyzedAt: str
    cafeName: str
    summary: LegacySummary
    cohortCounts: LegacyCohortCounts
    recommendations: list[RecommendationItem] = Field(default_factory=list)
