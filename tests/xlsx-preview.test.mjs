// xlsx / csv 预览解析回归（v0.5.9）
// 手工构造合法 xlsx（zip + workbook/rels/sheet/sharedStrings），覆盖：
// 共享字符串、内联字符串、数字、布尔、空单元格跳列、多工作表、行列截断、CSV 引号。
import { deflateRawSync } from "node:zlib";
import { join } from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { parseXlsx, parseCsv } = require(join(import.meta.dirname, "..", "server", "lib", "xlsx.js"));

function assert(cond, label) {
  if (!cond) {
    console.error("FAIL:", label);
    process.exit(1);
  }
  console.log("ok -", label);
}

/** 最小 zip 写入器（store，不压缩；供测试构造 xlsx） */
function buildZip(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const f of files) {
    const nameBuf = Buffer.from(f.name, "utf8");
    const data = Buffer.from(f.data, "utf8");
    const comp = f.deflate ? deflateRawSync(data) : data;
    const method = f.deflate ? 8 : 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(comp.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    locals.push(local, nameBuf, comp);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(comp.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + comp.length;
  }
  const cdir = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cdir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cdir, eocd]);
}

const workbook = `<?xml version="1.0"?>
<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="销售数据" sheetId="1" r:id="rId1"/>
    <sheet name="汇总" sheetId="2" r:id="rId2"/>
  </sheets>
</workbook>`;
const rels = `<?xml version="1.0"?>
<Relationships>
  <Relationship Id="rId1" Type="worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="worksheet" Target="worksheets/sheet2.xml"/>
</Relationships>`;
const shared = `<?xml version="1.0"?>
<sst count="3">
  <si><t>一季度</t></si>
  <si><r><t>苹</t></r><r><t>果</t></r></si>
  <si><t>金额 &amp; 备注</t></si>
</sst>`;
// sheet1: A1 共享串, B1 共享串(富文本拼接), A2 数字, B2 空, D2 布尔, E2 内联串
const sheet1 = `<?xml version="1.0"?>
<worksheet><sheetData>
  <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c></row>
  <row r="2"><c r="A2"><v>123.45</v></c><c r="D2" t="b"><v>1</v></c><c r="E2" t="inlineStr"><is><t>内联文本</t></is></c></row>
</sheetData></worksheet>`;
const sheet2 = `<?xml version="1.0"?><worksheet><sheetData><row r="1"><c r="A1"><v>99</v></c></row></sheetData></worksheet>`;

const xlsx = buildZip([
  { name: "xl/workbook.xml", data: workbook, deflate: true },
  { name: "xl/_rels/workbook.xml.rels", data: rels },
  { name: "xl/sharedStrings.xml", data: shared, deflate: true },
  { name: "xl/worksheets/sheet1.xml", data: sheet1, deflate: true },
  { name: "xl/worksheets/sheet2.xml", data: sheet2 },
]);

const parsed = parseXlsx(xlsx);
assert(parsed.sheets.length === 2, "解析出 2 个工作表");
assert(parsed.sheets[0].name === "销售数据" && parsed.sheets[1].name === "汇总", "工作表名正确（含中文）");
const r1 = parsed.sheets[0].rows[0];
assert(r1[0] === "一季度", "共享字符串还原");
assert(r1[1] === "苹果", "富文本共享串拼接（多个 <t>）");
assert(r1[2] === "金额 & 备注", "XML 实体解码（&amp;）");
const r2 = parsed.sheets[0].rows[1];
assert(r2[0] === "123.45", "数字单元格原样保留（不擅自格式化）");
assert(r2[1] === "", "跳列时空单元格补空 （B2）");
assert(r2[3] === "TRUE", "布尔单元格 → TRUE");
assert(r2[4] === "内联文本", "inlineStr 单元格");
assert(parsed.sheets[1].rows[0][0] === "99", "第二个工作表独立解析");

// 日期格式：styles.xml 里 numFmtId=14（内置日期）→ 序列号应转成可读日期
const stylesXml = `<?xml version="1.0"?>
<styleSheet>
  <numFmts count="1"><numFmt numFmtId="176" formatCode="yyyy-mm-dd"/></numFmts>
  <cellXfs count="3">
    <xf numFmtId="0"/>
    <xf numFmtId="14"/>
    <xf numFmtId="176"/>
  </cellXfs>
</styleSheet>`;
const sheetDate = `<worksheet><sheetData><row r="1">
  <c r="A1" s="1"><v>45659</v></c>
  <c r="B1" s="2"><v>45660</v></c>
  <c r="C1" s="0"><v>45659</v></c>
  <c r="D1" s="1"><v>45749</v></c>
</row></sheetData></worksheet>`;
const dateXlsx = buildZip([
  { name: "xl/workbook.xml", data: `<workbook><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>` },
  { name: "xl/_rels/workbook.xml.rels", data: `<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>` },
  { name: "xl/styles.xml", data: stylesXml },
  { name: "xl/worksheets/sheet1.xml", data: sheetDate },
]);
const dateRows = parseXlsx(dateXlsx).sheets[0].rows[0];
assert(dateRows[0] === "2025-01-02", `内置日期格式（numFmtId=14）转可读日期，实际 ${dateRows[0]}`);
assert(dateRows[1] === "2025-01-03", `自定义日期格式（formatCode）转可读日期，实际 ${dateRows[1]}`);
assert(dateRows[2] === "45659", "无日期格式的数值保持原样");
assert(dateRows[3] === "2025-04-02", `另一个日期序列号换算，实际 ${dateRows[3]}`);

// 截断保护
const bigRows = Array.from({ length: 600 }, (_, i) => `<row r="${i + 1}"><c r="A${i + 1}"><v>${i}</v></c></row>`).join("");
const bigXlsx = buildZip([
  { name: "xl/workbook.xml", data: `<workbook><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>` },
  { name: "xl/_rels/workbook.xml.rels", data: `<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>` },
  { name: "xl/worksheets/sheet1.xml", data: `<worksheet><sheetData>${bigRows}</sheetData></worksheet>` },
]);
const big = parseXlsx(bigXlsx);
assert(big.sheets[0].rows.length === 500 && big.sheets[0].truncated === true, "超 500 行截断并标记");

// 非 zip 报错
let threw = false;
try { parseXlsx(Buffer.from("not a zip")); } catch { threw = true; }
assert(threw, "非 zip 抛错");

// CSV
const csv = parseCsv('名称,数量,备注\n苹果,10,"含,逗号"\n香蕉,5,"说""引号"""\n');
assert(csv.rows.length === 3, "CSV 行数");
assert(csv.rows[1][2] === "含,逗号", "CSV 引号内逗号");
assert(csv.rows[2][2] === '说"引号"', "CSV 转义双引号");
assert(csv.rows[0][0] === "名称", "CSV 表头");
const many = parseCsv(Array.from({ length: 600 }, (_, i) => `r${i}`).join("\n"));
assert(many.rows.length === 500 && many.truncated === true, "CSV 超 500 行截断");

console.log("\nXLSX PREVIEW TESTS PASSED");