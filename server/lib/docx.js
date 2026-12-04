// docx 文本提取：零依赖 zip 读取（见 ./zip.js）+ word/document.xml 去标签。
// docx 是 zip（word/document.xml 存正文）。
import { readZipEntries } from "./zip.js";

/** 从 docx Buffer 提取纯文本；非 zip / 缺 document.xml 时抛错。 */
export function extractDocxText(buffer) {
  const entries = readZipEntries(buffer, ["word/document.xml"], "docx 文件");
  const xml = entries.get("word/document.xml");
  if (!xml) throw new Error("docx 缺少 word/document.xml");
  return docxXmlToText(xml.toString("utf8"));
}

/** document.xml → 纯文本：段落换行、tab 保留、去全部标签、解实体。 */
export function docxXmlToText(xml) {
  return xml
    .replace(/<w:tab[^>]*\/>/g, "\t")
    .replace(/<w:br[^>]*\/>/g, "\n")
    .replace(/<\/w:p>/g, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&amp;/g, "&") // &amp; 必须最后解，防二次解码
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * 结构化解析 document.xml → 块列表（标题/段落/表格），用于富预览。
 * 块形状：
 *   { type: "h", level: 1..6, runs: [{text, bold?, italic?}] }
 *   { type: "p", runs: [...] }
 *   { type: "table", rows: [[{runs:[...]}]] }
 * 说明：不做编号列表/脚注/图片（需要 numbering.xml、rels、媒体流，收益低）。
 */
export function extractDocxBlocks(buffer) {
  const entries = readZipEntries(buffer, ["word/document.xml"], "docx 文件");
  const xml = entries.get("word/document.xml");
  if (!xml) throw new Error("docx 缺少 word/document.xml");
  return docxXmlToBlocks(xml.toString("utf8"));
}

function xmlDecode(s) {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, c) => String.fromCodePoint(Number(c)))
    .replace(/&amp;/g, "&");
}

/** 段落里的 run：<w:r> 带 <w:b/> / <w:i/> 标记，文本在 <w:t>。 */
function parseRuns(paragraphXml) {
  const runs = [];
  for (const m of paragraphXml.matchAll(/<w:r(?:\s[^>]*)?>([\s\S]*?)<\/w:r>/g)) {
    const body = m[1];
    const texts = [...body.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)].map((x) => xmlDecode(x[1]));
    let text = texts.join("");
    if (!text) continue;
    // 粗体/斜体标记在 <w:rPr> 里
    const rPr = /<w:rPr>([\s\S]*?)<\/w:rPr>/.exec(body)?.[1] || "";
    runs.push({ text, bold: /<w:b\/>|<w:b\s[^>]*\/>/.test(rPr) || undefined, italic: /<w:i\/>|<w:i\s[^>]*\/>/.test(rPr) || undefined });
  }
  return runs;
}

/** 标题级别：pStyle 为 Heading1..6 或 中文样式名（标题 1）。 */
function headingLevel(paragraphXml) {
  const style = /<w:pStyle\s+w:val="([^"]+)"/.exec(paragraphXml)?.[1] || "";
  const m = /^heading\s*(\d)$/i.exec(style) || /^(\d)$/.exec(style);
  if (m) return Math.min(6, Math.max(1, Number(m[1])));
  const cn = /^(?:标题|標題)\s*(\d)$/.exec(style);
  if (cn) return Math.min(6, Math.max(1, Number(cn[1])));
  return 0;
}

export function docxXmlToBlocks(xml) {
  const blocks = [];
  // 顶层顺序遍历：段落与表格（表格内部段落不再单独输出）
  const body = /<w:body>([\s\S]*)<\/w:body>/.exec(xml)?.[1] ?? xml;
  let idx = 0;
  while (idx < body.length) {
    const pAt = body.indexOf("<w:p", idx);
    const tAt = body.indexOf("<w:tbl", idx);
    // 找不到任何一个 → 结束
    if (pAt < 0 && tAt < 0) break;
    // 取更靠前的那个（表格优先处理为整体）
    const useTable = tAt >= 0 && (pAt < 0 || tAt < pAt);
    if (useTable) {
      const end = body.indexOf("</w:tbl>", tAt);
      if (end < 0) break;
      const tblXml = body.slice(tAt, end + 8);
      const rows = [];
      for (const tr of tblXml.matchAll(/<w:tr(?:\s[^>]*)?>([\s\S]*?)<\/w:tr>/g)) {
        const cells = [];
        for (const tc of tr[1].matchAll(/<w:tc(?:\s[^>]*)?>([\s\S]*?)<\/w:tc>/g)) {
          const cellRuns = [];
          for (const p of tc[1].matchAll(/<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g)) cellRuns.push(...parseRuns(p[0]));
          cells.push({ runs: cellRuns });
        }
        if (cells.length) rows.push(cells);
      }
      if (rows.length) blocks.push({ type: "table", rows });
      idx = end + 8;
      continue;
    }
    // 段落：需要跳过自闭合 <w:p/>
    const pEnd = body.indexOf("</w:p>", pAt);
    if (pEnd < 0) break;
    const pXml = body.slice(pAt, pEnd + 6);
    const level = headingLevel(pXml);
    const runs = parseRuns(pXml);
    if (runs.length) {
      blocks.push(level ? { type: "h", level, runs } : { type: "p", runs });
    } else if (blocks.length && blocks[blocks.length - 1].type === "p") {
      // 空段落保留为间距（连着多个空段落只留一个）
      blocks.push({ type: "p", runs: [] });
    }
    idx = pEnd + 6;
  }
  return blocks;
}
