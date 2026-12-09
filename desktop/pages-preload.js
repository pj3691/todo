/* ============================================================
   页面窗口（待办 / AI 助手完整网页）的登录态与配色桥
   - 主进程的 token 是唯一真源：页面脚本启动前先把 token 铺进 localStorage
   - 页面里登录/登出只会改自己的 localStorage，这里定时比对并上报主进程
     （同一文档内的写入不会触发 storage 事件，只能轮询兜底）
   - 页面里「深色模式」开关的偏好也上报主进程，由它驱动标题栏与窗口底色
   - 仅用于加载 serverUrl 网页的窗口，file:// 内部窗口不挂这个 preload
   ============================================================ */
const { ipcRenderer } = require("electron");

const TOKEN_KEY = "gitstatus_todo_token";
const THEME_KEY = "gitstatus_theme_v1";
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

/**
 * 上报页面配色。
 * 只转 localStorage 里用户手动选过的那一档；没存过就什么都不发，
 * 让主进程保持跟随系统，避免把 prefers-color-scheme 绕一圈变成硬指定。
 */
function readStoredTheme() {
    try {
        const value = localStorage.getItem(THEME_KEY);
        return value === "dark" || value === "light" ? value : "";
    } catch {
        return "";
    }
}

// 从空值起比，首次才能把当前配色报上去
let lastTheme = "";

function reportTheme() {
    const value = readStoredTheme();
    if (value === lastTheme) return;
    lastTheme = value;
    if (!value) return;
    try {
        ipcRenderer.send("pages:theme", value);
    } catch {
        /* 窗口销毁瞬间可能发送失败 */
    }
}

reportTheme();
// theme.js 切完配色会在 window 上派发该事件，跨 world 也能收到
window.addEventListener("gitstatus:themechange", reportTheme);
// 其他窗口/标签页改了配色，本页同步上报
window.addEventListener("storage", (event) => {
    if (!event.key || event.key === THEME_KEY) reportTheme();
});
