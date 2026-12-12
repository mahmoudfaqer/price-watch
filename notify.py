#!/usr/bin/env python3
"""Price Watch EG - alerts.

When the collector finds a price drop (or a price under the target the watchlist
sets), this opens one GitHub issue per alert. GitHub then emails the repo owner,
which is the only push channel this project has: there is no server and no
account for anyone to sign into.

Runs inside GitHub Actions only. Locally it does nothing.
"""

import json
import os
import sys
import urllib.error
import urllib.request

ROOT = os.path.dirname(os.path.abspath(__file__))
PRICES = os.path.join(ROOT, "prices.json")


def api(method, path, token, body=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(
        f"https://api.github.com{path}",
        data=data,
        method=method,
        headers={
            "Authorization": f"Bearer {token}",
            "Accept": "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
            "User-Agent": "price-watch-eg",
            **({"Content-Type": "application/json"} if data else {}),
        },
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        return json.loads(resp.read().decode() or "{}")


def money(value):
    return f"{value:,.0f}"


def issue_body(alert, state):
    store = next(
        (item["name"] for item in state.get("stores", []) if item["id"] == alert["store"]),
        alert["store"],
    )
    if alert["kind"] == "target":
        headline = f"السعر وصل للهدف: {alert['product']} بقى {money(alert['to'])} ج.م"
        reason = f"السعر المستهدف كان {money(alert['from'])} ج.م."
    else:
        headline = f"انخفض السعر: {alert['product']} نزل {alert['pct']}%"
        reason = f"من {money(alert['from'])} ج.م إلى {money(alert['to'])} ج.م."
    product = next(
        (item for item in state.get("products", []) if item["id"] == alert["product_id"]),
        {},
    )
    offer = next(
        (item for item in product.get("offers", []) if item["store"] == alert["store"]), {}
    )
    return "\n".join(
        [
            headline,
            "",
            f"- المتجر: **{store}**",
            f"- {reason}",
            f"- وقت الرصد: {alert['at']}",
            f"- الصفحة: {offer.get('url', '')}",
            "",
            "الرصد بيشتغل من GitHub Actions كل 6 ساعات. اقفل الـ issue ده لما تشوفه.",
        ]
    )


def main():
    token = os.environ.get("GITHUB_TOKEN")
    repo = os.environ.get("GITHUB_REPOSITORY")
    if not token or not repo:
        print("مش جوه GitHub Actions، مفيش تنبيهات تتبعت.")
        return 0

    with open(PRICES, encoding="utf-8") as handle:
        state = json.load(handle)

    pending = [alert for alert in state.get("alerts", []) if not alert.get("notified")]
    if not pending:
        print("مفيش تنبيهات جديدة.")
        return 0

    for alert in pending:
        if alert["kind"] == "target":
            title = f"السعر وصل للهدف: {alert['product']} · {money(alert['to'])} ج.م"
        else:
            title = f"انخفض السعر {alert['pct']}%: {alert['product']} · {money(alert['to'])} ج.م"
        try:
            issue = api(
                "POST",
                f"/repos/{repo}/issues",
                token,
                {"title": title[:240], "body": issue_body(alert, state)},
            )
            print(f"issue #{issue.get('number')} · {title}")
            alert["notified"] = True
        except urllib.error.HTTPError as exc:
            print(f"فشل إنشاء الـ issue: HTTP {exc.code}", file=sys.stderr)
        except urllib.error.URLError as exc:
            print(f"فشل الاتصال بجيت هب: {exc.reason}", file=sys.stderr)

    with open(PRICES, "w", encoding="utf-8") as handle:
        json.dump(state, handle, ensure_ascii=False, indent=2)
        handle.write("\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
