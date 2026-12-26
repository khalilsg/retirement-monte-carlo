// The bridge: reachable money from today until the age-restricted accounts open.
//
// Its own chart rather than another line on the fan. The fan is scaled to hold forty
// years of compounding, and against an axis that ends in the tens of millions the money
// that has to get you from 50 to 60 is a smear along the bottom — drawn there first, and
// unreadable in exactly the plans where it matters.
//
// The band is read at its lower edge. Where the 10th percentile meets the floor, at
// least one run in ten has nothing left to spend and years still to wait.
import { el } from "../dom.js";
import { fmtMoney, isPrivate } from "../format.js";
import { svgEl, niceMax, tooltip, placeTooltip, attachReadout, textScale, heightScale } from "./svg.js";
import { renderTable, describeChart } from "./table.js";

export function renderBridge(r) {
  const b = r.bridge;
  el("bridge-card").hidden = !b;
  if (!b) return;
  el("bridge-h").textContent = "Bridge to age " + b.unlockAge;
  const svg = el("bridge"); svg.innerHTML = "";
  const k = textScale(), W = 760, H = Math.round(280 * heightScale());
  svg.setAttribute("viewBox", "0 0 " + W + " " + H);
  const m = { t: 14, r: (k > 1 ? 26 : 16) * k, b: 34 * k, l: 62 * k };
  const iw = W - m.l - m.r, ih = H - m.t - m.b, h = b.years, ymax = niceMax(Math.max(...b.p90));
  const xOf = y => m.l + (y / h) * iw, yOf = v => m.t + ih - (v / ymax) * ih;
  const g = svgEl("g", { class: "grid" }), ax = svgEl("g", { class: "axis" }); svg.append(g, ax);
  for (let i = 0; i <= 4; i++) {
    const v = ymax / 4 * i, yy = yOf(v);
    g.appendChild(svgEl("line", { x1: m.l, y1: yy, x2: W - m.r, y2: yy }));
    const t = svgEl("text", { x: m.l - 8 * k, y: yy + 3.5 * k, "text-anchor": "end" }); t.textContent = fmtMoney(v); ax.appendChild(t);
  }
  // Counted back from the far end, so the age the accounts open is always labeled.
  const step = Math.max(1, Math.ceil(h / (k > 1.5 ? 4 : 10)));
  for (let y = h; y >= 0; y -= step) { const t = svgEl("text", { x: xOf(y), y: H - m.b + 16 * k, "text-anchor": "middle" }); t.textContent = r.ca + y; ax.appendChild(t); }
  const pts = s => s.map((v, y) => xOf(y) + "," + yOf(v));
  svg.appendChild(svgEl("path", { d: "M" + pts(b.p90).concat(pts(b.p10).reverse()).join("L") + "Z", fill: "var(--band-outer)", opacity: .75 }));
  svg.appendChild(svgEl("path", { d: "M" + pts(b.p50).join("L"), fill: "none", stroke: "var(--band-line)", "stroke-width": 2.2, "stroke-linejoin": "round" }));
  if (r.A > 0) {
    // Flipped to the left of its line in the right-hand part of the plot, where a short
    // bridge puts it and where the text would otherwise run off the edge.
    const rx = xOf(r.A), flip = r.A / h > .6;
    svg.appendChild(svgEl("line", { x1: rx, x2: rx, y1: m.t, y2: m.t + ih, stroke: "var(--ink)", "stroke-width": 1.2, "stroke-dasharray": "4 3", opacity: .5 }));
    const t = svgEl("text", { x: rx + (flip ? -4 : 4), y: m.t + 10 * k, class: "axis-title", "font-weight": "600", "text-anchor": flip ? "end" : "start" });
    t.textContent = "retires at " + r.retAge; svg.appendChild(t);
  }
  const xt = svgEl("text", { class: "axis-title", x: m.l + iw / 2, y: H - 3 * k, "text-anchor": "middle" }); xt.textContent = "Age"; svg.appendChild(xt);
  const yt = svgEl("text", { class: "axis-title", transform: `translate(${14 * k},${m.t + ih / 2}) rotate(-90)`, "text-anchor": "middle" });
  yt.textContent = isPrivate() ? "Reachable (× today's)" : "Reachable (today's $)"; svg.appendChild(yt);
  const line = svgEl("line", { y1: m.t, y2: m.t + ih, stroke: "var(--ink)", "stroke-width": 1, "stroke-dasharray": "3 3", opacity: 0 }); svg.appendChild(line);
  const rect = svgEl("rect", { x: m.l, y: m.t, width: iw, height: ih, fill: "transparent" }); svg.appendChild(rect);

  const tt = tooltip();
  attachReadout(rect, {
    show: ev => {
      const box = svg.getBoundingClientRect(), sx = (ev.clientX - box.left) / box.width * W;
      const y = Math.max(0, Math.min(h, Math.round((sx - m.l) / iw * h)));
      line.setAttribute("x1", xOf(y)); line.setAttribute("x2", xOf(y)); line.setAttribute("opacity", 1);
      tt.style.opacity = 1;
      tt.innerHTML = `<div class="tt-t">Age ${r.ca + y}</div>90th <b>${fmtMoney(b.p90[y])}</b><br>Median <b>${fmtMoney(b.p50[y])}</b><br>10th <b>${fmtMoney(b.p10[y])}</b><br>Run dry by now <b>${b.dryBy[y].toFixed(1)}%</b>`;
      placeTooltip(tt, ev);
    },
    hide: () => { line.setAttribute("opacity", 0); tt.style.opacity = 0; },
  });

  const unit = isPrivate() ? "as a multiple of today's balance" : "in today's dollars";
  describeChart("bridge", `Chart of reachable money from age ${r.ca} until locked accounts open at ${b.unlockAge}, ${unit}. ` +
    `At retirement the median run has ${fmtMoney(b.p50[r.A])} reachable and the 10th percentile ${fmtMoney(b.p10[r.A])}. ` +
    `${b.shortPct.toFixed(1)} percent of runs use it all up first. Full figures in the data table below.`);
  renderTable("bridge-table", {
    caption: `Money reachable at each age before locked accounts open, ${unit}, and the share of runs that have used it up by then.`,
    cols: ["Age", "10th", "Median", "90th", "Run dry by then"],
    rows: b.p50.map((v, y) => [r.ca + y, fmtMoney(b.p10[y]), fmtMoney(v), fmtMoney(b.p90[y]), b.dryBy[y].toFixed(1) + "%"]),
  });
}
