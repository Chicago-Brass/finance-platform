import { test } from "node:test";
import assert from "node:assert/strict";
import { expenseWorkerFields, paymentWorkerFields } from "../definitions.ts";
import { productBill, productBillForSettlement, productDiscounts, productPayment, productSettlement, splitProductCost } from "./product-branches.ts";

test("a vendor payment uses the booked stock bill and its freight", async () => {
  const invoice = { value: () => -5 };
  const history = [
    { source: "bill", rule: "STK-04B", account: "131.300", branch: "Chicago", cents: 10_000 },
    { source: "bill", rule: "STK-04B", account: "922.000", branch: "Overhead", cents: 1_000 },
  ];
  const booked = await productBillForSettlement({}, invoice, history);
  assert.equal(booked.net, 10_500);
  assert.deepEqual(productSettlement(booked, 10_500, [{ branch: "Chicago", cents: 500 }]), [
    { branch: "Chicago", cents: 9500 }, { branch: "Overhead", cents: 1000 },
  ]);
});

test("Display settlements use the booked branch for both Display accounts", async () => {
  for (const account of ["143.300", "006.005"]) {
    const bill = await productBillForSettlement({}, { value: () => 0 }, [
      { source: "bill", rule: "EXP-15", account, branch: "Milwaukee", cents: 10_000 },
    ]);
    assert.equal(bill.display, true);
    assert.deepEqual(productSettlement(bill, bill.net), [{ branch: "Milwaukee", cents: 10_000 }]);
  }
  const standardBill = await productBillForSettlement({}, { value: () => 0 }, [
    { source: "bill", rule: "EXP-15", account: "143.300", branch: "Chicago", cents: 0 },
    { source: "bill", rule: "EXP-15", account: "004.010", branch: "Chicago", cents: 67_556 },
  ]);
  assert.equal(standardBill.display, false);
  assert.equal(standardBill.net, 67_556);
});

test("vendor cost follows the quantities assigned to each branch, including odd cents", () => {
  const weights = [{ branch: "Chicago", cents: 2 }, { branch: "Milwaukee", cents: 3 }];
  const shares = splitProductCost(78541, weights);
  assert.deepEqual(Object.fromEntries(shares.map(row => [row.branch, row.cents])), { Chicago: 31416, Milwaukee: 47125 });
  assert.equal(shares.reduce((sum, row) => sum + row.cents, 0), 78541);
});

test("a PO line with conflicting branch quantities leaves its cost unassigned", async () => {
  const { INVOICE_FIELDS: I, TABLES: T } = expenseWorkerFields;
  const link = id => [{id}];
  const record = (id, fields) => ({ id, value: field => fields[field], text: field => fields[field] ?? "" });
  const first = "recAAAAAAAAAAAAAA", second = "recBBBBBBBBBBBBBB";
  const invoice = record("bill", {[I.amount]: 70, [I.purchaseOrders]: link("po")});
  const client = {
    async readRecords(table) {
      return table === T.purchaseOrders ? [record("po", {fldSjPb6jFHcEFx0E:"native-order"})] : [];
    },
    async readSourceRecords(_base,table) {
      const data = {
        tbluu8xLl2sH5K6Bl:[{id:"native-order",fields:{fldwQapzS10261spQ:["line"]}}],
        tblWJa1fBZ5N3Gr2R:[{id:"line",fields:{fldMSFjEYFAPyvdFm:4,fldYT5FkehyvLTnqM:70,fldzO8j3mmHX4Nu8l:[first,second]}}],
        tblwb6hTGQddUcwv3:[{id:first,fields:{fldHZ8qlXNldUYKLl:3,fld3wDEBWG7ajWbxv:["chicago"]}},
          {id:second,fields:{fldHZ8qlXNldUYKLl:2,fld3wDEBWG7ajWbxv:["milwaukee"]}}],
        tblm091Iu5d3IPfaK:[{id:"chicago",fields:{fldO3BsLQyMHkSOIJ:["Chicago"]}},
          {id:"milwaukee",fields:{fldO3BsLQyMHkSOIJ:["Milwaukee"]}}],
      };
      return data[table];
    },
  };
  assert.deepEqual((await productBill(client, invoice)).cost, [{branch:null,cents:7000}]);
});

test("payment clears product and freight payable by branch and keeps the original cash total", () => {
  const bill = { gross: 151655, net: 151655, cost: [{ branch: "Chicago", cents: 31416 }, { branch: "Milwaukee", cents: 118239 }], freight: 2000 };
  assert.deepEqual(productSettlement(bill, bill.net), [...bill.cost, { branch: "Overhead", cents: 2000 }]);
  const first = productSettlement(bill, 50000);
  const last = productSettlement(bill, 101655, first);
  for (const { branch, cents } of [...bill.cost, { branch: "Overhead", cents: 2000 }]) {
    assert.equal([...first, ...last].filter(row => row.branch === branch).reduce((sum,row) => sum + row.cents,0), cents);
  }
});

test("a known discount reduces its payable branch and preserves overhead freight", () => {
  const bill = { gross: 12000, net: 11000, cost: [{ branch: "Chicago", cents: 11500 }], freight: 500 };
  const discounts = [{ branch: "Chicago", cents: 1000 }];
  assert.deepEqual(productSettlement(bill, 11000, discounts), [{ branch: "Chicago", cents: 10500 }, { branch: "Overhead", cents: 500 }]);
  assert.deepEqual(productSettlement(bill, 11001, discounts), [
    { branch: null, cents: 1 }, { branch: "Chicago", cents: 10500 }, { branch: "Overhead", cents: 500 },
  ]);
});


test("recorded mixed-branch discount follows merchandise and keeps the freight payable intact", async () => {
  const value = fields => ({ value: id => fields[id], text: id => fields[id] ?? "" });
  const invoice = { id: "bill" };
  const bill = { cost: [{ branch: "Chicago", cents: 964 }, { branch: "Milwaukee", cents: 32960 }],
    freight: 1600, gross: 35524, net: 35185 };
  const line = { id: "discount", ...value({ fldchdpL3w2aXfm4P: "Discount", fldU0H6S3D9uAFwBs: "Applied",
    fldkhhHCD2qKD71rI: -3.39, fldZpOBUbuVJbuaOG: [{ id: invoice.id }] }) };
  const client = {
    async readRecord(table) {
      return table === "tblvXOX5dTdz1YuTo" ? value({ fldzCPqcKH1RjGsQP: "original" }) :
        value({ fldF0uqCMkPgwuIes: [{ id: line.id }], fldlznaHh9vg5NfRW: [0.01], fldxrIWmy2nNlMTKo: [{ id: "mirror" }] });
    },
    async readRecords() { return [line]; },
    async readSourceRecords() { return [{ fields: { fldYon5TsUvZbNmRr: ["No"] } }]; },
  };
  const discounts = await productDiscounts(client, invoice, bill);
  assert.deepEqual(Object.fromEntries(discounts[0].shares.map(x => [x.branch, x.cents])), { Chicago: 10, Milwaukee: 329 });
  assert.deepEqual(productSettlement(bill, 35185, discounts[0].shares),
    [{ branch: "Chicago", cents: 954 }, { branch: "Milwaukee", cents: 32631 }, { branch: "Overhead", cents: 1600 }]);
  client.readSourceRecords = async () => [{ fields: {} }];
  assert.deepEqual(await productDiscounts(client, invoice, bill), discounts);
});


test("bill-specific freight is counted once and shared PO freight is never inferred across bills", async () => {
  const { INVOICE_FIELDS: I, TABLES: T } = expenseWorkerFields;
  const record = (id, fields) => ({ id, value: field => fields[field], text: field => fields[field] ?? "" });
  const L = paymentWorkerFields.LINE_FIELDS;
  let freightAmount = 0, freightOwners = [{ id: "final" }];
  const bill = (id, amount, lineFreight, purchaseOrders = [{ id: "po" }]) => record(id, {
    [I.lines]: lineFreight ? [{ id: "freight" }] : [], [I.amount]: amount, [I.lineFreight]: lineFreight, [I.poFreight]: 834.76,
    [I.poTotal]: 9642.26, [I.purchaseOrders]: purchaseOrders,
  });
  let owners = [{ id: "deposit" }, { id: "final" }];
  let otherOwners = [];
  const client = {
    async readRecords(table, ids) {
      if (table === T.lines) return ids.map(id => record(id, {
        [L.accounts]: [{ id: "recTt7QryOOrXejhg" }], [L.invoices]: freightOwners, [L.amount]: freightAmount,
      }));
      return table === T.purchaseOrders ? [record("po", {
        fldMH4h278hsKVkLB: owners, fldA783xxyAAIqBYE: otherOwners,
      })] : [];
    },
    async readSourceRecords() { return []; },
  };
  const deposit = await productBill(client, bill("deposit", 4403.75, 0));
  freightAmount = 834.76;
  const final = await productBill(client, bill("final", 5238.51, 834.76));
  assert.deepEqual([deposit.freight, final.freight], [0, 83476]);
  assert.equal(deposit.cost[0].cents + final.cost[0].cents, 880750);
  assert.equal((await productBill(client, bill("final", 5238.51, 0))).freight, 0);
  freightOwners = [{ id: "deposit" }, { id: "final" }];
  await assert.rejects(productBill(client, bill("final", 5238.51, 834.76)), /exactly one bill/);
  await assert.rejects(productBill(client, bill("deposit", 4403.75, 834.76)), /exactly one bill/);
  freightOwners = [{ id: "final" }];
  await assert.rejects(productBill(client, bill("final", 5238.51, 834.77)), /does not match/);

  // A second bill through either reciprocal field disqualifies the PO rollup.
  owners = [{ id: "final" }];
  otherOwners = [{ id: "deposit" }];
  assert.equal((await productBill(client, bill("final", 9642.26, 0))).freight, 0);

  otherOwners = [{ id: "final" }];
  assert.equal((await productBill(client, bill("final", 9642.26, 0))).freight, 83476);
  assert.equal((await productBill(client, bill("final", 9642.27, 0))).freight, 0);
  assert.equal((await productBill(client, bill("final", 9642.26, 0, [{ id: "po" }, { id: "second-po" }]))).freight, 0);
  freightAmount = -2;
  assert.equal((await productBill(client, bill("final", -10, -2, []))).freight, -200);
  freightAmount = 11;
  await assert.rejects(productBill(client, bill("final", 10, 11)), /Billed freight must fit/);
});

test("cash installments use the same purchase branch proportions and clear prior rounding", () => {
  const bill = { gross: 999, net: 999, cost: [{ branch: "Chicago", cents: 334 }, { branch: "Milwaukee", cents: 665 }], freight: 0 };
  const amounts = [200, 200, 200, 399];
  const totals = new Map();
  const booked = [];
  for (const amount of amounts) {
    const shares = productSettlement(bill, amount, booked);
    booked.push(...shares);
    assert.equal(shares.reduce((sum,row)=>sum+row.cents,0),amount);
    for (const {branch,cents} of shares) totals.set(branch,(totals.get(branch)??0)+cents);
  }
  assert.deepEqual(Object.fromEntries(totals),{Chicago:334,Milwaukee:665});
});

test("late discount and changed PO data cannot replace the posted splits of an earlier installment", async () => {
  const record = (id, fields) => ({ id, value: field => fields[field], text: field => fields[field]?.name ?? fields[field] ?? "" });
  const link = id => [{id}];
  const invoice = record("bill", { fld9UHq6aOrCVzmwL:1, fldeNFOgl9OBHPlNm:link("first"),
    fldsPglrh1E185nU4:-20, fldF0uqCMkPgwuIes:link("discount") });
  const first = record("first", {fldhP2S68pT3XkZmX:50, fld0mYG8IMrDaNzdE:"2026-02-01",
    fld03L3JpNZBLauEC:true, [expenseWorkerFields.PAYMENT_FIELDS.recordType]:"Regular Payment",
    fldzPDwsJ1ZT2tVIs:link("bill")});
  const final = record("final", {fldhP2S68pT3XkZmX:30, fld0mYG8IMrDaNzdE:"2026-02-02"});
  const discount = record("discount", { fldchdpL3w2aXfm4P:"Discount", fldU0H6S3D9uAFwBs:"Applied",
    fldkhhHCD2qKD71rI:-20, fldsFZDt02KMY4hq1:"2026-02-02", fldZpOBUbuVJbuaOG:link("bill") });
  const client = {
    async readRecords(table) { return table==="tblR61NG9i0giid28" ? [first] : table==="tblV26TC0f6CKDneL" ? [discount] : [invoice]; },
    async readRecord() { return invoice; },
  };
  const row = (source,rule,account,branch,cents) => ({source,rule,account,branch,cents});
  const history = [
    row("bill","EXP-15","004.010","Chicago",6000), row("bill","EXP-15","004.010","Milwaukee",2000),
    row("bill","EXP-15","922.000","Overhead",2000), row("first","EXP-16","211.100","Chicago",3000),
    row("first","EXP-16","211.100","Milwaukee",1000), row("first","EXP-16","211.100","Overhead",1000),
  ];
  const [{shares}] = await productPayment(client, final, [invoice], [invoice], async () => history);
  assert.deepEqual(shares,[{branch:"Chicago",cents:1500},{branch:"Milwaukee",cents:500},{branch:"Overhead",cents:1000}]);
});

test("unmatched signed Return PO bills cannot credit product cost again", async () => {
  const { INVOICE_FIELDS: I, PURCHASE_ORDER_FIELDS: PO } = expenseWorkerFields;
  const invoice = { value: key => ({ [I.amount]: -50, [I.purchaseOrders]: [{ id: "po" }] })[key] };
  const client = { readRecords: async () => [{ text: key => key === PO.type ? "Return PO" : "" }] };
  await assert.rejects(productBill(client, invoice), /131\.400/);
  const bill = await productBillForSettlement({}, invoice, [
    { source: "bill", rule: "STK-04A", account: "131.400", branch: "Chicago", cents: -5000 },
  ]);
  assert.deepEqual(bill.cost, [{ branch: "Chicago", cents: -5000 }]);
  assert.equal(bill.net, -5000);
});
