// 扩展 UI 子协议回归（v0.5.6 修的严重 bug）：
// 服务端把所有 pi 记录统一包成 {type:"event", key, record} 转发，
// 所以前端必须按 **record.type** 识别 extension_ui_request。
// 曾误写成 msg.type（顶层）→ 选择题永不渲染 → agent 阻塞在 ctx.ui.select
// → 界面「卡死」、再发消息只得到 agent is processing。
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
const app = readFileSync(join(root, "web", "app.js"), "utf8");
const server = readFileSync(join(root, "server", "index.js"), "utf8");

// 1. 服务端确实把记录包成 event 转发
assert(/ws\.send\(JSON\.stringify\(\{ type: "event", key: curKey, record \}\)\)/.test(server), "服务端以 {type:event,record} 转发（key 取进程当前值）");

// 2. handleEvent 内必须有 extension_ui_request 分支（按 record.type）
const handleEventBody = app.slice(app.indexOf("function handleEvent(record)"), app.indexOf("function handleEvent(record)") + 4000);
assert(handleEventBody.includes('case "extension_ui_request":'), "handleEvent 按 record.type 处理 UI 请求");
assert(handleEventBody.includes("handleExtensionUiRequest(record)"), "分支调用 handleExtensionUiRequest");

// 3. 对话框类必须回响应；fire-and-forget 类不得回响应
const fnBody = app.slice(app.indexOf("function handleExtensionUiRequest"), app.indexOf("function handleExtensionUiRequest") + 2500);
assert(fnBody.includes('"setStatus"') && fnBody.includes("return;"), "fire-and-forget（setStatus 等）被忽略");
for (const m of ["select", "confirm", "input"]) {
  assert(fnBody.includes(`msg.method === "${m}"`), `处理 ${m} 对话框`);
}
assert(fnBody.includes('["editor"].includes(msg.method)'), "仅 editor 回 cancelled（不再误发）");

// 4. 卡片必须能“跳过”以解阻塞
assert(app.includes("跳过（默认继续）") && app.includes("state.pendingUi"), "选择题有跳过按钮 + pendingUi 状态");

// 5. 对话框到达时若在别的视图，应切回聊天视图
assert(fnBody.includes('$("file-view").classList.add("hidden")') && fnBody.includes('$("chat-view").classList.remove("hidden")'), "对话框到达自动切回聊天视图");

// 6. 阻塞期间再发消息应被拦住并提示（而不是白等 agent is processing）
assert(app.includes("agent 正在等你回答上方的问题"), "阻塞期发消息给出明确提示");

console.log("\nEXT-UI PROTOCOL TESTS PASSED");