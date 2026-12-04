// Office 预览回归（v0.6.0）：pptx / docx 结构化 / 右侧栏就地预览。
import { deflateRawSync } from "node:zlib";
import { join } from "node:path";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";

const req = createRequire(import.meta.url);
const { parsePptx, parsePptxFile } = req(join(import.meta.dirname, "..", "server", "lib", "pptx.js"));
const { extractDocxBlocks } = req(join(import.meta.dirname, "..", "server", "lib", "docx.js"));
const { openZip } = req(join(import.meta.dirname, "..", "server", "lib", "zip.js"));

function assert(cond, label) {
  if (!cond) { console.error("FAIL:", label); process.exit(1); }
  console.log("ok -", label);
}

function buildZip(files) {
  const locals = [], centrals = [];
  let offset = 0;
  for (const f of files) {
    const nameBuf = Buffer.from(f.name, "utf8");
    const data = Buffer.from(f.data, "utf8");
    const comp = f.deflate ? deflateRawSync(data) : data;
    const method = f.deflate ? 8 : 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(method, 8);
    local.writeUInt32LE(comp.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(nameBuf.length, 26);
    locals.push(local, nameBuf, comp);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6);
    central.writeUInt16LE(method, 10); central.writeUInt32LE(comp.length, 20); central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28); central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + comp.length;
  }
  const cdir = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(files.length, 8); eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cdir.length, 12); eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cdir, eocd]);
}

// ---- pptx ----
const slide1 = `<p:sld><p:cSld><p:spTree>
  <p:sp><p:txBody><a:p><a:r><a:t>平台建设汇报</a:t></a:r></a:p>
    <a:p><a:r><a:t>第一部分</a:t></a:r><a:r><a:t>：现状</a:t></a:r></a:p></p:txBody></p:sp>
</p:spTree></p:cSld></p:sld>`;
const rels1 = `<Relationships><Relationship Id="rId2" Target="../media/image1.png"/><Relationship Id="rId3" Target="../slideLayouts/slideLayout1.xml"/></Relationships>`;
const pptx = buildZip([
  { name: "ppt/slides/slide1.xml", data: slide1, deflate: true },
  { name: "ppt/slides/_rels/slide1.xml.rels", data: rels1 },
  { name: "ppt/slides/slide2.xml", data: `<p:sld><a:p><a:r><a:t>第二页</a:t></a:r></a:p></p:sld>` },
]);
const pr = parsePptx(pptx);
assert(pr.slides.length === 2, "pptx 页数");
assert(pr.slides[0].title === "平台建设汇报", "首页标题取第一段");
assert(pr.slides[0].paragraphs[0] === "第一部分：现状", "段落内多个 <a:t> 拼接");
assert(pr.slides[0].media.length === 1 && pr.slides[0].media[0] === "ppt/media/image1.png", "媒体引用解析（过滤 layout）");

// ---- docx 结构化 ----
const docXml = `<w:document><w:body>
  <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>总标题</w:t></w:r></w:p>
  <w:p><w:r><w:t>普通</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>加粗</w:t></w:r></w:p>
  <w:tbl><w:tr><w:tc><w:p><w:r><w:t>A1</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>B1</w:t></w:r></w:p></w:tc></w:tr>
         <w:tr><w:tc><w:p><w:r><w:t>A2</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>B2</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
</w:body></w:document>`;
const docx = buildZip([{ name: "word/document.xml", data: docXml, deflate: true }]);
const blocks = extractDocxBlocks(docx);
const h = blocks.find((b) => b.type === "h");
const p = blocks.find((b) => b.type === "p");
const t = blocks.find((b) => b.type === "table");
assert(h?.level === 1 && h.runs[0].text === "总标题", "docx 标题层级");
assert(p?.runs.some((r) => r.text === "加粗" && r.bold), "docx 加粗 run");
assert(t?.rows.length === 2 && t.rows[0][0].runs[0].text === "A1", "docx 表格解析");

// ---- 句柄式读取（大文件友好）----
const tmp = join(process.env.TEMP || "/tmp", `zip-probe-${Date.now()}.zip`);
const fs = await import("node:fs");
fs.writeFileSync(tmp, pptx);
const zip = openZip(tmp);
assert(zip.entries.size === 3, "openZip 只解析中央目录（条目数正确）");
assert(zip.read("ppt/slides/slide1.xml")?.toString("utf8").includes("平台建设汇报"), "openZip 按需解压单条目");
const viaFile = parsePptxFile(tmp, { openZip });
assert(viaFile.slides.length === 2, "parsePptxFile 句柄式解析");
zip.close();
fs.unlinkSync(tmp);

// ---- 前端布局与渲染链路 ----
const app = readFileSync(join(import.meta.dirname, "..", "web", "app.js"), "utf8");
const html = readFileSync(join(import.meta.dirname, "..", "web", "index.html"), "utf8");
const css = readFileSync(join(import.meta.dirname, "..", "web", "style.css"), "utf8");
const server = readFileSync(join(import.meta.dirname, "..", "server", "index.js"), "utf8");
assert(html.includes('id="fs-preview-host"'), "右侧栏预览宿主存在");
assert(app.includes("setPreviewSurface") && app.includes('pref === "panel" ? "panel" : "tab"'), "默认主区预览（panel 需显式选择）");
assert(app.includes("SURFACE_PREF_KEY") && app.includes("persistSurface"), "预览位置可记忆");
assert(app.includes("fsAutoOpened"), "切回主区自动收起自动打开的面板");
assert(app.includes('$("chat-view").classList.toggle'), "右栏预览时聊天保持可见");
assert(html.includes('id="file-panel-btn"'), "预览可一键切到侧栏");
assert(app.includes("renderPptxPreview") && app.includes("renderDocxBlocks"), "前端 pptx/docx 渲染器");
assert(server.includes("/api/fs/zip-entry") && app.includes("/api/fs/zip-entry"), "内嵌图片端点接通");
assert(server.includes('kind: "pdf"') && app.includes('el("iframe", "embed-frame")'), "PDF 走 iframe 原生阅读器");
assert(css.includes(".pptx-slide") && css.includes(".docx-table"), "pptx/docx 样式");
assert(app.includes("backToTree") && html.includes('id="file-back-tree-btn"'), "面板内返回文件树");
assert(html.includes('id="file-expand-btn"'), "面板内可转为标签页打开");

console.log("\nOFFICE PREVIEW TESTS PASSED");
