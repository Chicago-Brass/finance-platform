const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const ts = require('typescript');

function load(file) {
  const module = { exports: {} };
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  new Function('require', 'module', 'exports', code)(name => name.startsWith('.') ? load(path.resolve(path.dirname(file), name + '.ts')) : require(name), module, module.exports);
  return module.exports;
}

test('Excel preserves cents and formats every money cell with dollars, parentheses and explicit zero', () => {
  const { reportToXlsx } = load(path.join(__dirname, 'export-excel.ts'));
  const report = {
    title: 'Balance Sheet', entity: 'Chicago Brass Inc.', periodLabel: 'As of Nov 3, 2026', basis: 'Accrual',
    columns: [{ key: 'amount', label: 'Amount', kind: 'amount' }], checks: [],
    lines: [0, 0.01, -0.72, 1254.6].map((value, index) => ({ id: String(index), label: String(index), depth: 0, kind: index === 3 ? 'grandTotal' : 'account', values: { amount: value } })),
  };
  const result = execFileSync('python3', ['-c', `
import io, json, sys, zipfile, xml.etree.ElementTree as ET
ns = {'x':'http://schemas.openxmlformats.org/spreadsheetml/2006/main'}
with zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())) as book:
    assert book.testzip() is None
    styles = ET.fromstring(book.read('xl/styles.xml'))
    formats = {n.attrib['numFmtId']:n.attrib['formatCode'] for n in styles.find('x:numFmts',ns)}
    xfs = list(styles.find('x:cellXfs',ns))
    sheet = ET.fromstring(book.read('xl/worksheets/sheet1.xml'))
    cells = [c for c in sheet.findall('.//x:c',ns) if c.find('x:v',ns) is not None]
    print(json.dumps({'values':[float(c.find('x:v',ns).text) for c in cells], 'formats':[formats[xfs[int(c.attrib['s'])].attrib['numFmtId']] for c in cells]}))
`], { input: Buffer.from(reportToXlsx(report)), encoding: 'utf8' });
  const actual = JSON.parse(result);
  assert.deepEqual(actual.values, [0, 0.01, -0.72, 1254.6]);
  assert.ok(actual.formats.every(format => format === '"$"#,##0.00;("$"#,##0.00);"$0.00"'));
});

function inspectWorkbook(bytes) {
  return JSON.parse(execFileSync('python3', ['-c', `
import io, json, sys, zipfile, xml.etree.ElementTree as ET
ns = {'x':'http://schemas.openxmlformats.org/spreadsheetml/2006/main'}
with zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())) as book:
    assert book.testzip() is None
    for filename in book.namelist():
        if filename.endswith(('.xml','.rels')):
            ET.fromstring(book.read(filename))
    styles = ET.fromstring(book.read('xl/styles.xml'))
    xfs = list(styles.find('x:cellXfs',ns))
    sheet = ET.fromstring(book.read('xl/worksheets/sheet1.xml'))
    workbook = ET.fromstring(book.read('xl/workbook.xml'))
    cells = {}
    for c in sheet.findall('.//x:c',ns):
        text = c.find('x:is/x:t',ns)
        number = c.find('x:v',ns)
        style = xfs[int(c.attrib.get('s',0))]
        align = style.find('x:alignment',ns)
        cells[c.attrib['r']] = {'type':c.attrib.get('t'), 'text':text.text if text is not None else None, 'value':number.text if number is not None else None, 'wrap':align is not None and align.attrib.get('wrapText') == '1'}
    print(json.dumps({'cells':cells, 'dimension':sheet.find('x:dimension',ns).attrib['ref'], 'pane':sheet.find('x:sheetViews/x:sheetView/x:pane',ns).attrib, 'pageSetup':sheet.find('x:pageSetup',ns).attrib, 'title':workbook.find('x:sheets/x:sheet',ns).attrib['name'], 'printTitles':workbook.find('x:definedNames/x:definedName',ns).text, 'formulas':len(sheet.findall('.//x:f',ns)), 'logo':book.read('xl/media/logo.png')[:8].hex()}))
`], { input: Buffer.from(bytes), encoding: 'utf8' }));
}

test('Excel keeps filtered scope explicit, wraps long labels and treats account text as text', () => {
  const { reportToXlsx } = load(path.join(__dirname, 'export-excel.ts'));
  const label = '=SUM(1,2) - A very long account label <with> & special "characters"\u0001';
  const report = {
    title: "Director's Income Statement", entity: 'Chicago Brass Inc.', periodLabel: 'Jan 1, 2026 to Dec 31, 2026', basis: 'Accrual',
    columns: [{ key: 'amount', label: 'Actual', sublabel: '2026', kind: 'amount' }, { key: 'share', label: 'Margin', kind: 'percent' }],
    checks: [{ ok: true, label: 'Balanced', detail: 'All accounts' }],
    lines: [
      { id: 'hidden', label: 'Hidden account', depth: 1, kind: 'account', values: { amount: 50, share: null } },
      { id: 'visible', label, depth: 1, kind: 'account', values: { amount: -0.01, share: 0.1234 } },
      { id: 'total', label: 'Total', depth: 0, kind: 'grandTotal', values: { amount: 49.99, share: null } },
    ],
  };
  const filtered = inspectWorkbook(reportToXlsx(report, report.lines.slice(1)));
  const allText = Object.values(filtered.cells).map(cell => cell.text).filter(Boolean);
  assert.ok(allText.includes('Some detail rows are hidden. Financial totals include all accounts.'));
  assert.ok(!allText.includes('Hidden account'));
  const labelCell = Object.values(filtered.cells).find(cell => cell.text === label.replace('\u0001',''));
  assert.equal(labelCell.type, 'inlineStr');
  assert.equal(labelCell.wrap, true);
  assert.equal(filtered.formulas, 0, 'labels beginning with equals never become Excel formulas');
  assert.equal(filtered.cells.B10.value, '-0.01');
  assert.equal(filtered.cells.C10.value, '0.1234');
  assert.equal(filtered.cells.B11.value, '49.99', 'filtering account rows does not recompute financial totals');
  assert.equal(filtered.cells.C11.value, null, 'missing percentage is a blank cell, not zero');
  assert.equal(filtered.cells.B9.text, 'Actual\n2026');
  assert.equal(filtered.title, report.title);
  assert.equal(filtered.printTitles, "'Director''s Income Statement'!$9:$9");
  assert.equal(filtered.pane.topLeftCell, 'B10');
  assert.equal(filtered.pageSetup.orientation, 'landscape');
  assert.equal(filtered.logo, '89504e470d0a1a0a');
  const complete = inspectWorkbook(reportToXlsx(report));
  assert.ok(!Object.values(complete.cells).some(cell => cell.text?.includes('Some detail rows are hidden')));
});

test('Full-year Excel includes every period, account and total rather than a viewport slice', () => {
  const { reportToXlsx } = load(path.join(__dirname, 'export-excel.ts'));
  const columns = Array.from({ length: 12 }, (_, index) => ({ key: `m${index + 1}`, label: `Month ${index + 1}`, kind: 'amount' })).concat({ key: 'total', label: 'Total', kind: 'amount' });
  const values = Object.fromEntries(columns.map((column,index) => [column.key, index === 12 ? 12.12 : 1.01]));
  const lines = Array.from({ length: 120 }, (_, index) => ({ id: String(index), label: `Account ${index + 1}`, depth: 0, kind: index === 119 ? 'grandTotal' : 'account', values }));
  const report = { title: 'Income Statement', entity: 'Chicago Brass Inc.', periodLabel: '2026', basis: 'Accrual', columns, lines, checks: [] };
  const actual = inspectWorkbook(reportToXlsx(report));
  assert.equal(actual.cells.A8.text, 'Account');
  assert.equal(actual.pageSetup.fitToWidth, '2');
  assert.equal(actual.printTitles, "'Income Statement'!$8:$8,'Income Statement'!$A:$A");
  assert.equal(actual.cells.N8.text, 'Total');
  assert.equal(actual.cells.A128.text, 'Account 120');
  assert.equal(actual.cells.N128.value, '12.12');
  assert.equal(Object.values(actual.cells).filter(cell => cell.value !== null).length, 120 * 13);
  assert.equal(actual.dimension, 'A1:N129');
});

test('Rows-only search exports omit aggregate rows and claims about full-report totals', () => {
  const { reportToXlsx } = load(path.join(__dirname, 'export-excel.ts'));
  const matching = {id:'bank',label:'Operating bank',accountCode:'112.100',kind:'account',depth:1,values:{amount:25.10}};
  const report = {title:'Balance Sheet',entity:'Chicago Brass Inc.',periodLabel:'2026',basis:'Accrual',columns:[{key:'amount',label:'2026',kind:'amount'}],
    lines:[{id:'assets',label:'Assets',kind:'section',depth:0,values:{}},matching,{id:'total',label:'Total assets',kind:'grandTotal',depth:0,values:{amount:99}}],
    checks:[{ok:true,label:'Balanced',detail:'All accounts'}]};
  const context = 'Monthly | Details | Search "Bank & Cash" | Matching accounts only';
  const scoped = inspectWorkbook(reportToXlsx(report, [], context));
  assert.equal(scoped.cells.A7.text, context);
  assert.equal(scoped.cells.A9.text, 'Account');
  assert.equal(scoped.cells.A10.text, 'No accounts match your search.');
  assert.equal(scoped.pageSetup.fitToWidth, '1');
  for (const lines of [[matching],[]]) {
    const book = inspectWorkbook(reportToXlsx(report,lines));
    const text = Object.values(book.cells).map(cell=>cell.text).filter(Boolean).join('\n');
    assert.match(text,/Only matching account rows are included\. Report totals are hidden\./);
    assert.doesNotMatch(text,/Some detail rows are hidden|Financial totals include|Total assets|Balanced/);
    assert.deepEqual(Object.values(book.cells).map(cell=>cell.value).filter(value=>value!==null),lines.length?['25.1']:[]);
  }
});

test('Current-view export preserves filter context, entry identifiers and numeric amounts', () => {
  const {tableToXlsx}=load(path.join(__dirname,'export-excel.ts'));
  const bytes=tableToXlsx('221.100 Customer Deposits',['Chicago','Side - credit'],[
    {label:'Entry #',width:12},{label:'Credit',width:16,currency:true},
  ],[['000042',12.34],['R000043',-1.01]],[['Visible totals',11.33]]);
  const xml=execFileSync('python3',['-c','import io,sys,zipfile; print(zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())).read("xl/worksheets/sheet1.xml").decode())'],{input:Buffer.from(bytes),encoding:'utf8'});
  assert.match(xml,/Side - credit/);
  assert.match(xml,/t="inlineStr"[^>]*><is><t[^>]*>000042<\/t>/);
  assert.match(xml,/<v>12\.34<\/v>/);
  assert.match(xml,/<v>-1\.01<\/v>/);
  assert.match(xml,/Visible totals[\s\S]*<v>11\.33<\/v>/);
});

test('Drawer exports keep blank columns and use native audit hyperlinks with short labels', () => {
  const {tableToXlsx}=load(path.join(__dirname,'export-excel.ts'));
  const columns=[
    {label:'Entry #',width:12},{label:'Client',width:28},{label:'Vendor',width:28},
    {label:'Credit',width:16,currency:true},{label:'Airtable Link',width:16,linkLabel:'Open Airtable'},
    {label:'Ledger Link',width:16,linkLabel:'Open Ledger'},
  ];
  const url='https://airtable.com/appExample/tblExample/recExample?detail=some-long-value&view=another-value';
  const ledger='https://finance.example/general-ledger?from=2026-12-01&to=2026-12-01&entry=42';
  const bytes=tableToXlsx('Fixed columns',[],columns,[
    ['000042',null,null,12.34,url,ledger],
    ['000043',undefined,undefined,-1.01,'javascript:alert(1)'],
    ['000044'],
  ]);
  const python=`
import io,sys,zipfile,xml.etree.ElementTree as ET
f=zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read()))
sheet=ET.fromstring(f.read("xl/worksheets/sheet1.xml"))
relationships=ET.fromstring(f.read("xl/worksheets/_rels/sheet1.xml.rels"))
s="{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
r="{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"
rows=sheet.find(s+"sheetData")
def cell(address):return sheet.find(".//"+s+"c[@r='"+address+"']")
assert [c.findtext(s+"is/"+s+"t") for c in rows.find(s+"row[@r='6']")]==["Entry #","Client","Vendor","Credit","Airtable Link","Ledger Link"]
for row in [7,8,9]:
 for column in ["B","C","E","F"]:
  assert cell(column+str(row)) is not None
assert cell("D7").findtext(s+"v")=="12.34"
assert cell("E7").findtext(s+"is/"+s+"t")=="Open Airtable"
assert not cell("E8").findtext(s+"is/"+s+"t")
assert not cell("E9").findtext(s+"is/"+s+"t")
links=sheet.find(s+"hyperlinks")
assert cell("F7").findtext(s+"is/"+s+"t")=="Open Ledger"
assert [link.attrib["ref"] for link in links]==["E7","F7"]
for hyperlink in links:
 link=next(item for item in relationships if item.attrib["Id"]==hyperlink.attrib[r+"id"])
 assert link.attrib["TargetMode"]=="External"
 print(link.attrib["Target"])
`;
  assert.deepEqual(execFileSync('python3',['-c',python],{input:Buffer.from(bytes),encoding:'utf8'}).trim().split('\n'),[url,ledger]);
});

test('Drawer workbook formats long values, date cells, link columns and totals independently', () => {
  const {tableToXlsx}=load(path.join(__dirname,'export-excel.ts'));
  const columns=[
    {label:'Source record',width:16,wrap:true},{label:'Date',width:16,date:true},
    {label:'Amount',width:16,currency:true},{label:'Ledger Link',width:16,linkLabel:'Open Ledger'},
  ];
  const bytes=tableToXlsx('Account activity',['FY2026 | Chicago'],columns,[
    ['An invoice name long enough to wrap across the cell','2026-12-01',17.03,'https://finance.example/general-ledger?entry=42'],
    ['Another invoice','2026-12-02',-1.01,null],
  ],[['Visible totals',null,16.02]]);
  const python=`
import io,sys,zipfile,xml.etree.ElementTree as ET
f=zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read()))
sheet=ET.fromstring(f.read("xl/worksheets/sheet1.xml"))
styles=ET.fromstring(f.read("xl/styles.xml"))
s="{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
xfs=styles.find(s+"cellXfs")
def cell(address): return sheet.find(".//"+s+"c[@r='"+address+"']")
def style(address): return xfs[int(cell(address).attrib["s"])]
assert [m.attrib["ref"] for m in sheet.find(s+"mergeCells")]==["A4:D4","A5:D5"]
assert sheet.find(".//"+s+"pane").attrib["topLeftCell"]=="A8"
assert float(sheet.find(".//"+s+"row[@r='8']").attrib["ht"])>18
assert style("A8").find(s+"alignment").attrib["wrapText"]=="1"
assert int(style("B8").attrib["numFmtId"])==167
assert cell("B8").findtext(s+"v")=="46357"
assert style("C8").find(s+"alignment").attrib["horizontal"]=="right"
assert style("D8").find(s+"alignment").attrib["horizontal"]=="center"
assert cell("D8").findtext(s+"is/"+s+"t")=="Open Ledger"
assert style("D9").attrib["fillId"]=="4"
assert style("D10").attrib["fillId"]=="3" and style("D10").attrib["borderId"]=="1"
assert cell("C10").findtext(s+"v")=="16.02"
assert sheet.find(s+"pageSetup").attrib["orientation"]=="landscape"
`;
  execFileSync('python3',['-c',python],{input:Buffer.from(bytes)});
});

test('statement filenames distinguish the selected income basis and preserve balance sheet names', () => {
  const { exportTitle } = load(path.join(__dirname, 'export-title.ts'));
  const accrual = 'Accrual basis - Posted ledger actuals';
  for (const title of ['Income Statement', 'Income Statement (summary)']) {
    assert.equal(exportTitle({ title, basis: 'Converted - other accounts at posted amounts' }), title + ' Converted');
    assert.equal(exportTitle({ title, basis: accrual }), title + ' Original');
    assert.equal(exportTitle({ title, basis: 'Delivered - other accounts at posted amounts' }), title + ' Delivered');
  }
  for (const title of ['Balance Sheet', 'Balance Sheet (summary)']) {
    assert.equal(exportTitle({ title, basis: accrual }), title);
  }
});
