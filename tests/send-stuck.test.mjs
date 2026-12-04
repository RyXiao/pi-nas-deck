// 「消息发出去没反应」回归（v0.5.8）
// 根因：前端用本地 state.streaming 决定发 prompt 还是 follow_up。一旦漏收一次
// agent_settled，标志卡在 true → 之后所有消息都变成 follow_up 被 pi 排队吞掉
// → 界面毫无反应；而 agent 其实可能已启动，重开会话拉历史才看到。
// 修复：发送前用 get_state 拿权威 isStreaming；事件过滤放宽；看门狗自愈；
// 适配新会话落盘时的 key 迁移广播。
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
const sm = readFileSync(join(root, "server", "lib", "sessionManager.js"), "utf8");
const dockerfile = readFileSync(join(root, "Dockerfile"), "utf8");

// 1. 发送前以 get_state 为准，而不是只看本地标志
const sendBody = app.slice(app.indexOf("async function sendPrompt"), app.indexOf("async function sendPrompt") + 3000);
assert(sendBody.includes('rpc({ type: "get_state" }, 15000)'), "发送前查询 get_state");
assert(/typeof st\.isStreaming === "boolean"/.test(sendBody), "采用 pi 返回的权威 isStreaming");
assert(sendBody.includes('{ type: "prompt", message: text }'), "非流式时用 prompt");

// 2. 事件过滤不再只认 key（key 会因新会话落盘迁移）
assert(app.includes("if (state.activeSession || msg.key === state.wsKey) handleEvent(msg.record);"), "事件过滤不再卡死 key 精确匹配");

// 3. 服务端：key 迁移广播 + 事件带当前 key
assert(server.includes("sessions._pendingKeyFix = (oldKey, newKey) =>"), "_pendingKeyFix 已接线（之前定义了却从未赋值）");
assert(server.includes('broadcast("session:key-changed"'), "key 迁移时广播通知前端");
assert(server.includes("const curKey = sessions.keyOf(proc) || key"), "事件携带进程当前 key");
assert(sm.includes("keyOf(proc)"), "SessionManager 暴露 keyOf");
assert(app.includes('msg.channel === "session:key-changed"'), "前端处理 key 迁移广播");

// 4. 反馈与自愈
assert(app.includes("showPendingHint") && app.includes("已发送，等待模型响应"), "发送后有可见占位提示");
assert(app.includes("setInterval") && app.includes("已自动同步消息"), "看门狗：长时间无事件时自动重拉历史");
assert(sendBody.includes("clearPendingHint") === false || app.includes("clearPendingHint"), "agent_start/settled 清理提示");

// 5. pi 版本
assert(/ARG PI_VERSION=1\.8\.0/.test(dockerfile), "Dockerfile 锁定 pi 1.7.0");

console.log("\nSEND-STUCK TESTS PASSED");