const $ = (s) => document.querySelector(s),
  $$ = (s) => [...document.querySelectorAll(s)];
const money = (n) => "$" + n.toLocaleString("en-US", { maximumFractionDigits: 2 });
const icon = (n) => '<i data-lucide="' + n + '"></i>';
function icons() {
  lucide.createIcons({ attrs: { "aria-hidden": true, "stroke-width": 1.8 } });
}
function select(el, labels, render, index = 0) {
  const parent = $(el);
  parent.innerHTML = labels
    .map((t, i) => '<button aria-pressed="' + (index === i) + '">' + t + "</button>")
    .join("");
  const buttons = [...parent.children];
  buttons.forEach(
    (b, i) =>
      (b.onclick = () => {
        buttons.forEach((x) => x.setAttribute("aria-pressed", x === b));
        render(i);
        icons();
      }),
  );
  render(index);
}
const chapters = $$("main section");
$("nav").innerHTML = chapters
  .map(
    (s) =>
      (s.dataset.group ? "<b>" + s.dataset.group + "</b>" : "") +
      '<a href="#' +
      s.id +
      '">' +
      s.dataset.nav +
      "</a>",
  )
  .join("");
const menu = $("#menu");
menu.onclick = () => menu.setAttribute("aria-expanded", menu.getAttribute("aria-expanded") !== "true");
$("nav").onclick = () => menu.setAttribute("aria-expanded", false);
function track() {
  const active = chapters.filter((s) => s.getBoundingClientRect().top <= 158).pop() || chapters[0];
  $$("nav a").forEach((a) => a.classList.toggle("active", a.hash === "#" + active.id));
  $("#progress").style.width =
    (scrollY / (document.documentElement.scrollHeight - innerHeight)) * 100 + "%";
}
addEventListener("scroll", track, { passive: true });
track();
const starts = [
  [
    "moon",
    "Nightly scan",
    "11 p.m. Chicago",
    "Check changed amounts",
    "Find eligible postings",
    "Supabase starts the scheduled run. It checks supported edits first, then finds new work within the scheduled window.",
  ],
  [
    "refresh-cw",
    "Sync Ledger",
    "Dashboard button",
    "Look back to Jan 1, 2026",
    "Check changes and missing entries",
    "A person starts a wider scan. It checks supported amount changes first, then looks for missing postings from January 1, 2026 through today.",
  ],
  [
    "file-input",
    "One record",
    "Single record",
    "Read the selected owner",
    "Run matching rules",
    "A push from Airtable can narrow the search to one record. It still checks linked evidence, prior entries and periods. A targeted invoice can also start the amount check.",
  ],
  [
    "boxes",
    "Inventory",
    "Stock event",
    "Check related records",
    "Post, track or review",
    "Supabase checks commitments and stock changes every two minutes. Airtable sends individual counts and customer returns. A five-minute retry checks previously submitted returns waiting for details.",
  ],
  [
    "undo-2",
    "Reversal",
    "Cancel or reverse",
    "Find saved journals",
    "Swap the two sides",
    "This route reads what posted before. It can reverse eligible entries without calculating the original bill from scratch.",
  ],
  [
    "calendar-days",
    "Month close",
    "Dashboard",
    "Select accounting month",
    "Close period",
    "A period manager closes the month. Subsequent entries for that month go to For Review.",
  ],
];
$("#startsUI").innerHTML = '<div id="choices"></div><div id="route" aria-live="polite"></div>';
select(
  "#choices",
  starts.map((a) => icon(a[0]) + a[1]),
  (i) => {
    let a = starts[i];
    $("#route").innerHTML =
      '<div class="rail">' +
      a
        .slice(2, 5)
        .map((s, j) => "<b>" + icon([a[0], "list-checks", "flag"][j]) + s + "</b>")
        .join(icon("arrow-right")) +
      "</div><p>" +
      a[5] +
      "</p>";
  },
);
const scan = [
  ["Utility bill", "EXP-01", "Operating bill", "Utilities", "Payables", 100],
  ["Sales tax bill", "EXP-33", "State sales tax", "Sales tax expense", "Payables", 60],
  ["Deposit invoice", "INV-12", "Customer deposit", "Receivables", "Deposits held", 200],
];
let turn = 0;
function renderLoop() {
  const [, code, title, dr, cr, n] = scan[turn];
  $("#step").textContent = "Example " + (turn + 1) + " of 3 · " + code;
  $("#scanTitle").textContent = title;
  $("#nextRule").innerHTML =
    (turn === 2 ? "Replay" : "Next rule") + icon(turn === 2 ? "rotate-ccw" : "arrow-right");
  const pile = scan
    .map(
      ([name, , , , , value], i) =>
        '<div class="' +
        (i === turn ? "selected" : "") +
        '">' +
        icon(i === turn ? "file-check-2" : "file-text") +
        name +
        "<b>" +
        money(value) +
        "</b></div>",
    )
    .join("");
  $("#pathway").innerHTML =
    '<div class="pile"><strong>Filter Airtable</strong>' +
    pile +
    "</div>" +
    icon("arrow-right") +
    '<div class="calculation"><strong>Calculate</strong><span>Debit</span><b>' +
    dr +
    " · " +
    money(n) +
    "</b><span>Credit</span><b>" +
    cr +
    " · " +
    money(n) +
    "</b></div>" +
    icon("arrow-right") +
    '<div class="stored"><strong>Save & link</strong>' +
    icon("database") +
    "<b>Journal " +
    (turn + 1) +
    "</b><span>" +
    icon("link-2") +
    " Back to " +
    scan[turn][0].toLowerCase() +
    "</span></div>";
  icons();
}
$("#nextRule").onclick = () => {
  turn = (turn + 1) % scan.length;
  renderLoop();
};
renderLoop();
const splitRows = [
  ["STK-04A", "Customer order", "Cost of goods sold", "#087f78", 80],
  ["STK-04B", "Shelf stock", "On-hand stock", "#bc751c", 20],
];
function drawSplit() {
  const rows = splitRows,
    n = 8;
  $("#handles").innerHTML = Array.from(
    { length: 10 },
    (_, i) => '<span style="background:' + splitRows[i < n ? 0 : 1][3] + '"></span>',
  ).join("");
  const compact = $("#sankey").clientWidth < 500,
    width = compact ? 442 : 640,
    h = 180,
    left = compact ? 92 : 105,
    right = compact ? 239 : 411;
  const graph = d3
    .sankey()
    .nodeWidth(6)
    .nodePadding(34)
    .nodeSort(null)
    .extent([
      [left, 16],
      [right, 164],
    ])({
    nodes: [{}, ...rows.map(() => ({}))],
    links: rows.map((a, i) => ({ source: 0, target: i + 1, value: a[4], color: a[3] })),
  });
  $("#sankey").innerHTML = "";
  const svg = d3
    .select("#sankey")
    .append("svg")
    .attr("viewBox", "0 0 " + width + " " + h)
    .attr("role", "img")
    .attr(
      "aria-label",
      "Bill #123, " + money(n * 10) + " to customer cost and " + money(100 - n * 10) + " to stock",
    );
  svg
    .selectAll("path")
    .data(graph.links)
    .join("path")
    .attr("d", d3.sankeyLinkHorizontal())
    .attr("stroke", (d) => d.color)
    .attr("stroke-opacity", 0.33)
    .attr("stroke-width", (d) => d.width)
    .attr("fill", "none");
  svg
    .selectAll("rect")
    .data(graph.nodes)
    .join("rect")
    .attr("x", (d) => d.x0)
    .attr("y", (d) => d.y0)
    .attr("height", (d) => d.y1 - d.y0)
    .attr("width", 6)
    .attr("fill", (d, i) => (i ? rows[i - 1][3] : "#163751"));
  const label = (x, y, t, size, weight, c) =>
    svg
      .append("text")
      .attr("x", x)
      .attr("y", y)
      .attr("font-size", size)
      .attr("font-weight", weight)
      .attr("fill", c || "#143248")
      .text(t);
  label(0, 82, "Bill #123", 18, 500);
  label(0, 112, "$100", 27, 700);
  rows.forEach((a, i) => {
    let d = graph.nodes[i + 1],
      y = Math.max(32, Math.min(147, (d.y0 + d.y1) / 2));
    label(right + 21, y - 4, a[1], 19, 600);
    label(
      right + 21,
      y + 20,
      money(a[4]) + "   ·   " + a[0],
      18,
      700,
      a[0] === "STK-04B" ? "#8e5506" : "#006d65",
    );
  });
  $("#splitlines").innerHTML = rows
    .map(
      (a) =>
        '<div><b style="color:' +
        (a[0] === "STK-04B" ? "#8e5506" : "#006d65") +
        '">' +
        a[0] +
        "</b><span>Debit " +
        a[2].toLowerCase() +
        "</span><strong>" +
        money(a[4]) +
        "</strong><span>Credit accounts payable</span><strong>" +
        money(a[4]) +
        "</strong></div>",
    )
    .join("");
  $("#splitcap").textContent =
    (rows.length === 2 ? "Two journals" : "One journal") +
    " · Total debits $100 · Total credits $100 · Still just $100 owed";
}
drawSplit();
let lastWidth = 0;
new ResizeObserver(([entry]) => {
  if (lastWidth !== entry.contentRect.width) {
    lastWidth = entry.contentRect.width;
    drawSplit();
  }
}).observe($("#sankey"));
const book = (debit, credit, n) =>
  '<div class="book"><div><small>Debit</small><b>' +
  debit +
  "</b><strong>" +
  money(n) +
  "</strong></div><div><small>Credit</small><b>" +
  credit +
  "</b><strong>" +
  money(n) +
  "</strong></div></div>";
const linkedJournals = [
  ...splitRows.map(([code, name, debit, , amount]) => [code, name, debit, "Accounts payable", amount]),
  ["STK-03A", "Clear the earlier receipt", "Received, unbilled liability", "Received inventory", 80],
];
select("#refs", linkedJournals.map(([code], i) => code + " · J" + (i + 1)), (i) => {
  const [, title, debit, credit, amount] = linkedJournals[i];
  $("#journal").innerHTML =
    "<small>Supabase · Example journal J" + (i + 1) + "</small><h3>" + title + "</h3>" +
    book(debit, credit, amount) +
    "<p>" + (i === 2 ? "Clears the $80 recorded on arrival. This adds nothing to the bill."
      : "Adds " + money(amount) + " to the amount owed to the vendor.") + "</p>";
});
let past = [100];
function change() {
  const now = +$("#amt").value,
    old = past.at(-1),
    diff = now - old;
  $("#amtval").textContent = money(now);
  $("#changeChart").innerHTML = "";
  const x = d3.scaleLinear().domain([0, 200]).range([0, 100]);
  const values = [
    ["Saved snapshot", old, "#546d82"],
    ["Airtable today", now, "#007c70"],
  ];
  for (let [label, v, c] of values)
    $("#changeChart").innerHTML +=
      "<div><span>" +
      label +
      '</span><div class="track"><div style="width:' +
      x(v) +
      "%;background:" +
      c +
      '"></div></div><b>' +
      money(v) +
      "</b></div>";
  $("#effect").innerHTML =
    "<b>" +
    (diff ? "Flag on · " + (diff > 0 ? "+" : "-") + money(Math.abs(diff)) : "Flag off · Amounts match") +
    "</b><p>" +
    (diff
      ? "Next entry would debit " +
        (diff > 0 ? "utilities and credit accounts payable" : "accounts payable and credit utilities") +
        " by " +
        money(Math.abs(diff)) +
        "."
      : "No new entry is needed. Change the amount again to see the next comparison.") +
    "</p><small>Journal history · " +
    past
      .map((v, i) =>
        !i ? "Original " + money(v) : (v > past[i - 1] ? "+ " : "- ") + money(Math.abs(v - past[i - 1])),
      )
      .join(" ") +
    " = " +
    money(old) +
    "</small>";
  $("#apply").disabled = !diff;
}
$("#amt").oninput = change;
$("#apply").onclick = () => {
  past.push(+$("#amt").value);
  change();
};
$("#reset").onclick = () => {
  past = [100];
  $("#amt").value = 125;
  change();
};
change();
let reversed = false,
  number = 2;
function flip() {
  const entries = [100, 25, 5].slice(0, number);
  const total = entries.reduce((sum, value) => sum + value, 0);
  $("#sides").innerHTML = entries
    .map(
      (v, i) =>
        '<div class="journalPair"><div><small>J' +
        (i + 1) +
        " · " +
        (i ? "Amount increase" : "Original bill") +
        "</small><b>Utilities debit " +
        money(v) +
        "</b><span>Payables credit " +
        money(v) +
        "</span></div>" +
        icon("arrow-right-left") +
        '<div class="offset">' +
        (reversed
          ? "<small>Reverses J" +
            (i + 1) +
            "</small><b>Utilities credit " +
            money(v) +
            "</b><span>Payables debit " +
            money(v) +
            "</span>"
          : "<span>Awaiting reversal</span>") +
        "</div></div>",
    )
    .join("");
  $("#net").textContent = reversed
    ? number + (number === 1 ? " offset" : " offsets") + " · Net owed $0"
    : "Total owed " + money(total);
  $("#flip").textContent = reversed ? "Reset example" : "Reverse bill";
  icons();
}
select(
  "#howMany",
  ["1", "2", "3"],
  (i) => {
    number = i + 1;
    reversed = false;
    flip();
  },
  1,
);
$("#flip").onclick = () => {
  reversed = !reversed;
  flip();
};
let closed = false,
  count = false;
function decision() {
  const needs = count || closed;
  $("#verdict").innerHTML =
    icon(needs ? "clipboard-list" : "circle-check") +
    "<div><b>" +
    (needs ? "For Review" : "Eligible to post") +
    "</b><p>" +
    (count
      ? "Count differences always need approval."
      : closed
        ? "A manager closed November. A reviewer must decide."
        : "November is open. The entry can keep its November date.") +
    "</p></div>";
  $("#verdict").className = needs ? "review" : "allowed";
}
select("#periodState", ["November is open", "November was closed"], (i) => {
  closed = i === 1;
  decision();
});
select("#periodChoice", ["Ordinary bill", "Inventory count difference"], (i) => {
  count = !!i;
  decision();
});
select("#openingChoice", ["Inventory on hand", "Customer deposit", "Loan balance"], (i) => {
  let a = ["On-hand inventory", "Customer deposits", "Loan payable"][i],
    e = "Opening Balance Equity";
  $("#openingBook").innerHTML =
    book(i ? e : a, i ? a : e, 500) +
    "<figcaption>" +
    [
      "An asset starts with a debit. The other side credits opening equity.",
      "Money held for a customer is a liability. It starts with a credit.",
      "The amount already owed starts as a credit. Future principal payments reduce the debt.",
    ][i] +
    " This example uses account 313.900 for the offset.</figcaption>";
});
const tour = [
  [
    "Income Statement",
    "Did we earn money over a period?",
    "Compare revenue and costs for a date range. Open an account to inspect the lines.",
    "income",
  ],
  [
    "Balance Sheet",
    "What did we own and owe on a date?",
    "See assets, liabilities and equity. An account balance includes opening amounts and posted activity.",
    "balance",
  ],
  [
    "Trial Balance",
    "Do both sides add up?",
    "Compare debits and credits across accounts. Matching totals alone cannot tell you whether a branch or account is right.",
    "trial",
  ],
  [
    "General Ledger",
    "Which entry made this number?",
    "Find a record by date, reference or account. Open the journal to see every line, its source and its status.",
    "ledger",
  ],
  [
    "T-Chart",
    "Which rule applies?",
    "Find a trigger, its debit and credit accounts, timing and whether a reversal is allowed.",
    "chart",
  ],
  [
    "Reconciliation",
    "Does the statement agree?",
    "Match bank or card activity to ledger payments. Resume a statement in progress and finish when the difference is zero.",
    "recon",
  ],
  [
    "Periods",
    "Does this need approval?",
    "Review pending entries, amount changes and the history of opening and closing months.",
    "periods",
  ],
  [
    "Monitoring",
    "Did a run finish?",
    "Under Maintenance, inspect sync attempts, posted journals and failures. An attempt can confirm an existing entry.",
    "monitoring",
  ],
  [
    "Issues",
    "What still needs investigation?",
    "Maintenance also keeps an issue list for follow-up, evidence and decisions. An issue is separate from a posting approval.",
    "issues",
  ],
];
select(
  "#pages",
  tour.map((a) => a[0]),
  (i) => {
    const [name, q, desc, file] = tour[i];
    $("#pageQuestion").textContent = q;
    $("#pageDescription").textContent = desc;
    $("#viewerTitle").textContent = name;
    $("#preview").alt = name + " dashboard with sample data";
    $("#preview").src = "/documentation/screens/" + file + ".jpg";
    $(".capture").setAttribute("aria-label", "Enlarge " + name + " screenshot");
  },
);
const viewer = $("#viewer");
function setZoom(zoomed) {
  $("#zoom").setAttribute("aria-pressed", String(zoomed));
  $("#zoom").textContent = zoomed ? "Fit page" : "Zoom in";
  viewer.classList.toggle("zoomed", zoomed);
  $(".pan").scrollTo(0, 0);
}
$("#enlarge").onclick = $(".capture").onclick = () => {
  const image = $(".pan img");
  image.alt = $("#preview").alt;
  image.src = $("#preview").src;
  viewer.showModal();
  setZoom(false);
};
$("#zoom").onclick = () => setZoom(!viewer.classList.contains("zoomed"));
$("#closeViewer").onclick = () => viewer.close();
viewer.onclick = (e) => { if (e.target === viewer) viewer.close(); };
const clues = [
  [
    "No attempt",
    "Airtable & T-Chart",
    "Check the record that owns the rule. A receipt may be marked Sent but still lack its payment date.",
    "Verify the date, status and run window. A record outside the filter may never appear as an attempt.",
  ],
  [
    "Failed attempt",
    "Maintenance → Monitoring",
    "Open Failures and read the message for the rule and source.",
    "Check whether a journal already exists before retrying. If only the reference failed, retry the link.",
  ],
  [
    "Pending journal",
    "Periods → Pending review",
    "Confirm the month and the reason for review. Count differences need approval even in an open month.",
    "Send the existing entry to an authorized reviewer. Repeating a sync will not approve it.",
  ],
  [
    "Old amount",
    "Periods → Amount adjustments",
    "Compare the current amount with the snapshot, then check the latest sync.",
    "If the linked amounts disagree, correct the source evidence before another amount check. Sync Ledger can recheck supported amount changes.",
  ],
  [
    "Posted but missing",
    "General Ledger → Entry details",
    "Check the journal’s date, status, branch and account against the report.",
    "A pending line stays out of statement totals. A blank branch only appears in Consolidated. A missing source link alone is not a reason to post again.",
  ],
];
select(
  "#clues",
  clues.map((a) => a[0]),
  (i) => {
    $("#answer").innerHTML =
      "<small>Where to look</small><h3>" +
      clues[i][1] +
      "</h3><p>" +
      clues[i][2] +
      '</p><div class="advice">' +
      icon("arrow-right") +
      "<p>" +
      clues[i][3] +
      "</p></div>";
    icons();
  },
);
const groups = {
  all: "All",
  invoice_entry: "Invoices",
  expense: "Expenses",
  payment: "Payments",
  inventory: "Inventory",
  manual: "Manual",
  other: "Other",
};
const note = {
  "STK-04A":
    "Eligible freight may add a separate Freight In line (922.000). A matched vendor return credit can clear pending returns.",
  "STK-01": "This is a commitment memo. It does not create a debit or credit journal.",
  "STK-12A": "A count shortage always goes to review.",
  "STK-12B": "A count overage always goes to review.",
  "INV-14": "Release is limited by the available deposit. Eligible freight is released first.",
  "EXP-06": "Payroll costs and employee deductions can produce several account lines.",
  "EXP-23":
    "Finance books the monthly accrual through MAN-01 as a debit to 005.103 and a credit to 241.300. The normal payment clears 241.300. Corrected historical payouts booked directly to 005.103 retain that account on replay.",
  "EXP-33":
    "Use the invoice date and gross amount before discounts. The linked legacy or expense account identifies the state. Use the invoice branch first, then Chicago for Illinois, Milwaukee for Wisconsin, or Minneapolis for Minnesota.",
  "EXP-34":
    "Use the payment date and the eligible share of the amount sent. Eligible early-payment discounts post separately under PAY-10.",
  "PAY-10":
    "For a state sales-tax invoice, use the invoice branch first, then the state indicated by the linked tax account.",
  "MAN-01":
    "For a monthly 13th-month payroll accrual, an approved direct journal debits 005.103 and credits 241.300.",
};
let category = "all",
  page = 0,
  per = 8;
function policy(r) {
  return !r.ready
    ? "Reference only"
    : r.code === "STK-01"
      ? "Tracking only"
      : r.code.startsWith("STK-12")
        ? "Approval required"
        : r.code === "MAN-01"
          ? "Approved direct entry"
          : "Implemented";
}
function render() {
  let mode = $("#codes").value,
    q = $("#needle").value.trim().toLowerCase();
  const list = rules
    .filter(
      (a) =>
        (category === "all" || a.cat === category) &&
        [a[mode], a.title, a.source, a.debit, a.credit, policy(a), note[a.code]]
          .join(" ")
          .toLowerCase()
          .includes(q),
    )
    .sort((a, b) => a[mode].localeCompare(b[mode]));
  const start = page * per;
  $("#found").textContent = list.length
    ? "Showing " +
      (start + 1) +
      " to " +
      Math.min(start + per, list.length) +
      " of " +
      list.length +
      " rules"
    : "No rules match. Try a different code or filter.";
  $("#table").innerHTML =
    '<div class="cols th"><span>Code</span><span>Trigger</span><span>Debit</span><span>Credit</span><span></span></div>' +
    list
      .slice(start, start + per)
      .map(
        (r) =>
          '<details><summary class="cols"><b>' +
          r[mode] +
          "</b><span>" +
          r.title +
          "</span><span>" +
          r.debit +
          "</span><span>" +
          r.credit +
          '</span></summary><div class="more"><strong>' +
          policy(r) +
          "</strong> · " +
          r.source +
          "<br>Dashboard " +
          r.code +
          " · Grouped guide " +
          r.group +
          "<br>" +
          (!r.ready
            ? "This closed-period example has no automated posting route."
            : r.rev
              ? "Reversal supported for eligible entries."
              : "Standard reversal unavailable.") +
          " " +
          (note[r.code] || "") +
          "</div></details>",
      )
      .join("") +
    '<div class="flex pager"><button class="quiet" id="clear">Clear filters</button><button id="prev" ' +
    (!page ? "disabled" : "") +
    '>Previous</button><button id="next" ' +
    (start + per >= list.length ? "disabled" : "") +
    ">Next</button></div>";
  for (let [id, d] of [
    ["prev", -1],
    ["next", 1],
  ])
    $("#" + id).onclick = () => {
      page += d;
      render();
      $("#directory").scrollIntoView();
    };
  $("#clear").onclick = () => {
    $("#needle").value = "";
    $("#categories button").click();
  };
}
select("#categories", Object.values(groups), (i) => {
  category = Object.keys(groups)[i];
  page = 0;
  render();
});
$("#needle").oninput = $("#codes").onchange = () => {
  page = 0;
  render();
};
let dialog = $("#dialog");
function search() {
  const q = $("#query").value.trim().toLowerCase();
  const hits = chapters.filter((a) =>
    (
      a.dataset.nav +
      " " +
      a.querySelector("h2").textContent +
      " " +
      (a.id === "directory" ? "" : a.textContent)
    )
      .toLowerCase()
      .includes(q),
  );
  const rr = q
    ? rules.filter((a) =>
        [a.code, a.title, a.source, a.debit, a.credit].join(" ").toLowerCase().includes(q),
      )
    : [];
  $("#results").innerHTML =
    hits.map((s) => '<a href="#' + s.id + '">' + s.dataset.nav + "</a>").join("") +
      rr
        .map((a) => '<a href="#directory" data-id="' + a.code + '">' + a.code + " · " + a.title + "</a>")
        .join("") || "<p>No matching chapter or rule.</p>";
}
$("#query").oninput = search;
$("#results").onclick = (e) => {
  const a = e.target.closest("a");
  if (!a) return;
  dialog.close();
  if (a.dataset.id) {
    $("#needle").value = a.dataset.id;
    $("#codes").value = "code";
    $("#categories button").click();
    $("#table details").open = true;
  }
};
$("#finder").onclick = () => {
  $("#query").value = "";
  search();
  dialog.showModal();
  $("#query").focus();
};
$("#close").onclick = () => dialog.close();
document.onkeydown = (e) => {
  if (e.key === "/" && !dialog.open && !viewer.open && !e.target.matches("input,select,textarea")) {
    e.preventDefault();
    $("#finder").click();
  }
  if (e.key === "Escape") menu.setAttribute("aria-expanded", false);
};
$("#copy").onclick = async () => {
  try {
    await navigator.clipboard.writeText($("#prompt").textContent);
    $("#copy").textContent = "Copied";
  } catch {
    let s = window.getSelection();
    s.selectAllChildren($("#prompt"));
    $("#copy").textContent = "Selected for copying";
  }
};
icons();
