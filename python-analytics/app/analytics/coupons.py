"""Module E: Coupon and offer redemption tracking analytics."""

from __future__ import annotations

from collections import defaultdict

from app.analytics.common import safe_float
from app.schemas import (
    CouponAnalytics,
    CouponCampaignRow,
    CouponInput,
    VisitInput,
)


def compute_coupon_analytics(
    coupons: list[CouponInput],
    visits: list[VisitInput],
) -> CouponAnalytics:
    if not coupons:
        return CouponAnalytics(
            available=False,
            couponsIssued=0,
            couponsRedeemed=0,
            redemptionRatePct=0.0,
            redemptionRevenueInr=0.0,
            totalDiscountGivenInr=0.0,
            totalMessageCostInr=0.0,
            netAttributedRevenueInr=0.0,
            campaigns=[],
        )

    visits_by_id: dict[str, VisitInput] = {
        v.id: v for v in visits if (v.id or "").strip()
    }

    issued_total = len(coupons)
    redeemed_total = 0
    revenue_total = 0.0
    discount_total = 0.0
    msg_cost_total = 0.0
    net_attributed_total = 0.0

    by_trigger: dict[str, dict[str, float]] = defaultdict(
        lambda: {
            "issued": 0.0,
            "redeemed": 0.0,
            "revenue": 0.0,
            "discount": 0.0,
            "msg_cost": 0.0,
        }
    )

    for coupon in coupons:
        trigger = (coupon.triggerType or "other").strip().lower() or "other"
        bucket = by_trigger[trigger]
        bucket["issued"] += 1.0

        msg_cost = max(0.0, safe_float(coupon.msgCostInr))
        msg_cost_total += msg_cost
        bucket["msg_cost"] += msg_cost

        is_redeemed = (coupon.status or "").strip().lower() == "redeemed"
        if not is_redeemed:
            net_attributed_total -= msg_cost
            continue

        redeemed_total += 1
        bucket["redeemed"] += 1.0

        linked_visit = (
            visits_by_id.get((coupon.redeemedVisitId or "").strip())
            if (coupon.redeemedVisitId or "").strip()
            else None
        )

        # Avoid double-subtracting discount when the linked visit already stores netAmountInr.
        if linked_visit is not None and max(0.0, safe_float(linked_visit.discountAmountInr)) > 0:
            discount_inr = max(0.0, safe_float(linked_visit.discountAmountInr))
            net_bill_inr = max(0.0, safe_float(linked_visit.netAmountInr))
            revenue_inr = net_bill_inr
            net_attributed_total += net_bill_inr - msg_cost
        else:
            discount_inr = max(0.0, safe_float(coupon.discountValueInr))
            redeemed_bill = max(0.0, safe_float(coupon.redeemedBillInr))
            if redeemed_bill > 0:
                revenue_inr = redeemed_bill
            elif linked_visit is not None:
                revenue_inr = max(0.0, safe_float(linked_visit.netAmountInr))
            else:
                revenue_inr = 0.0
            net_attributed_total += (revenue_inr - discount_inr) - msg_cost

        revenue_total += revenue_inr
        discount_total += discount_inr
        bucket["revenue"] += revenue_inr
        bucket["discount"] += discount_inr

    redemption_rate = (
        round((redeemed_total / issued_total) * 100.0, 1) if issued_total > 0 else 0.0
    )

    campaigns = [
        CouponCampaignRow(
            triggerType=trigger,
            issued=int(stats["issued"]),
            redeemed=int(stats["redeemed"]),
            redemptionRatePct=(
                round((stats["redeemed"] / stats["issued"]) * 100.0, 1)
                if stats["issued"] > 0
                else 0.0
            ),
            revenueInr=round(stats["revenue"], 2),
            discountInr=round(stats["discount"], 2),
            msgCostInr=round(stats["msg_cost"], 2),
        )
        for trigger, stats in sorted(
            by_trigger.items(), key=lambda kv: (-kv[1]["issued"], kv[0])
        )
    ]

    return CouponAnalytics(
        available=True,
        couponsIssued=issued_total,
        couponsRedeemed=redeemed_total,
        redemptionRatePct=redemption_rate,
        redemptionRevenueInr=round(revenue_total, 2),
        totalDiscountGivenInr=round(discount_total, 2),
        totalMessageCostInr=round(msg_cost_total, 2),
        netAttributedRevenueInr=round(net_attributed_total, 2),
        campaigns=campaigns,
    )
