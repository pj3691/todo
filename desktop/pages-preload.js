/* ============================================================
   页面窗口（待办 / AI 助手完整网页）的登录态桥
   - 主进程的 token 是唯一真源：页面脚本启动前先把 token 铺进 localStorage
   - 页面里登录/登出只会改自己的 localStorage，这里定时比对并上报主进程
     （同一文档内的写入不会触发 storage 事件，只能轮询兜底）
   - 仅用于加载 serverUrl 网页的窗口，file:// 内部窗口不挂这个 preload
   ============================================================ */
const { ipcRenderer } = require("electron");

const TOKEN_KEY = "gitstatus_todo_token";
const desktopToken = String(ipcRenderer.sendSync("pages:desktop-token") || "");

function readToken() {
    try {
        return String(localStorage.getItem(TOKEN_KEY) || "");
    } catch {
        return "";
    }
}

try {
    if (desktopToken && readToken() !== desktopToken) {
        localStorage.setItem(TOKEN_KEY, desktopToken);
    }
} catch {
    /* 存储不可用时不影响页面本身 */
}

let lastToken = readToken();

setInterval(() => {
    const value = readToken();
    if (value === lastToken) return;
    lastToken = value;
    try {
        ipcRenderer.send("pages:token-changed", value);
    } catch {
        /* 窗口销毁瞬间可能发送失败 */
    }
}, 2000);
