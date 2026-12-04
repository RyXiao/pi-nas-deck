// 移动端布局回归（v0.5.7）：源码断言。
// 真实渲染量测见 CHANGELOG v0.5.7（Playwright 按小米14 / Pad 6S 尺寸验证 composer 未出屏）；
// 这里锁住导致「输入框被挤出屏幕」的三处根因不再回归。
import { readFileSync } from "node:fs";
import { join } from "node:path";

function assert(cond, label) {
  if (!cond) {
    console.error("FAIL:", label);
    process.exit(1);
  }
  console.log("ok -", label);
}

const root = join(import.meta.dirname, "..");
const css = readFileSync(join(root, "web", "style.css"), "utf8");
const html = readFileSync(join(root, "web", "index.html"), "utf8");
const app = readFileSync(join(root, "web", "app.js"), "utf8");

// ① 高度用 dvh（100vh 在移动端含地址栏区域，会把底部输入框顶出屏外）
assert(/height:\s*100vh;\s*height:\s*100dvh/.test(css), "#main-view 使用 100dvh（含 vh fallback）");
assert(!/#main-view\s*\{[^}]*height:\s*100vh;\s*\}/.test(css), "不再只写 100vh");

// ② 断点覆盖触屏平板（Pad 6S 竖屏 ~1000px）
assert(css.includes("(max-width: 1180px) and (pointer: coarse)"), "CSS 断点含触屏平板");
assert(app.includes("(max-width: 1180px) and (pointer: coarse)"), "JS isMobile() 与 CSS 断点一致");

// ③ 键盘/安全区
assert(html.includes("interactive-widget=resizes-content") && html.includes("viewport-fit=cover"), "viewport 含键盘缩放与安全区");
assert(/#composer\s*\{[^}]*flex-shrink:\s*0/.test(css), "#composer 不被压缩（flex-shrink:0）");
assert(css.includes("env(safe-area-inset-bottom)"), "底部安全区适配");
assert(app.includes('$("composer").scrollIntoView'), "聚焦时滚回输入框（键盘遮挡）");

// ④ 移动端 App 形态（v0.5.10）：模型收进顶栏胶囊、工具收进＋面板、会话头默认隐藏
assert(html.includes('id="mobile-model-btn"') && app.includes("updateModelChip"), "顶栏模型胶囊");
assert(html.includes('id="mobile-plus-btn"') && html.includes('id="action-sheet"'), "输入区 ＋ 面板");
assert(app.includes('$("mobile-plus-btn").addEventListener'), "＋ 面板交互已接");
assert(/#chat-header\s*\{\s*display:\s*none/.test(css), "移动端会话头默认隐藏（只在运行时显示）");
assert(css.includes("#composer .composer-btn { display: none !important; }"), "移动端隐藏三个工具按钮");
assert(html.includes('id="model-sheet"') && app.includes("renderModelSheet"), "模型选择面板");
assert(app.includes('$("chat-view").classList.add("streaming")'), "运行中才显示会话头");

console.log("\nMOBILE LAYOUT GUARDS PASSED");
// ⑤ 桌面端布局优化（v0.5.11）：会话时间分组/相对时间、文件树拖宽、强调线
{
  const s = readFileSync(join(import.meta.dirname, "..", "web", "style.css"), "utf8");
  assert(app.includes("function relTime") && app.includes("function timeBucket"), "相对时间与时间分组函数");
  assert(app.includes('classList.add("sess-bucket"') || app.includes('el("div", "sess-bucket"'), "会话列表渲染分组标题");
  assert(s.includes(".sess-bucket"), "分组标题样式");
  assert(html.includes('id="fs-resize"') && app.includes("applyFsWidth") && app.includes("fs-resize").valueOf() !== -1, "文件树拖拽调宽");
  assert(app.includes('FS_WIDTH_KEY') && app.includes("dblclick"), "宽度持久化 + 双击复位");
  assert(s.includes(".msg.assistant::before"), "助手消息左侧强调线");
  assert(!s.includes("body.fs-resizing * { pointer-events: none"), "拖动时不用 pointer-events:none（否则吞双击）");
}
console.log("PC LAYOUT GUARDS PASSED");
