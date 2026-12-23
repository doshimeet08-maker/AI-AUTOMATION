import json
import os
import statistics
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Dict, List


def parse_iso(ts: str) -> datetime:
    if not ts:
        return datetime.now(timezone.utc)
    cleaned = ts.replace("Z", "+00:00")
    try:
        dt = datetime.fromisoformat(cleaned)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt
    except ValueError:
        return datetime.now(timezone.utc)


def classify_customer(c: Dict[str, Any], now: datetime) -> str:
    dob = str(c.get("dob", ""))
    parts = dob.split("-")
    if len(parts) == 3:
        try:
            month, day = int(parts[1]), int(parts[2])
            bday = datetime(now.year, month, day, tzinfo=timezone.utc)
            diff_days = (bday - now).days
            if -2 <= diff_days <= 7:
                return "birthday"
        except ValueError:
            pass

    last_visit = parse_iso(str(c.get("lastVisitAt") or c.get("createdAt") or ""))
    days_since = (now - last_visit).days
    if days_since >= 21:
        return "inactive"
    if int(c.get("visits", 0)) >= 3:
        return "regular"
    return "new"


def analyze_cafe(payload: Dict[str, Any]) -> Dict[str, Any]:
    now = datetime.now(timezone.utc)
    cafe_name = str(payload.get("cafeName") or "Cafe")
    avg_order_default = float(payload.get("avgOrderInr") or 350)
    customers: List[Dict[str, Any]] = payload.get("customers") or []
    messages: List[Dict[str, Any]] = payload.get("messages") or []

    total_customers = len(customers)
    visits_list = [int(c.get("visits", 0)) for c in customers]
    spend_list = [float(c.get("totalSpentInr", 0)) for c in customers]

    qr_count = sum(1 for c in customers if c.get("cardType") != "physical")
    physical_count = sum(1 for c in customers if c.get("cardType") == "physical")
    repeat_customers = sum(1 for v in visits_list if v >= 2)

    cohorts: Dict[str, List[Dict[str, Any]]] = {
        "birthday": [],
        "inactive": [],
        "regular": [],
        "new": [],
    }
    for c in customers:
        seg = classify_customer(c, now)
        cohorts[seg].append(
            {
                "id": c.get("id"),
                "loyaltyId": c.get("loyaltyId"),
                "name": c.get("name"),
                "visits": int(c.get("visits", 0)),
                "totalSpentInr": float(c.get("totalSpentInr", 0)),
                "cardType": c.get("cardType", "qr"),
            }
        )

    total_visits = sum(visits_list)
    total_spend = sum(spend_list)
    mean_visits = round(statistics.mean(visits_list), 2) if visits_list else 0.0
    median_visits = round(statistics.median(visits_list), 2) if visits_list else 0.0
    repeat_rate_pct = (
        round((repeat_customers / total_customers) * 100, 1)
        if total_customers > 0
        else 0.0
    )
    avg_ticket = (
        round(total_spend / total_visits, 0)
        if total_visits > 0 and total_spend > 0
        else round(avg_order_default, 0)
    )

    wa_cost_inr = round(sum(float(m.get("costInr", 0)) for m in messages), 2)
    marketing_msgs = sum(1 for m in messages if m.get("category") == "Marketing")
    utility_msgs = sum(1 for m in messages if m.get("category") == "Utility")

    recommendations = []
    if cohorts["birthday"]:
        names = ", ".join(x["name"].split()[0] for x in cohorts["birthday"][:3])
        recommendations.append(
            {
                "trigger": "birthday",
                "title": f"Birthday Cohort Ready ({len(cohorts['birthday'])})",
                "summary": f"Send group-invite birthday coffee offer to {names}.",
                "estCostInr": round(len(cohorts["birthday"]) * 1.02, 2),
                "sampleCopy": (
                    f"Happy Birthday Week from {cafe_name}! Bring 2 friends & enjoy a FREE signature coffee. "
                    f"Show your Loyalty/Card ID at reception."
                ),
            }
        )
    if cohorts["inactive"]:
        recommendations.append(
            {
                "trigger": "winback",
                "title": f"Win-Back At-Risk Guests ({len(cohorts['inactive'])})",
                "summary": "21+ days since last visit — send ₹100 callback offer before weekend.",
                "estCostInr": round(len(cohorts["inactive"]) * 1.02, 2),
                "sampleCopy": (
                    f"We miss you at {cafe_name}! Drop in before Sunday for flat ₹100 OFF orders above ₹299. "
                    f"Share your Loyalty/Card ID at the counter."
                ),
            }
        )
    if cohorts["regular"]:
        recommendations.append(
            {
                "trigger": "regular",
                "title": f"Reward Weekly Regulars ({len(cohorts['regular'])})",
                "summary": "Send margin-friendly size upgrade perk (protects cafe profit margin).",
                "estCostInr": round(len(cohorts["regular"]) * 1.02, 2),
                "sampleCopy": (
                    f"VIP Regular Perk at {cafe_name}! Enjoy a FREE drink size upgrade or brownie add-on today."
                ),
            }
        )

    return {
        "engine": "python-statistics-v1",
        "analyzedAt": now.isoformat(),
        "cafeName": cafe_name,
        "summary": {
            "totalCustomers": total_customers,
            "qrMembers": qr_count,
            "physicalCardMembers": physical_count,
            "repeatCustomers": repeat_customers,
            "repeatRatePct": repeat_rate_pct,
            "totalVerifiedVisits": total_visits,
            "meanVisitsPerCustomer": mean_visits,
            "medianVisitsPerCustomer": median_visits,
            "totalRevenueInr": round(total_spend, 2),
            "avgTicketInr": avg_ticket,
            "totalMessagesSent": len(messages),
            "marketingMessages": marketing_msgs,
            "utilityMessages": utility_msgs,
            "totalWhatsAppCostInr": wa_cost_inr,
        },
        "cohortCounts": {k: len(v) for k, v in cohorts.items()},
        "recommendations": recommendations,
    }


class AnalyticsHandler(BaseHTTPRequestHandler):
    def _send_json(self, status: int, body: Dict[str, Any]) -> None:
        raw = json.dumps(body).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self) -> None:
        if self.path == "/health" or self.path == "/":
            self._send_json(200, {"status": "ok", "service": "brewloop-python-analytics"})
            return
        self._send_json(404, {"error": "Not found"})

    def do_POST(self) -> None:
        if self.path != "/analyze":
            self._send_json(404, {"error": "Not found"})
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(length) if length > 0 else b"{}"
            payload = json.loads(raw.decode("utf-8"))
            result = analyze_cafe(payload)
            self._send_json(200, result)
        except Exception as exc:
            self._send_json(400, {"error": str(exc)})

    def log_message(self, format: str, *args: Any) -> None:
        return


def main() -> None:
    port = int(os.environ.get("PORT", "8080"))
    host = "0.0.0.0" if os.environ.get("K_SERVICE") else "127.0.0.1"
    server = ThreadingHTTPServer((host, port), AnalyticsHandler)
    print(f"Python analytics listening on http://localhost:{port}")
    server.serve_forever()


if __name__ == "__main__":
    main()
