#!/usr/bin/env python3
"""Price Watch EG - collector.

Reads watchlist.json, fetches every watched offer page, pulls the price out of
the page's schema.org JSON-LD block, and appends a reading to prices.json.

Only stores that answer a plain server-side request with a complete JSON-LD
Product/Offer are in the watchlist. Nothing here works around a block: if a
store refuses the request, the run records the failure and the page shows the
old price as stale instead of pretending it is current.

Standard library only, so it runs unchanged on a GitHub Actions runner.
"""

import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone

ROOT = os.path.dirname(os.path.abspath(__file__))
WATCHLIST = os.path.join(ROOT, "watchlist.json")
PRICES = os.path.join(ROOT, "prices.json")

# Identifies the collector to the stores, with a contact URL, the way Jumia's
# robots.txt asks automated clients to identify themselves.
USER_AGENT = (
    "PriceWatchEG/1.0 (+https://github.com/mahmoudfaqer/price-watch; "
    "one request per product every few hours)"
)
TIMEOUT = 30
RETRIES = 1
PAUSE_BETWEEN_REQUESTS = 2.0

STORES = {
    "raya": {"name": "Raya Shop", "domain": "rayashop.com"},
    "homzmart": {"name": "Homzmart", "domain": "homzmart.com"},
}

# Stores checked on 2026-12-12 and why they are not watched. Shown on the page
# so a visitor knows the comparison is not the whole market.
NOT_WATCHED = [
    {
        "name": "Amazon.eg",
        "domain": "amazon.eg",
        "why": "بيرفض أي قراءة من سيرفر وبيرجّع صفحة تحقق، وممنوع في شروط الاستخدام.",
    },
    {
        "name": "Noon Egypt",
        "domain": "noon.com",
        "why": "مش بيرد على طلبات السيرفر خالص (اتصال مقطوع).",
    },
    {
        "name": "Jumia",
        "domain": "jumia.com.eg",
        "why": "الـ robots بيسمح بالقراءة للبوتات المعروفة، لكن Cloudflare بيقفل أي طلب من سيرفر.",
    },
    {
        "name": "2B",
        "domain": "2b.com.eg",
        "why": "Cloudflare بيمنع الطلب من سيرفر.",
    },
    {
        "name": "B.TECH",
        "domain": "btech.com",
        "why": "الصفحة بتتقرأ، لكن شروط الاستخدام بتمنع صراحة استخدام robots أو data mining.",
    },
    {
        "name": "Elaraby Group",
        "domain": "elarabygroup.com",
        "why": "بيرد في الأول وبعد كام طلب بيبدأ يرجّع صفحة فاضية، مش مستقر للرصد الدوري.",
    },
]


def now_utc():
    return datetime.now(timezone.utc).replace(microsecond=0)


def iso(dt):
    return dt.strftime("%Y-%m-%dT%H:%M:%SZ")


def fetch(url):
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": USER_AGENT,
            "Accept": "text/html,application/xhtml+xml",
            "Accept-Language": "en-US,en;q=0.9,ar;q=0.8",
        },
    )
    with urllib.request.urlopen(req, timeout=TIMEOUT) as resp:
        raw = resp.read()
        charset = resp.headers.get_content_charset() or "utf-8"
        return resp.status, raw.decode(charset, errors="replace")


def jsonld_blocks(html):
    pattern = re.compile(
        r'<script[^>]*type=["\']application/ld\+json["\'][^>]*>(.*?)</script>',
        re.S | re.I,
    )
    for match in pattern.finditer(html):
        text = match.group(1).strip()
        text = text.replace("&quot;", '"').replace("&amp;", "&")
        try:
            yield json.loads(text)
        except ValueError:
            continue


def find_offer(node):
    """Walk a JSON-LD tree and return the first Product offer we can price."""
    if isinstance(node, dict):
        types = node.get("@type")
        types = types if isinstance(types, list) else [types]
        if "Product" in types or ("offers" in node and "name" in node):
            offers = node.get("offers")
            offers = offers if isinstance(offers, list) else [offers]
            for offer in offers:
                if not isinstance(offer, dict):
                    continue
                price = parse_price(offer.get("price", offer.get("lowPrice")))
                if price is None:
                    continue
                return {
                    "title": clean(node.get("name")),
                    "price": price,
                    "currency": offer.get("priceCurrency") or "EGP",
                    "in_stock": is_in_stock(offer.get("availability")),
                }
        for value in node.values():
            found = find_offer(value)
            if found:
                return found
    elif isinstance(node, list):
        for value in node:
            found = find_offer(value)
            if found:
                return found
    return None


def parse_price(value):
    if value is None:
        return None
    if isinstance(value, (int, float)):
        return float(value) if value > 0 else None
    text = str(value).replace(",", "").strip()
    match = re.search(r"\d+(?:\.\d+)?", text)
    if not match:
        return None
    price = float(match.group(0))
    return price if price > 0 else None


def is_in_stock(value):
    text = str(value or "").lower()
    if "outofstock" in text or "soldout" in text:
        return False
    return True


def clean(text):
    if not text:
        return ""
    return re.sub(r"\s+", " ", str(text)).strip()


def read_offer(store, url):
    """One offer -> a reading or a recorded failure. Never raises."""
    last_error = ""
    for attempt in range(RETRIES + 1):
        try:
            status, html = fetch(url)
            if status != 200:
                last_error = f"HTTP {status}"
            elif len(html) < 5000:
                # Short bodies are the stores' own empty shells: a challenge
                # page or a product that no longer exists. Not a price.
                last_error = f"صفحة فاضية أو محجوبة (HTTP {status})"
            else:
                for block in jsonld_blocks(html):
                    offer = find_offer(block)
                    if offer:
                        return {"ok": True, "reading": offer, "store": store, "url": url}
                last_error = "مفيش سعر في بيانات الصفحة (JSON-LD)"
        except urllib.error.HTTPError as exc:
            last_error = f"HTTP {exc.code}"
        except urllib.error.URLError as exc:
            last_error = f"اتصال مرفوض: {exc.reason}"
        except Exception as exc:  # noqa: BLE001 - a run must not die on one page
            last_error = f"خطأ: {type(exc).__name__}"
        time.sleep(2 + attempt * 2)
    return {"ok": False, "error": last_error, "store": store, "url": url}


def load_json(path, default):
    try:
        with open(path, encoding="utf-8") as handle:
            return json.load(handle)
    except (OSError, ValueError):
        return default


MAX_POINTS = 200


def merge_reading(offer_state, reading, at):
    """Append a reading to an offer's history, keeping the file bounded.

    Every reading is kept, including one that repeats the last price: a flat
    stretch is information, and the chart should show that the page was read
    and the price did not move.
    """
    history = offer_state.setdefault("history", [])
    price = round(reading["price"], 2)
    entry = {"t": at, "p": price, "s": bool(reading["in_stock"])}
    history.append(entry)
    del history[:-MAX_POINTS]
    offer_state["price"] = price
    offer_state["in_stock"] = entry["s"]
    offer_state["currency"] = reading.get("currency") or "EGP"
    offer_state["title"] = reading.get("title") or offer_state.get("title", "")
    offer_state["checked_at"] = at
    offer_state["stale"] = False
    offer_state.pop("last_error", None)


def previous_distinct(history, current):
    for point in reversed(history):
        if point["p"] != current:
            return point["p"]
    return None


def build_alerts(product):
    """A drop since the previous recorded price, or a hit of the target."""
    alerts = []
    for offer in product.get("offers", []):
        history = offer.get("history") or []
        if len(history) < 2:
            continue
        current = history[-1]["p"]
        before = previous_distinct(history[:-1], current)
        if before and current < before:
            alerts.append(
                {
                    "key": f"{product['id']}:{offer['store']}:{history[-1]['t'][:10]}:{int(current)}",
                    "product_id": product["id"],
                    "product": product["name"],
                    "store": offer["store"],
                    "from": before,
                    "to": current,
                    "pct": round((before - current) / before * 100, 1),
                    "at": history[-1]["t"],
                    "kind": "drop",
                }
            )
        target = product.get("target")
        if target and current <= target:
            alerts.append(
                {
                    "key": f"{product['id']}:{offer['store']}:target:{history[-1]['t'][:10]}",
                    "product_id": product["id"],
                    "product": product["name"],
                    "store": offer["store"],
                    "from": target,
                    "to": current,
                    "pct": round((target - current) / target * 100, 1),
                    "at": history[-1]["t"],
                    "kind": "target",
                }
            )
    return alerts


def main():
    watchlist = load_json(WATCHLIST, None)
    if not watchlist:
        print("watchlist.json مش موجود أو فاضي", file=sys.stderr)
        return 1

    state = load_json(PRICES, {"products": []})
    known = {product["id"]: product for product in state.get("products", [])}
    started = now_utc()
    at = iso(started)

    products = []
    store_status = {store: {"ok": 0, "failed": 0, "errors": []} for store in STORES}

    for entry in watchlist["products"]:
        previous = known.get(entry["id"], {})
        old_offers = {offer["store"]: offer for offer in previous.get("offers", [])}
        offers = []
        for wanted in entry["offers"]:
            store = wanted["store"]
            result = read_offer(store, wanted["url"])
            offer = old_offers.get(store, {})
            offer["store"] = store
            offer["url"] = wanted["url"]
            if result["ok"]:
                merge_reading(offer, result["reading"], at)
                store_status[store]["ok"] += 1
                print(f"  ok   {entry['id']:<28} {store:<9} {offer['price']:>10,.2f} {'in stock' if offer['in_stock'] else 'out of stock'}")
            else:
                offer["last_error"] = result["error"]
                offer["stale"] = True
                store_status[store]["failed"] += 1
                store_status[store]["errors"].append(result["error"])
                print(f"  fail {entry['id']:<28} {store:<9} {result['error']}")
            offers.append(offer)
            time.sleep(PAUSE_BETWEEN_REQUESTS)

        product = {
            "id": entry["id"],
            "name": entry["name"],
            "name_en": entry.get("name_en", ""),
            "model": entry.get("model", ""),
            "category": entry.get("category", ""),
            "target": entry.get("target"),
            "offers": offers,
        }
        product["alerts"] = build_alerts(product)
        products.append(product)

    all_alerts = [alert for product in products for alert in product["alerts"]]
    previous_alerts = {alert["key"]: alert for alert in state.get("alerts", [])}
    for alert in all_alerts:
        previous_alerts.setdefault(alert["key"], {**alert, "notified": False})

    stores = []
    for store, meta in STORES.items():
        counts = store_status[store]
        last_ok = next(
            (
                offer.get("checked_at")
                for product in products
                for offer in product["offers"]
                if offer["store"] == store and not offer.get("stale")
            ),
            None,
        )
        if counts["ok"] and counts["failed"]:
            status = "partial"
        elif counts["ok"]:
            status = "ok"
        elif counts["failed"]:
            status = "failed"
        else:
            status = "idle"
        stores.append(
            {
                "id": store,
                "name": meta["name"],
                "domain": meta["domain"],
                "status": status,
                "last_ok": last_ok,
                "error": counts["errors"][0] if counts["errors"] else "",
            }
        )

    state = {
        "generated_at": at,
        "currency": watchlist.get("currency", "EGP"),
        "stores": stores,
        "not_watched": NOT_WATCHED,
        "products": products,
        "alerts": sorted(previous_alerts.values(), key=lambda alert: alert["at"], reverse=True)[:30],
    }

    with open(PRICES, "w", encoding="utf-8") as handle:
        json.dump(state, handle, ensure_ascii=False, indent=2)
        handle.write("\n")

    print(f"كتب prices.json · {len(products)} منتج · {len(all_alerts)} تنبيه")
    return 0


if __name__ == "__main__":
    sys.exit(main())
