"""Module B: Customer basics summary analytics using NumPy."""

from __future__ import annotations

from datetime import datetime

import numpy as np

from app.analytics.common import days_since_ist, parse_iso_ist, safe_float, safe_int
from app.schemas import CustomerAnalytics, CustomerInput


def compute_customer_analytics(
    customers: list[CustomerInput],
    reference_ist: datetime,
) -> CustomerAnalytics:
    total = len(customers)
    if total == 0:
        return CustomerAnalytics(
            totalCustomers=0,
            newCustomersLast30d=0,
            returningCustomers=0,
            repeatPurchaseRatePct=0.0,
            avgVisitsPerCustomer=0.0,
            medianVisitsPerCustomer=0.0,
            avgSpendPerCustomerInr=0.0,
            lifetimeRevenueInr=0.0,
            lifetimeVisits=0,
            qrMembers=0,
            physicalCardMembers=0,
        )

    visits_arr = np.array(
        [max(0, safe_int(c.visits)) for c in customers], dtype=np.float64
    )
    spend_arr = np.array(
        [max(0.0, safe_float(c.totalSpentInr)) for c in customers], dtype=np.float64
    )

    new_last_30d = 0
    for cust in customers:
        created_dt = parse_iso_ist(cust.createdAt)
        age_days = days_since_ist(created_dt, reference_ist)
        if age_days is not None and 0 <= age_days <= 29:
            new_last_30d += 1

    returning = int(np.sum(visits_arr >= 2))
    repeat_rate = round((returning / total) * 100.0, 1)
    lifetime_visits = int(np.sum(visits_arr))
    lifetime_revenue = round(float(np.sum(spend_arr)), 2)

    physical_members = sum(
        1 for c in customers if (c.cardType or "qr").strip().lower() == "physical"
    )
    qr_members = total - physical_members

    return CustomerAnalytics(
        totalCustomers=total,
        newCustomersLast30d=new_last_30d,
        returningCustomers=returning,
        repeatPurchaseRatePct=repeat_rate,
        avgVisitsPerCustomer=round(float(np.mean(visits_arr)), 2),
        medianVisitsPerCustomer=round(float(np.median(visits_arr)), 2),
        avgSpendPerCustomerInr=round(lifetime_revenue / total, 2),
        lifetimeRevenueInr=lifetime_revenue,
        lifetimeVisits=lifetime_visits,
        qrMembers=qr_members,
        physicalCardMembers=physical_members,
    )
