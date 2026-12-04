// pptx 预览：零依赖解析（复用 zip.js）→ 每页幻灯片的文本段落 + 内嵌图片清单。
// pptx 是 zip：ppt/slides/slideN.xml 存文本（<a:t>），
// ppt/slides/_rels/slideN.xml.rels 存关系（rId → ../media/imageN.png）。
// 不追求像素级还原（那需要完整渲染引擎），目标是「快速看清每页讲了什么、有哪些图」。
import { readZipEntries } from "./zip.js";

const MAX_SLIDES = 80;

function decodeXmlText(s) {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, c) => String.fromCodePoint(Number(c)))
    .replace(/&amp;/g, "&");
}

/** slideN.xml → 段落数组（<a:p> 分段落，段内多个 <a:t> 拼接）。 */
function slideParagraphs(xml) {
  const out = [];
  for (const p of xml.matchAll(/<a:p[ >][\s\S]*?<\/a:p>|<a:p\/>/g)) {
    const texts = [...p[0].matchAll(/<a:t[^>]*>([\s\S]*?)<\/a:t>/g)].map((m) => decodeXmlText(m[1]));
    const line = texts.join("").trim();
    if (line) out.push(line);
  }
  return out;
}

/** 从 rels 里取该页引用的媒体文件（media 目录下的图片）。 */
function slideMedia(relsXml) {
  const out = [];
  for (const m of relsXml.matchAll(/<Relationship[^>]*Target="([^"]+)"[^>]*\/?>/g)) {
    const target = m[1];
    if (!/media\//i.test(target)) continue;
    if (!/\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(target)) continue;
    // ../media/image1.png → ppt/media/image1.png
    const entry = `ppt/${target.replace(/^\.\.\//, "").replace(/^\/+/, "")}`;
    if (!out.includes(entry)) out.push(entry);
  }
  return out;
}

/**
 * 解析 pptx。
 * @returns {{slides: Array<{index:number, title:string, paragraphs:string[], media:string[]}>, truncated:boolean}}
 */
export function parsePptx(buffer) {
  // 先只读中央目录里的名字清单（不解压），找出所有 slideN.xml
  const all = readZipEntries(buffer, null, "pptx 文件");
  const names = [...all.keys()];
  const slideNames = names
    .filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
    .sort((a, b) => Number(/(\d+)\.xml$/.exec(a)[1]) - Number(/(\d+)\.xml$/.exec(b)[1]));

  if (!slideNames.length) throw new Error("pptx 缺少 ppt/slides/slideN.xml");

  const slides = [];
  for (const name of slideNames.slice(0, MAX_SLIDES)) {
    const xml = all.get(name)?.toString("utf8") || "";
    const paragraphs = slideParagraphs(xml);
    const relName = name.replace(/slides\/([^/]+)$/, "slides/_rels/$1.rels");
    const relsXml = all.get(relName)?.toString("utf8") || "";
    slides.push({
      index: slides.length + 1,
      // 第一段通常是标题（pptx 的 title 占位符大多在第一位），前端按此排版
      title: paragraphs[0] || "",
      paragraphs: paragraphs.slice(paragraphs.length > 1 ? 1 : 0),
      media: slideMedia(relsXml),
    });
  }
  return { slides, truncated: slideNames.length > MAX_SLIDES, totalSlides: slideNames.length };
}
/**
 * 大文件友好的解析入口：只从文件句柄读幻灯片 XML 与关系文件，
 * 不把整个 pptx（可能数百 MB，含图片视频）读进内存。
 */
export function parsePptxFile(filePath, { openZip }) {
  const zip = openZip(filePath);
  try {
    const names = [...zip.entries.keys()];
    const slideNames = names
      .filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
      .sort((a, b) => Number(/(\d+)\.xml$/.exec(a)[1]) - Number(/(\d+)\.xml$/.exec(b)[1]));
    if (!slideNames.length) throw new Error("pptx 缺少 ppt/slides/slideN.xml");
    const slides = [];
    for (const name of slideNames.slice(0, MAX_SLIDES)) {
      const xml = zip.read(name)?.toString("utf8") || "";
      const paragraphs = slideParagraphs(xml);
      const relName = name.replace(/slides\/([^/]+)$/, "slides/_rels/$1.rels");
      const relsXml = zip.read(relName)?.toString("utf8") || "";
      slides.push({
        index: slides.length + 1,
        title: paragraphs[0] || "",
        paragraphs: paragraphs.slice(paragraphs.length > 1 ? 1 : 0),
        media: slideMedia(relsXml),
      });
    }
    return { slides, truncated: slideNames.length > MAX_SLIDES, totalSlides: slideNames.length };
  } finally {
    zip.close();
  }
}
