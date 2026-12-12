/* Price Watch EG - page rendering. Plain JS, no build step, no dependencies. */

const CUR = "ج.م";
const DAY = 86400000;

const state = { data: null, query: "", category: "الكل" };

const $ = (id) => document.getElementById(id);

/* ---------- formatting ---------- */

function money(value) {
  if (value === null || value === undefined) return "—";
  const rounded = Math.round(value * 100) / 100;
  const isInt = Math.abs(rounded - Math.round(rounded)) < 0.005;
  return rounded.toLocaleString("en-US", {
    minimumFractionDigits: isInt ? 0 : 2,
    maximumFractionDigits: 2,
  });
}

const dateFmt = new Intl.DateTimeFormat("ar-EG-u-nu-latn", { day: "numeric", month: "long" });
const shortFmt = new Intl.DateTimeFormat("ar-EG-u-nu-latn", { day: "numeric", month: "short" });
const timeFmt = new Intl.DateTimeFormat("ar-EG-u-nu-latn", {
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

function parseDate(value) {
  if (!value) return null;
  const date = new Date(value);
  return isNaN(date.getTime()) ? null : date;
}

function ago(value) {
  const date = parseDate(value);
  if (!date) return "";
  const diff = Date.now() - date.getTime();
  const minutes = Math.round(diff / 60000);
  if (minutes < 2) return "دلوقتي";
  if (minutes < 60) return `قبل ${minutes} دقيقة`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `قبل ${hours} ساعة`;
  const days = Math.round(hours / 24);
  return days === 1 ? "قبل يوم" : `قبل ${days} أيام`;
}

function pct(from, to) {
  if (!from) return 0;
  return Math.round(((from - to) / from) * 1000) / 10;
}

function storeName(id) {
  const store = (state.data?.stores || []).find((item) => item.id === id);
  return store ? store.name : id;
}

function escapeHtml(text) {
  return String(text ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]);
}

/* ---------- derived values ---------- */

function offerPoints(offer) {
  return (offer.history || []).map((point) => ({
    t: parseDate(point.t)?.getTime() ?? 0,
    p: point.p,
    s: point.s,
  }));
}

function latestPoint(offer) {
  const points = offerPoints(offer);
  return points.length ? points[points.length - 1] : null;
}

function firstPoint(offer) {
  const points = offerPoints(offer);
  return points.length ? points[0] : null;
}

function bestOffer(product) {
  const priced = (product.offers || []).filter((offer) => typeof offer.price === "number" && offer.price > 0);
  if (!priced.length) return null;
  const inStock = priced.filter((offer) => offer.in_stock !== false);
  const pool = inStock.length ? inStock : priced;
  return pool.reduce((best, offer) => (offer.price < best.price ? offer : best), pool[0]);
}

function totalReadings(products) {
  return products.reduce(
    (sum, product) =>
      sum + (product.offers || []).reduce((inner, offer) => inner + (offer.history || []).length, 0),
    0
  );
}

function isStale(offer) {
  if (offer.stale) return true;
  const date = parseDate(offer.checked_at);
  return !date || Date.now() - date.getTime() > 36 * 3600000;
}

/* ---------- header, stats, alerts ---------- */

function renderStatus() {
  const generated = parseDate(state.data.generated_at);
  $("last-run").textContent = generated
    ? `${dateFmt.format(generated)} · ${timeFmt.format(generated)}`
    : "—";
  const failed = (state.data.stores || []).filter((store) => store.status === "failed");
  $("live").className = failed.length ? "live warn" : "live";
}

function renderStats() {
  const products = state.data.products || [];
  const stores = (state.data.stores || []).filter((store) => store.status !== "failed");
  const readings = totalReadings(products);
  const generated = parseDate(state.data.generated_at);
  $("stats").innerHTML = [
    [products.length, "منتج مرصود"],
    [stores.length, "متجر مقروء"],
    [readings, "قراءة محفوظة"],
    [generated ? timeFmt.format(generated) : "—", "آخر رصد · القاهرة"],
  ]
    .map(([value, label]) => `<div class="stat"><b>${value}</b><span>${label}</span></div>`)
    .join("");
}

function renderAlerts() {
  const alerts = (state.data.alerts || []).slice(0, 3);
  const box = $("alerts");
  if (!alerts.length) {
    box.innerHTML = "";
    return;
  }
  box.innerHTML = alerts
    .map((alert) => {
      const label = alert.kind === "target" ? "وصل للهدف" : "انخفض";
      const store = storeName(alert.store);
      return `<div class="alert">
        <span class="flag">${label}</span>
        <span><b>${escapeHtml(alert.product)}</b> — ${store}:
        <span class="num">${money(alert.to)} ${CUR}</span>
        ${alert.kind === "target" ? "" : `بعد ما كان ${money(alert.from)} ${CUR}`}
        <span style="color:var(--ink-3)"> · ${ago(alert.at)}</span></span>
      </div>`;
    })
    .join("");
}

/* ---------- charts ---------- */

function sparkline(offer) {
  const points = offerPoints(offer);
  if (points.length < 2) {
    return `<svg viewBox="0 0 120 34" aria-hidden="true"><line x1="0" y1="17" x2="120" y2="17"
      stroke="var(--line-2)" stroke-dasharray="2 3"/><circle cx="116" cy="17" r="2.6" fill="var(--accent)"/></svg>`;
  }
  const values = points.map((point) => point.p);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || Math.max(1, max * 0.02);
  const step = 120 / (points.length - 1);
  const coords = points.map((point, index) => [
    index * step,
    4 + (1 - (point.p - min) / span) * 26,
  ]);
  const line = coords.map(([x, y], index) => `${index ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`).join(" ");
  const last = coords[coords.length - 1];
  return `<svg viewBox="0 0 120 34" aria-hidden="true">
    <path d="${line}" fill="none" stroke="var(--accent)" stroke-width="1.6" stroke-linejoin="round"/>
    <circle cx="${last[0].toFixed(1)}" cy="${last[1].toFixed(1)}" r="2.6" fill="var(--accent)"/>
  </svg>`;
}

function chart(offers) {
  const series = (offers || [])
    .map((offer) => ({ store: offer.store, points: offerPoints(offer) }))
    .filter((item) => item.points.length);

  if (!series.length) {
    return `<div class="empty">مفيش قراءات محفوظة لسه.</div>`;
  }

  const W = 680;
  const H = 250;
  const padL = 10;
  const padR = 86;
  const padT = 18;
  const padB = 30;
  const innerW = W - padL - padR;
  const innerH = H - padT - padB;

  const all = series.flatMap((item) => item.points);
  const times = all.map((point) => point.t);
  const prices = all.map((point) => point.p);
  const tMin = Math.min(...times);
  const tMax = Math.max(...times);
  let pMin = Math.min(...prices);
  let pMax = Math.max(...prices);
  if (pMax - pMin < 1) {
    const bump = Math.max(1, pMax * 0.04);
    pMin -= bump;
    pMax += bump;
  } else {
    const pad = (pMax - pMin) * 0.18;
    pMin -= pad;
    pMax += pad;
  }

  const x = (t) => (tMax === tMin ? padL + innerW / 2 : padL + ((t - tMin) / (tMax - tMin)) * innerW);
  const y = (p) => padT + (1 - (p - pMin) / (pMax - pMin)) * innerH;

  const gridLines = [pMax, (pMax + pMin) / 2, pMin]
    .map((value) => {
      const py = y(value).toFixed(1);
      return `<line x1="${padL}" y1="${py}" x2="${padL + innerW}" y2="${py}" stroke="var(--line)" stroke-width="1"/>
        <text x="${W - padR + 10}" y="${Number(py) + 3.5}" fill="var(--ink-3)" font-size="10"
          font-family="var(--mono)" text-anchor="start">${money(value)}</text>`;
    })
    .join("");

  const axis = `
    <text x="${padL}" y="${H - 8}" fill="var(--ink-3)" font-size="10" text-anchor="start">${
      tMin ? shortFmt.format(new Date(tMin)) : ""
    }</text>
    <text x="${padL + innerW}" y="${H - 8}" fill="var(--ink-3)" font-size="10" text-anchor="end">${
      tMax ? shortFmt.format(new Date(tMax)) : ""
    }</text>`;

  const paths = series
    .map((item, index) => {
      const color = index === 0 ? "var(--accent)" : "var(--series-2)";
      const coords = item.points.map((point) => [x(point.t), y(point.p)]);
      const line = coords
        .map(([cx, cy], i) => `${i ? "L" : "M"}${cx.toFixed(1)} ${cy.toFixed(1)}`)
        .join(" ");
      const area =
        series.length === 1 && coords.length > 1
          ? `<path d="${line} L${coords[coords.length - 1][0].toFixed(1)} ${padT + innerH} L${coords[0][0].toFixed(1)} ${padT + innerH} Z"
              fill="url(#fade)" opacity="0.55"/>`
          : "";
      const dots = coords
        .map(([cx, cy], i) =>
          i === coords.length - 1
            ? `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="4" fill="${color}"/>
               <circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="7.5" fill="none" stroke="${color}" opacity="0.35"/>`
            : `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="2.2" fill="${color}"/>`
        )
        .join("");
      return `${area}<path d="${line}" fill="none" stroke="${color}" stroke-width="2"
        stroke-linejoin="round" stroke-linecap="round"/>${dots}`;
    })
    .join("");

  const lastValues = series
    .map((item, index) => {
      const point = item.points[item.points.length - 1];
      const color = index === 0 ? "var(--accent)" : "var(--series-2)";
      return `<circle cx="${x(point.t).toFixed(1)}" cy="${y(point.p).toFixed(1)}" r="3" fill="${color}"/>`;
    })
    .join("");

  const single = series.length === 1 && series[0].points.length === 1;

  return `<svg viewBox="0 0 ${W} ${H}" role="img"
      aria-label="تاريخ السعر">
      <defs>
        <linearGradient id="fade" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="var(--accent)" stop-opacity="0.30"/>
          <stop offset="100%" stop-color="var(--accent)" stop-opacity="0"/>
        </linearGradient>
      </defs>
      ${gridLines}${axis}${paths}${lastValues}
      ${single ? `<text x="${padL + innerW / 2}" y="${padT + innerH / 2 - 22}" fill="var(--ink-3)"
        font-size="11" text-anchor="middle">أول قراءة — الرسم بيكتمل مع كل رصد جديد</text>` : ""}
    </svg>`;
}

function legend(offers) {
  const items = (offers || []).filter((offer) => (offer.history || []).length);
  if (items.length < 2) return "";
  return `<div class="chart-legend">${items
    .map(
      (offer, index) =>
        `<span><i style="background:${index === 0 ? "var(--accent)" : "var(--series-2)"}"></i>${storeName(
          offer.store
        )}</span>`
    )
    .join("")}</div>`;
}

/* ---------- product rows ---------- */

function renderProducts() {
  const products = state.data.products || [];
  const filtered = products.filter((product) => {
    const matchesCategory = state.category === "الكل" || product.category === state.category;
    if (!matchesCategory) return false;
    if (!state.query) return true;
    const haystack = [product.name, product.name_en, product.model, product.category]
      .join(" ")
      .toLowerCase();
    return haystack.includes(state.query.toLowerCase());
  });

  const list = $("list");
  if (!filtered.length) {
    list.innerHTML = `<div class="empty">مفيش منتج مطابق.</div>`;
    return;
  }

  list.innerHTML = filtered.map((product) => row(product)).join("");

  const wanted = decodeURIComponent(location.hash.replace("#", ""));
  if (wanted) {
    const target = list.querySelector(`[data-id="${wanted}"]`);
    if (target) {
      target.closest(".item").classList.add("open");
      target.setAttribute("aria-expanded", "true");
      target.scrollIntoView({ block: "center" });
    }
  }

  list.querySelectorAll(".row").forEach((row) => {
    row.addEventListener("click", () => {
      const item = row.closest(".item");
      const open = item.classList.toggle("open");
      row.setAttribute("aria-expanded", open ? "true" : "false");
    });
  });
}

function row(product) {
  const best = bestOffer(product);
  const offers = product.offers || [];
  const bestHistory = best ? offerPoints(best) : [];
  const first = bestHistory.length ? bestHistory[0].p : null;
  const latest = bestHistory.length ? bestHistory[bestHistory.length - 1].p : null;
  const change = first !== null && latest !== null ? first - latest : 0;
  const changeLabel =
    bestHistory.length < 2
      ? "أول قراءة النهارده"
      : change > 0
      ? `نزل ${money(change)} (${pct(first, latest)}%)`
      : change < 0
      ? `زاد ${money(-change)}`
      : "بدون تغيير";

  const storeCount = new Set(offers.map((offer) => offer.store)).size;
  const anyStale = offers.some(isStale);

  return `<article class="item">
    <button class="row" aria-expanded="false" data-id="${escapeHtml(product.id)}">
      <span class="p-name">
        <b>${escapeHtml(product.name)}</b>
        <span class="meta">
          <span class="model">${escapeHtml(product.model || "")}</span>
          <span>${escapeHtml(product.category || "")}</span>
          <span>${storeCount} ${storeCount === 1 ? "متجر" : "متاجر"}</span>
          ${anyStale ? `<span class="badge stale">قراءة قديمة</span>` : ""}
        </span>
      </span>
      <span class="p-price">
        <b>${best ? money(best.price) : "—"}<span class="cur">${CUR}</span></b>
        <span>${best ? storeName(best.store) : "مفيش سعر"}${best && best.in_stock === false ? " · مش متوفر" : ""}</span>
      </span>
      <span class="delta ${change > 0 ? "down" : ""}">${changeLabel}</span>
      <span class="spark">${best ? sparkline(best) : ""}</span>
      <span class="chev">◂</span>
    </button>
    <div class="detail">
      <div class="detail-grid">
        <div>
          <div class="chart">
            ${legend(offers)}
            ${chart(offers)}
          </div>
          <p class="hint">
            كل نقطة قراءة محفوظة من صفحة المتجر. ${product.target ? `السعر المستهدف: <b>${money(product.target)} ${CUR}</b> — لما السعر يوصله بيوصلك تنبيه.` : ""}
          </p>
        </div>
        <div class="offers">
          <table>
            <thead>
              <tr><th>المتجر</th><th>السعر</th><th>آخر قراءة</th></tr>
            </thead>
            <tbody>
              ${offers
                .map((offer) => {
                  const point = latestPoint(offer);
                  const isBest = best && offer.store === best.store;
                  const stale = isStale(offer);
                  return `<tr>
                    <td class="store">
                      <a href="${escapeHtml(offer.url)}" target="_blank" rel="noreferrer nofollow">${storeName(offer.store)}</a>
                      ${isBest ? `<div><span class="badge best">أقل سعر</span></div>` : ""}
                    </td>
                    <td class="price ${isBest ? "best" : ""}">
                      ${typeof offer.price === "number" ? money(offer.price) : "—"}
                      ${offer.in_stock === false ? `<div class="note">مش متوفر</div>` : ""}
                    </td>
                    <td class="note">
                      ${point ? ago(offer.checked_at) : "—"}
                      ${stale && point ? `<div>السعر ده قديم</div>` : ""}
                      ${offer.last_error ? `<div>${escapeHtml(offer.last_error)}</div>` : ""}
                    </td>
                  </tr>`;
                })
                .join("")}
            </tbody>
          </table>
          <p class="hint">
            ${offers.length > 1 ? "المقارنة بين المتاجر على نفس الموديل بالظبط." : "المنتج ده متاح في متجر واحد من اللي بنقدر نقراهم."}
            اللينكات بتروح لصفحة المنتج عند المتجر. بنقرا السعر الأساسي اللي في الصفحة؛ لو المتجر بيعرض عروض بائعين تانيين تحت السعر، مش بنضمهم.
          </p>
        </div>
      </div>
    </div>
  </article>`;
}

/* ---------- coverage ---------- */

function renderCoverage() {
  const watched = (state.data.stores || []).map((store) => {
    const status =
      store.status === "ok" ? ["on", "بيتقرا"] :
      store.status === "partial" ? ["partial", "متقطع"] :
      store.status === "failed" ? ["off", "فشل آخر رصد"] :
      ["off", "لسه"];
    return `<div class="cov-row">
      <span>${escapeHtml(store.name)}</span>
      <span class="state ${status[0]}"><i></i>${status[1]}</span>
      <span class="why">
        ${store.last_ok ? `آخر قراءة ناجحة ${ago(store.last_ok)}` : "مفيش قراءة ناجحة"}
        ${store.error ? ` · ${escapeHtml(store.error)}` : ""}
      </span>
    </div>`;
  });

  const blocked = (state.data.not_watched || []).map(
    (store) => `<div class="cov-row">
      <span>${escapeHtml(store.name)}</span>
      <span class="state off"><i></i>مش مقروء</span>
      <span class="why">${escapeHtml(store.why)}</span>
    </div>`
  );

  $("coverage").innerHTML = watched.join("") + blocked.join("");
  $("coverage-note").textContent =
    "الفحص اتعمل في ١٢ ديسمبر ٢٠٢٦ بطلب عادي من سيرفر. المتجر اللي بيقفل الباب مش هنلف عليه بحيلة: أرقامه مش موجودة، ومكتوب السبب.";
}

/* ---------- filters ---------- */

function renderChips() {
  const categories = ["الكل", ...new Set((state.data.products || []).map((product) => product.category).filter(Boolean))];
  $("chips").innerHTML = categories
    .map(
      (category) =>
        `<button class="chip" data-category="${escapeHtml(category)}" aria-pressed="${
          category === state.category ? "true" : "false"
        }">${escapeHtml(category)}</button>`
    )
    .join("");
  $("chips").querySelectorAll(".chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      state.category = chip.dataset.category;
      renderChips();
      renderProducts();
    });
  });
}

/* ---------- boot ---------- */

async function boot() {
  const response = await fetch(`prices.json?v=${Date.now()}`, { cache: "no-store" });
  if (!response.ok) throw new Error(`prices.json: ${response.status}`);
  state.data = await response.json();
  renderStatus();
  renderStats();
  renderAlerts();
  renderChips();
  renderProducts();
  renderCoverage();

  $("q").addEventListener("input", (event) => {
    state.query = event.target.value.trim();
    renderProducts();
  });
}

boot().catch((error) => {
  $("list").innerHTML = `<div class="empty">مش قادر أقرا ملف الأسعار (${escapeHtml(
    error.message
  )}). جرّب تحديث الصفحة.</div>`;
});
