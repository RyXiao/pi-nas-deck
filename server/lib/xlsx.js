// xlsx 预览：零依赖解析（复用 zip.js）→ 每张工作表一个二维数组。
// xlsx 结构：xl/workbook.xml（sheet 名 + r:id）、xl/_rels/workbook.xml.rels（rId→目标）、
// xl/worksheets/sheetN.xml（单元格）、xl/sharedStrings.xml（共享字符串池）。
// 单元格类型：t="s" 共享字符串（<v> 是索引）；t="inlineStr"（<is><t>）；t="str" 公式结果；
// t="b" 布尔；其余按数字原样输出（Excel 日期是序列号，这里不做格式化，原样显示）。
// 上限：单表 ≤500 行 × 60 列，超限截断并标记（防止巨大表格拖垮浏览器）。

import { readZipEntries } from "./zip.js";

const MAX_ROWS = 500;
const MAX_COLS = 60;

// Excel 内置日期格式编号（关键子集；自定义格式另行识别 formatCode）
const BUILTIN_DATE_FMT = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58]);

/** 解析 styles.xml → 每个 cellXfs 索引是否为日期格式。 */
function parseStyleDateFlags(stylesXml) {
  if (!stylesXml) return [];
  const custom = new Map();
  for (const m of stylesXml.matchAll(/<numFmt[^>]*numFmtId="(\d+)"[^>]*formatCode="([^"]*)"/g)) {
    // 去掉引号内文本、颜色段与转义后，剩 y/m/d/h/s 即视为日期/时间格式
    const code = m[2].replace(/"[^"]*"/g, "").replace(/\[[^\]]*\]/g, "").replace(/\\./g, "");
    custom.set(Number(m[1]), /[ymdhs]/i.test(code));
  }
  const flags = [];
  const cellXfs = /<cellXfs[^>]*>([\s\S]*?)<\/cellXfs>/.exec(stylesXml);
  for (const m of (cellXfs?.[1] || "").matchAll(/<xf\b[^>]*>/g)) {
    const idMatch = /\bnumFmtId="(\d+)"/.exec(m[0]);
    const id = idMatch ? Number(idMatch[1]) : 0;
    flags.push(BUILTIN_DATE_FMT.has(id) || custom.get(id) === true);
  }
  return flags;
}

/** Excel 序列号 → YYYY-MM-DD（含时间时追加 HH:MM）；超出合理范围或非数字时返回 null。 */
function excelSerialToDate(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 1 || n > 2958465) return null; // 1900-01-01 ~ 9999-12-31
  const ms = Math.round((n - 25569) * 86400 * 1000); // 25569 = 1970-01-01 的 Excel 序列号
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return null;
  const iso = d.toISOString();
  const date = iso.slice(0, 10);
  const hasTime = n % 1 !== 0;
  return hasTime ? `${date} ${iso.slice(11, 16)}` : date;
}

/** 列字母（A、AB）→ 从 0 开始的索引。 */
function colIndex(ref) {
  const letters = String(ref).replace(/[^A-Z]/gi, "").toUpperCase();
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

function decodeXmlText(s) {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, c) => String.fromCodePoint(Number(c)))
    .replace(/&#x([0-9a-f]+);/gi, (_, c) => String.fromCodePoint(parseInt(c, 16)))
    .replace(/&amp;/g, "&");
}

/** 取 <si>/<is> 里的文本（富文本会被拆成多个 <t>，直接拼接）。 */
function joinTexts(xml) {
  const parts = [...xml.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((m) => decodeXmlText(m[1]));
  return parts.join("");
}

function parseSharedStrings(xml) {
  if (!xml) return [];
  const out = [];
  // 每个 <si> 是一条共享字符串（可能含多个 <t>）
  for (const m of xml.matchAll(/<si[^>]*>([\s\S]*?)<\/si>/g)) out.push(joinTexts(m[1]));
  return out;
}

function parseSheet(xml, shared, dateStyles = []) {
  const rows = [];
  let maxRow = 0;
  let maxCol = 0;
  let truncated = false;
  // <row r="n"> ... </row>
  for (const rowMatch of xml.matchAll(/<row[^>]*?(\/>|>([\s\S]*?)<\/row>)/g)) {
    const rowBody = rowMatch[2] || "";
    const cells = [];
    for (const cellMatch of rowBody.matchAll(/<c([^>]*)>([\s\S]*?)<\/c>|<c([^>]*)\/>/g)) {
      const attrs = cellMatch[1] || cellMatch[3] || "";
      const body = cellMatch[2] || "";
      const refMatch = /\br="([A-Z]+\d+)"/i.exec(attrs);
      const idx = refMatch ? colIndex(refMatch[1]) : cells.length;
      if (idx >= MAX_COLS) {
        truncated = true;
        continue;
      }
      const type = (/\bt="([^"]+)"/.exec(attrs) || [])[1] || "";
      const styleIdx = Number((/\bs="(\d+)"/.exec(attrs) || [])[1]);
      let value = "";
      if (type === "s") {
        const v = /<v>([\s\S]*?)<\/v>/.exec(body);
        const i = v ? Number(v[1]) : -1;
        value = Number.isInteger(i) && i >= 0 ? shared[i] ?? "" : "";
      } else if (type === "inlineStr") {
        const is = /<is[^>]*>([\s\S]*?)<\/is>/.exec(body);
        value = is ? joinTexts(is[1]) : "";
      } else if (type === "str") {
        const v = /<v>([\s\S]*?)<\/v>/.exec(body);
        value = v ? decodeXmlText(v[1]) : "";
      } else if (type === "b") {
        const v = /<v>([\s\S]*?)<\/v>/.exec(body);
        value = v && v[1].trim() === "1" ? "TRUE" : "FALSE";
      } else {
        const v = /<v>([\s\S]*?)<\/v>/.exec(body);
        const raw = v ? decodeXmlText(v[1]) : "";
        // 数值单元格如果绑定日期格式，转成可读日期（否则显示 45659 这种序列号）
        if (raw && Number.isInteger(styleIdx) && dateStyles[styleIdx]) {
          value = excelSerialToDate(raw) ?? raw;
        } else value = raw;
      }
      while (cells.length < idx) cells.push("");
      cells[idx] = value;
      if (idx + 1 > maxCol) maxCol = idx + 1;
    }
    if (rows.length >= MAX_ROWS) {
      truncated = true;
      break;
    }
    rows.push(cells);
    maxRow++;
  }
  return { rows, maxCol, truncated };
}

/**
 * 解析 xlsx Buffer。
 * @returns {{sheets: Array<{name: string, rows: string[][], truncated: boolean}>}}
 */
export function parseXlsx(buffer) {
  // 先读「小」文件探出工作表清单，再按需读取每个表
  const meta = readZipEntries(buffer, ["xl/workbook.xml", "xl/_rels/workbook.xml.rels", "xl/sharedStrings.xml", "xl/styles.xml"], "xlsx 文件");
  const workbookBuf = meta.get("xl/workbook.xml");
  if (!workbookBuf) throw new Error("xlsx 缺少 xl/workbook.xml");
  const workbookXml = workbookBuf.toString("utf8");
  const shared = parseSharedStrings(meta.get("xl/sharedStrings.xml")?.toString("utf8"));
  const dateStyles = parseStyleDateFlags(meta.get("xl/styles.xml")?.toString("utf8"));

  // rId → 目标路径
  const rels = new Map();
  const relXml = meta.get("xl/_rels/workbook.xml.rels")?.toString("utf8") || "";
  for (const m of relXml.matchAll(/<Relationship[^>]*Id="([^"]+)"[^>]*Target="([^"]+)"/g)) {
    let target = m[2];
    if (!target.startsWith("xl/")) target = `xl/${target.replace(/^\.\.\//, "").replace(/^\//, "")}`;
    rels.set(m[1], target);
  }

  const order = [];
  for (const m of workbookXml.matchAll(/<sheet\b([^>]*)\/?>/g)) {
    const attrs = m[1];
    const name = decodeXmlText((/\bname="([^"]*)"/.exec(attrs) || [])[1] || "Sheet");
    const rid = (/\br:id="([^"]+)"/.exec(attrs) || [])[1] || "";
    order.push({ name, target: rels.get(rid) || "" });
  }

  // 兜底：workbook 里没有 r:id 时按 sheet1..N 顺序取
  const targets = order.map((s, i) => s.target || `xl/worksheets/sheet${i + 1}.xml`);
  const sheetsXml = readZipEntries(buffer, targets, "xlsx 文件");
  const sheets = [];
  for (let i = 0; i < targets.length; i++) {
    const xml = sheetsXml.get(targets[i])?.toString("utf8") || "";
    const parsed = parseSheet(xml, shared, dateStyles);
    sheets.push({ name: order[i]?.name || `Sheet${i + 1}`, rows: parsed.rows, truncated: parsed.truncated });
  }
  return { sheets, rowLimit: MAX_ROWS, colLimit: MAX_COLS };
}

/**
 * 嗅探“伪装的表格”：有些系统导出的 .xls/.xlsx 实际是 HTML 或 XML Spreadsheet，
 * 二进制 zip 解析必然失败。返回 "html" | "xml" | null。
 */
export function sniffDisguisedSheet(buffer) {
  const head = buffer.subarray(0, 512).toString("utf8").replace(/^\uFEFF/, "").trimStart().toLowerCase();
  if (head.startsWith("<!doctype html") || head.startsWith("<html") || head.includes("<table")) return "html";
  if (head.startsWith("<?xml")) return "xml";
  return null;
}

/** 极简 CSV → 二维数组（预览用：支持引号包裹与转义双引号）。 */
export function parseCsv(text, maxRows = MAX_ROWS) {
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;
  let truncated = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else inQuotes = false;
      } else field += ch;
      continue;
    }
    if (ch === '"') inQuotes = true;
    else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      field = "";
      if (rows.length >= maxRows) {
        truncated = true;
        break;
      }
      rows.push(row);
      row = [];
    } else field += ch;
  }
  if (!truncated && (field !== "" || row.length)) {
    row.push(field);
    rows.push(row);
  }
  return { rows, truncated };
}