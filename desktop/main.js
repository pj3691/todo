/* ============================================================
   GitStatus 桌宠 Windows 桌面版（重写版）
   - 三个本地窗口：桌宠窗（只放桌宠）、气泡窗（小气泡/面板/提醒）、设置窗
   - 不再复用网页版桌宠页面，渲染层全部在 desktop/renderer 下
   - 鼠标命中直接按桌宠小窗口的屏幕矩形判断，不再采集命中区块
   - 数据轮询、提醒调度、角色素材都集中在主进程，窗口只做展示
   ============================================================ */
const { app, BrowserWindow, Menu, Tray, ipcMain, nativeImage, nativeTheme, screen, shell, dialog, Notification } = require("electron");
const { spawn, execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");
const { readJson, writeJson } = require("./lib/store");
const { createApi } = require("./lib/api");
const copy = require("./lib/copy");

// 透明置顶窗在部分显卡/驱动下拖动会闪烁；桌宠窗口很小，继续用软件合成更稳。
app.disableHardwareAcceleration();
app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");
app.commandLine.appendSwitch("disable-background-timer-throttling");
app.commandLine.appendSwitch("disable-renderer-backgrounding");
app.commandLine.appendSwitch("disable-backgrounding-occluded-windows");
app.commandLine.appendSwitch("disable-features", "CalculateNativeWinOcclusion");
// 所有窗口都是无边框或已隐藏菜单栏，默认应用菜单构建出来也永远看不到。
// 官方性能清单建议 ready 之前清掉，省掉这份 native 菜单对象与启动开销。
// 调试模式保留：待办页/助手页是带边框窗口，默认菜单里的 Toggle Developer Tools 是常用入口。
if (process.env.PET_DEBUG !== "1") Menu.setApplicationMenu(null);

const trayIconPath = path.join(__dirname, "tray.png");
const rendererDir = path.join(__dirname, "renderer");
const preloadPath = path.join(__dirname, "preload.js");
// 加载 serverUrl 网页的窗口（待办 / AI 助手）用它同步登录态
const pagesPreloadPath = path.join(__dirname, "pages-preload.js");
const offlinePage = path.join(__dirname, "offline.html");

// 桌宠窗口四周留出的透明内边距：给阴影、徽标和右侧小按钮留空间。
const PET_PADDING = 10;
const PET_SIZE_MIN = 56;
const PET_SIZE_MAX = 120;
const PET_SIZE_DEFAULT = 76;
const PET_MARGIN = 10;
// 右侧小按钮（菜单 / 新建 / 待办）最下沿相对桌宠顶部的距离，保证小尺寸时也能放下
const PET_SIDE_STACK_HEIGHT = 76;
// 气泡窗口四周的透明内边距：容纳阴影和小气泡尾巴
const BUBBLE_PADDING = 16;
// 与网页版一致的气泡宽度
const PANEL_WIDTH = 322;
const MINI_WIDTH = 200;
const SETTINGS_WIDTH = 384;
// 对话浮窗：比设置窗宽一点，高度吃完工作区剩余空间
const CHAT_WIDTH = 400;
const CHAT_MAX_HEIGHT = 560;

const POLL_MS = 25000;
const TICK_MS = 15000;
const WORK_GRACE_MINUTES = 10;

function readServerUrl() {
    let value = process.env.GITSTATUS_URL || "http://localhost:30012";
    try {
        const config = JSON.parse(fs.readFileSync(path.join(__dirname, "config.json"), "utf8"));
        if (config && typeof config.serverUrl === "string" && config.serverUrl.trim()) {
            value = config.serverUrl.trim();
        }
    } catch {
        /* 没有配置文件时使用默认地址 */
    }
    return value.replace(/\/+$/, "");
}

const serverUrl = readServerUrl();

/** 解析 config.json 里相对路径的基准目录：开发态是 desktop/，打包后是 exe 所在目录（asar 内的 __dirname 不可用） */
function backendBaseDir() {
    if (!app.isPackaged) return __dirname;
    return process.env.PORTABLE_EXECUTABLE_DIR || path.dirname(app.getPath("exe"));
}

// 后台服务启动配置：桌面端发现后台没运行时可以一键拉起它
function readBackendLaunch() {
    const result = {
        // 打包后 __dirname 在 app.asar 里，“..”不再是仓库根目录，打包态只能靠设置项指定
        cwd: app.isPackaged ? "" : path.join(__dirname, ".."),
        command: "npm run dev"
    };
    // 设置窗口填的「后台项目目录」优先，config.json 只作为打包默认值兜底
    const preferred = String(prefs.backendCwd || "").trim();
    if (preferred) result.cwd = path.resolve(backendBaseDir(), preferred);
    try {
        const config = JSON.parse(fs.readFileSync(path.join(__dirname, "config.json"), "utf8"));
        if (!preferred && config && typeof config.backendCwd === "string" && config.backendCwd.trim()) {
            result.cwd = path.resolve(backendBaseDir(), config.backendCwd.trim());
        }
        if (config && typeof config.backendCommand === "string" && config.backendCommand.trim()) {
            result.command = config.backendCommand.trim();
        }
    } catch {
        /* 没有配置文件时使用默认值 */
    }
    return result;
}

// 设置项随时可变，启动参数按需重算；改完设置把缓存清掉即可
let backendLaunchCache = null;

function currentBackendLaunch() {
    if (!backendLaunchCache) backendLaunchCache = readBackendLaunch();
    return backendLaunchCache;
}

/** 后台监听的端口（从 serverUrl 取，用于判断运行状态与终止进程） */
const backendPort = (() => {
    try {
        return Number(new URL(serverUrl).port) || 80;
    } catch {
        return 0;
    }
})();

/** 只有指向本机的 serverUrl 才允许启动/停止后台；远程后端不归桌面端管 */
function isLocalServer() {
    try {
        const host = new URL(serverUrl).hostname.replace(/^\[|\]$/g, "");
        return host === "localhost" || host === "127.0.0.1" || host === "::1";
    } catch {
        return false;
    }
}

function appendBackendLog(text) {
    try {
        fs.appendFileSync(backendLogPath, text);
    } catch {
        /* 日志写失败不影响启动 */
    }
}

/** 超过 4MB 就轮转一次，避免日志无限增长 */
function rotateBackendLog() {
    try {
        if (fs.statSync(backendLogPath).size > 4 * 1024 * 1024) {
            fs.renameSync(backendLogPath, `${backendLogPath}.1`);
        }
    } catch {
        /* 文件不存在或改名失败时忽略 */
    }
}

/**
 * 静默拉起后台：不开控制台窗口，独立于桌面端存活。
 * 写法与 src/projects.ts 里启动项目的 spawn 一致：shell + windowsHide，Windows 上不加 detached。
 * 不接管道：业务日志由后端自己写到仓库的 src/output/logs/日期.log，
 * 这里只把“谁在什么时候启动的”记到 userData/backend.log。
 */
function launchBackendProcess() {
    rotateBackendLog();
    const backendLaunch = currentBackendLaunch();
    appendBackendLog(
        `\n===== ${new Date().toISOString()} launch: ${backendLaunch.command} (cwd=${backendLaunch.cwd}) =====\n`
    );
    // 启动目录不对时先记一笔，否则只会看到超时，看不出是 cwd 指错了
    try {
        if (!fs.statSync(path.join(backendLaunch.cwd, "package.json")).isFile()) {
            appendBackendLog(`warn: ${backendLaunch.cwd} 下没有 package.json\n`);
        }
    } catch {
        appendBackendLog(`warn: 启动目录不存在或不可读：${backendLaunch.cwd}\n`);
    }
    const child = spawn(backendLaunch.command, {
        cwd: backendLaunch.cwd,
        shell: true,
        windowsHide: true,
        // Windows 上不能加 detached：它会带上 DETACHED_PROCESS，
        // 而该标志与 CREATE_NO_WINDOW（windowsHide）互斥，后者会被忽略，控制台窗口就会冒出来。
        // 与项目管理里启动项目的写法保持一致。
        detached: process.platform !== "win32",
        // 输出接到 backend.log：npm/nodemon 的报错是排查启动失败的唯一线索
        stdio: ["ignore", "pipe", "pipe"]
    });
    child.on("error", (error) => appendBackendLog(`spawn error: ${error.message}\n`));
    child.stdout?.on("data", (chunk) => appendBackendLog(chunk.toString()));
    child.stderr?.on("data", (chunk) => appendBackendLog(chunk.toString()));
    child.unref();
    return child;
}

/**
 * 终止后台进程树。
 * 除了占用端口的进程，还要杀掉本仓库的 nodemon，否则它会把子进程重新拉起来。
 */
function killBackendProcessTree() {
    if (process.platform !== "win32") {
        if (backendChildPid) {
            try {
                process.kill(-backendChildPid, "SIGKILL");
            } catch {
                /* 进程已退出时忽略 */
            }
        }
        return;
    }
    const marker = currentBackendLaunch().cwd.replace(/'/g, "''");
    const script = [
        "$targets = New-Object System.Collections.Generic.HashSet[int]",
        `Get-NetTCPConnection -LocalPort ${backendPort} -State Listen -ErrorAction SilentlyContinue | ForEach-Object { [void]$targets.Add([int]$_.OwningProcess) }`,
        `Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine.Contains('${marker}') -and $_.CommandLine -match 'nodemon' } | ForEach-Object { [void]$targets.Add([int]$_.ProcessId) }`,
        "foreach ($procId in $targets) { taskkill /PID $procId /T /F | Out-Null }"
    ].join("; ");
    try {
        execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
            windowsHide: true,
            timeout: 15000
        });
    } catch {
        /* 没有可杀进程或权限不足时忽略 */
    }
}
const loginUrl = `${serverUrl}/pages/desktop-login.html`;
const todoUrl = `${serverUrl}/pages/todo.html`;
const chatUrl = `${serverUrl}/pages/chat.html`;

/**
 * 页面里「深色模式」开关上报的配色。空串表示用户从没手动切过，
 * 此时跟随系统深浅；不能拿 prefers-color-scheme 反推回来设 themeSource，
 * 否则会和系统偏好形成回环（一设就再也回不去）。
 */
let pageTheme = "";

/** 当前生效的配色：页面手动切过就以它为准，否则跟随系统 */
function currentTheme() {
    if (pageTheme === "dark" || pageTheme === "light") return pageTheme;
    return nativeTheme.shouldUseDarkColors ? "dark" : "light";
}

/**
 * 页面窗口的底色，与 theme.css 的 --bg 两档保持一致。
 * 页面自带首帧定型脚本，正常流程下 ready-to-show 之后才可见，这个值只在
 * 系统开窗动画、缩放露出的未绘制区域上生效。
 */
function pageBackgroundColor() {
    return currentTheme() === "dark" ? "#0f1714" : "#f3f7f2";
}

/** 加载 serverUrl 网页、需要跟随配色的窗口（登录页是固定浅色的一次性窗口，不参与） */
function themedPageWindows() {
    return chatMode === "page" && chatWin ? [todoWin, chatWin] : [todoWin];
}

/** file:// 内部小窗：拿不到站点 localStorage，配色只能由主进程广播 */
function floatingWindows() {
    const floatChat = chatMode === "float" ? chatWin : null;
    return [petWin, bubbleWin, settingsWin, floatChat].filter(Boolean);
}

/** 底色同步给页面窗，配色广播给小窗 */
function syncThemeToWindows() {
    const dark = currentTheme() === "dark";
    for (const win of themedPageWindows()) {
        try {
            win.setBackgroundColor(dark ? "#0f1714" : "#f3f7f2");
        } catch {
            /* 窗口销毁瞬间忽略 */
        }
    }
    for (const win of floatingWindows()) {
        sendTo(win, "renderer:theme", dark ? "dark" : "light");
    }
}

/**
 * 把页面主题应用到原生层。
 * nativeTheme.themeSource 是 Windows 上唯一能驱动原生标题栏（DWM 深色属性）的入口，
 * 顺带统一原生控件与滚动条配色；不改它的话页面切深色、标题栏依旧发白。
 */
function applyPageTheme(theme) {
    if (theme !== "dark" && theme !== "light") return;
    if (pageTheme === theme) return;
    pageTheme = theme;
    prefs.theme = theme;
    savePrefs();
    nativeTheme.themeSource = theme;
    syncThemeToWindows();
}

const userDataDir = app.getPath("userData");
const files = {
    display: path.join(userDataDir, "display-state.json"),
    prefs: path.join(userDataDir, "preferences.json"),
    session: path.join(userDataDir, "session.json"),
    reminder: path.join(userDataDir, "reminder-state.json")
};
const debugLogPath = path.join(__dirname, "pet-debug.log");
// 后台进程的 stdout/stderr（nodemon 横幅、启动报错等）；业务日志由后端自己写到 output/logs
const backendLogPath = path.join(userDataDir, "backend.log");
// 由桌面端拉起的后台进程 PID（外部启动的靠端口/nodemon 识别）
let backendChildPid = null;

function debugLog(tag, message) {
    if (process.env.PET_DEBUG !== "1") return;
    try {
        fs.appendFileSync(debugLogPath, `[${new Date().toISOString()}] [${tag}] ${message}\n`);
    } catch {
        /* 日志失败不影响运行 */
    }
}

debugLog("app", `boot userData=${userDataDir}`);

// ---------- 本地状态 ----------
const rawPrefs = readJson(files.prefs, {});
const prefs = {
    size: clampInt(rawPrefs.size, PET_SIZE_DEFAULT, PET_SIZE_MIN, PET_SIZE_MAX),
    // 手动镜像：角色基础朝向始终翻转
    mirrored: rawPrefs.mirrored === true,
    // 贴边镜像：贴右侧时自动转身
    mirror: rawPrefs.mirror === true,
    muted: rawPrefs.muted === true,
    debug: rawPrefs.debug === true,
    // 后台项目目录：托盘“启动后台”的工作目录，空则回退 config.json
    backendCwd: typeof rawPrefs.backendCwd === "string" ? rawPrefs.backendCwd.trim() : "",
    // 更新时是否使用本仓库 .git/config 里的 Git 代理（默认关闭 = 强制直连）
    updateProxy: rawPrefs.updateProxy === true,
    // 页面里手动切过的配色，空串表示从没切过、跟随系统
    theme: rawPrefs.theme === "dark" || rawPrefs.theme === "light" ? rawPrefs.theme : ""
};

// 配色在开机时就恢复：桌宠、气泡开窗比页面窗早，不等页面上报就要按深色画首帧
pageTheme = prefs.theme;
if (pageTheme) nativeTheme.themeSource = pageTheme;

const sessionState = readJson(files.session, {});
let token = String(sessionState.token || "").trim();

const reminderState = readJson(files.reminder, {});
let seen = new Set(Array.isArray(reminderState.seen) ? reminderState.seen.filter((key) => typeof key === "string") : []);
let intervalLastAt = Number(reminderState.intervalLastAt) || 0;
let workState =
    reminderState.work && typeof reminderState.work === "object"
        ? {
              date: String(reminderState.work.date || ""),
              start: reminderState.work.start === true,
              end: reminderState.work.end === true
          }
        : { date: "", start: false, end: false };

let displayState = readJson(files.display, null);

const api = createApi({ serverUrl, getToken: () => token });

// ---------- 运行时状态 ----------
let petWin = null;
let bubbleWin = null;
let settingsWin = null;
let loginWin = null;
let todoWin = null;
let chatWin = null;
// 助手窗口有两种形态：贴桌宠的透明浮窗 / 原地变形后的完整页常规窗口
let chatMode = "float";
let tray = null;
// 托盘菜单/提示的最近一次内容签名：状态没变就不重建 native 菜单
let trayMenuSignature = "";
let trayTooltipText = "";

let petHidden = false;
let allowQuit = false;
let hiding = false;
let hideTimer = null;
let welcomeOnReady = false;

let petDisplayId = Number(displayState && displayState.displayId) || 0;
let petWindowX = Number.isFinite(Number(displayState && displayState.x)) ? Number(displayState.x) : null;
let petWindowY = Number.isFinite(Number(displayState && displayState.y)) ? Number(displayState.y) : null;

let petDrag = null;
let hoverTimer = null;
let topGuardTimer = null;
let hoverInside = null;
let lastIgnore = null;
let lastFlip = null;
let saveMoveTimer = null;

let summary = null;
let settings = null;
let loggedIn = false;
let offline = false;
let lastSync = "";
let petImageDataUrl = "";
let currentPetImageUrl = "";

let bubbleType = null;
let bubbleData = null;
let bubbleVisible = false;
let bubbleHover = false;
let bubbleDirty = false;
let bubbleHideTimer = null;
let bubbleShowTimer = null;
let bubbleReady = false;
let bubbleSize = { width: 0, height: 0 };
let settingsSize = { width: 0, height: 0 };
let chatSize = { width: 0, height: 0 };
// 当前正在跑的对话请求；关窗或点停止时 abort
let chatAbort = null;
let noticeQueue = [];
const snoozeTimers = new Set();

let pollTimer = null;
let tickTimer = null;

// ---------- 基础工具 ----------
function clampInt(value, fallback, min, max) {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return fallback;
    return Math.min(max, Math.max(min, Math.round(parsed)));
}

function clamp(value, min, max) {
    return Math.min(Math.max(value, min), Math.max(min, max));
}

// 高缩放屏幕下把 DIP 坐标对齐到物理像素，避免窗口边缘被 DWM 重采样。
function alignDip(value, scaleFactor) {
    const scale = Number(scaleFactor) || 1;
    return Math.round(value * scale) / scale;
}

function petWindowSize() {
    return {
        width: prefs.size + PET_PADDING * 2,
        // 小尺寸桌宠也要给右侧三连按钮留出竖向空间
        height: Math.max(prefs.size, PET_SIDE_STACK_HEIGHT) + PET_PADDING * 2
    };
}

/**
 * 桌宠贴边约束。
 * 以“可视方块”（size × size，不含窗口四周的透明内边距）为基准。
 * 侧边三连按钮压在角色边缘之外 7px，所以按钮所在那一侧必须给窗口留出内边距，
 * 否则按钮会被屏幕边缘裁掉；镜像后按钮换到左边，边距也跟着换边。
 */
function clampPetOrigin(x, y, area) {
    const size = prefs.size;
    const buttonsOnLeft = shouldFlip();
    const minX = buttonsOnLeft ? area.x : area.x - PET_PADDING;
    const maxX = buttonsOnLeft
        ? area.x + area.width - PET_PADDING - size
        : area.x + area.width - size - PET_PADDING * 2;
    const minY = area.y - PET_PADDING;
    // 三连按钮最下沿相对桌宠顶部是 PET_SIDE_STACK_HEIGHT，小尺寸时比角色本身还高，
    // 下边界要保证它不被任务栏/屏幕下沿裁掉。
    const maxY = Math.min(
        area.y + area.height - PET_PADDING - size,
        area.y + area.height - PET_SIDE_STACK_HEIGHT - PET_PADDING
    );
    return {
        x: clamp(x, Math.min(minX, maxX), Math.max(minX, maxX)),
        y: clamp(y, Math.min(minY, maxY), Math.max(minY, maxY))
    };
}

function describeDisplays() {
    const primaryId = screen.getPrimaryDisplay().id;
    let secondaryIndex = 0;
    return screen.getAllDisplays().map((display) => {
        const primary = display.id === primaryId;
        const name = primary ? "主显示器" : `副显示器 ${++secondaryIndex}`;
        const scale = Number(display.scaleFactor) || 1;
        const width = Math.round(display.size.width * scale);
        const height = Math.round(display.size.height * scale);
        const scaleText = Math.abs(scale - 1) > 0.001 ? ` · 缩放 ${Math.round(scale * 100)}%` : "";
        return {
            id: display.id,
            primary,
            label: `${name} · ${width}×${height}${scaleText}`,
            scaleFactor: scale,
            width,
            height,
            display
        };
    });
}

function getSelectedDisplay() {
    const displays = screen.getAllDisplays();
    return displays.find((display) => display.id === petDisplayId) || screen.getPrimaryDisplay();
}

function getPetCenter() {
    if (petWin && !petWin.isDestroyed()) {
        const bounds = petWin.getBounds();
        return { x: bounds.x + PET_PADDING + prefs.size / 2, y: bounds.y + PET_PADDING + prefs.size / 2 };
    }
    const display = getSelectedDisplay();
    return { x: display.workArea.x + display.workArea.width / 2, y: display.workArea.y + display.workArea.height / 2 };
}

function defaultPetBounds(display) {
    const area = display.workArea;
    const { width, height } = petWindowSize();
    const scale = Number(display.scaleFactor) || 1;
    // 距工作区右下角留 PET_MARGIN，按可视方块计算
    const origin = clampPetOrigin(
        area.x + area.width - PET_MARGIN - prefs.size - PET_PADDING,
        area.y + area.height - PET_MARGIN - prefs.size - PET_PADDING,
        area
    );
    return { x: alignDip(origin.x, scale), y: alignDip(origin.y, scale), width, height };
}

function savePrefs() {
    writeJson(files.prefs, prefs);
}

function saveSession() {
    writeJson(files.session, { token });
}

function saveReminderState() {
    writeJson(files.reminder, {
        seen: Array.from(seen).slice(-200),
        intervalLastAt,
        work: workState
    });
}

function saveDisplayState() {
    if (!petWin || petWin.isDestroyed()) return;
    const bounds = petWin.getBounds();
    petWindowX = bounds.x;
    petWindowY = bounds.y;
    const display = screen.getDisplayMatching(bounds);
    petDisplayId = display.id;
    displayState = {
        displayId: petDisplayId,
        x: petWindowX,
        y: petWindowY,
        scaleFactor: display.scaleFactor,
        workArea: { width: display.workArea.width, height: display.workArea.height }
    };
    writeJson(files.display, displayState);
}

// ---------- 窗口状态 ----------
function shouldFlip() {
    const center = getPetCenter();
    const area = getSelectedDisplay().workArea;
    // 手动镜像决定基础朝向，贴边镜像在此基础上再翻一次，两者同时成立等于回到原朝向
    const edge = prefs.mirror && center.x > area.x + area.width / 2;
    return edge !== prefs.mirrored;
}

function buildStatePayload() {
    const displays = describeDisplays();
    return {
        serverUrl,
        loggedIn,
        offline,
        muted: prefs.muted,
        size: prefs.size,
        mirrored: prefs.mirrored,
        mirror: prefs.mirror,
        debug: prefs.debug,
        backendCwd: prefs.backendCwd,
        updateProxy: prefs.updateProxy,
        updating,
        updateBehind,
        flip: shouldFlip(),
        summary: summary
            ? {
                  today: summary.today,
                  now: summary.now,
                  stats: summary.stats,
                  preview: summary.preview,
                  nextReminder: summary.nextReminder
              }
            : null,
        settings,
        displays: displays.map(({ id, label, primary, scaleFactor, width, height, display }) => ({
            id,
            label,
            primary,
            scaleFactor,
            width,
            height,
            workArea: display.workArea
        })),
        currentDisplayId: petDisplayId
    };
}

function sendTo(win, channel, payload) {
    if (!win || win.isDestroyed()) return;
    try {
        win.webContents.send(channel, payload);
    } catch {
        /* 窗口销毁瞬间可能发送失败 */
    }
}

// 透明窗口直接 show 会"啪"地出现；页面侧先渲染到透明度 0，
// 量好尺寸后再显示，最后用 CSS transition 淡入，避开窗口首帧旧内容闪烁。
function showFloatingWindow(win, options) {
    if (!win || win.isDestroyed()) return;
    const opts = options || {};
    if (opts.focus) {
        win.show();
        win.focus();
    } else {
        win.showInactive();
    }
    try {
        win.webContents.invalidate();
    } catch {
        /* 旧版本没有该方法时忽略 */
    }
    win.setAlwaysOnTop(true, "screen-saver");
    win.moveTop();
}

function broadcastState() {
    const payload = buildStatePayload();
    sendTo(petWin, "app:state", payload);
    sendTo(bubbleWin, "app:state", payload);
    sendTo(settingsWin, "app:state", payload);
    updateTrayMenu();
}

function sendPetImage() {
    sendTo(petWin, "app:pet-image", petImageDataUrl);
    sendTo(settingsWin, "app:pet-image", petImageDataUrl);
}

function updateFlip(force) {
    if (!petWin || petWin.isDestroyed()) return;
    const flip = shouldFlip();
    if (!force && flip === lastFlip) return;
    lastFlip = flip;
    sendTo(petWin, "pet:flip", flip);
}

// 每次请求递增；只有成功才记为已应用，失败留给下次轮询重试
let petImageSeq = 0;

async function syncPetImage(petImageUrl) {
    const target = String(petImageUrl || "").trim();
    if (target === currentPetImageUrl) return;
    if (!target) {
        petImageSeq += 1;
        currentPetImageUrl = "";
        petImageDataUrl = "";
        sendPetImage();
        return;
    }
    const seq = ++petImageSeq;
    try {
        const dataUrl = await api.fetchPetImageDataUrl(target);
        if (seq !== petImageSeq) return;
        currentPetImageUrl = target;
        petImageDataUrl = dataUrl;
        debugLog("pet-image", `loaded ${target} len=${dataUrl.length}`);
        sendPetImage();
    } catch (error) {
        // 后端重启窗口期内拉取会失败，这里不记为已应用，下一次轮询继续试
        debugLog("pet-image", `failed ${target}: ${error && error.message}`);
    }
}

// ---------- 桌宠窗口 ----------
function readReusablePosition() {
    const saved = displayState;
    const primary = screen.getPrimaryDisplay();
    const display = screen.getAllDisplays().find((item) => item.id === saved?.displayId) || primary;
    petDisplayId = display.id;
    const scale = Number(display.scaleFactor) || 1;
    const layoutChanged =
        (saved?.scaleFactor != null && Math.abs(saved.scaleFactor - scale) > 0.001) ||
        (saved?.workArea != null &&
            (saved.workArea.width !== display.workArea.width || saved.workArea.height !== display.workArea.height));
    const x = layoutChanged ? null : saved?.x;
    const y = layoutChanged ? null : saved?.y;
    const fallback = defaultPetBounds(display);
    const { width, height } = petWindowSize();
    const area = display.workArea;
    const origin = clampPetOrigin(
        Number.isFinite(Number(x)) ? Number(x) : fallback.x,
        Number.isFinite(Number(y)) ? Number(y) : fallback.y,
        area
    );
    return {
        x: alignDip(origin.x, scale),
        y: alignDip(origin.y, scale),
        width,
        height
    };
}

function createPetWindow() {
    if (petWin && !petWin.isDestroyed()) return;
    petHidden = false;
    hiding = false;

    const bounds = readReusablePosition();
    petWin = new BrowserWindow({
        x: bounds.x,
        y: bounds.y,
        width: bounds.width,
        height: bounds.height,
        frame: false,
        transparent: true,
        backgroundColor: "#00000000",
        resizable: false,
        movable: true,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        skipTaskbar: true,
        alwaysOnTop: true,
        hasShadow: false,
        thickFrame: false,
        show: false,
        title: "GitStatus 桌宠",
        webPreferences: {
            preload: preloadPath,
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            backgroundThrottling: false
        }
    });
    petWin.setMenuBarVisibility(false);
    petWin.setBackgroundColor("#00000000");
    petWin.setHasShadow(false);
    petWin.setAlwaysOnTop(true, "screen-saver");
    petWin.setIgnoreMouseEvents(true, { forward: false });
    lastIgnore = true;
    hoverInside = null;
    petWindowX = bounds.x;
    petWindowY = bounds.y;
    lastFlip = null;

    petWin.on("close", (event) => {
        if (allowQuit) return;
        event.preventDefault();
        hidePet();
    });

    petWin.on("closed", () => {
        petWin = null;
        petDrag = null;
        hoverInside = null;
        lastIgnore = null;
        hideBubble({ silent: true });
        updateTrayMenu();
    });

    petWin.on("focus", () => {
        keepPetOnTop();
    });
    petWin.on("blur", () => {
        setTimeout(keepPetOnTop, 80);
    });
    petWin.on("show", () => {
        setTimeout(keepPetOnTop, 30);
    });
    petWin.on("move", () => {
        if (petDrag) return;
        if (saveMoveTimer) clearTimeout(saveMoveTimer);
        saveMoveTimer = setTimeout(() => {
            saveMoveTimer = null;
            if (!petWin || petWin.isDestroyed()) return;
            saveDisplayState();
            updateFlip(false);
            repositionBubbleIfVisible();
        }, 400);
    });

    petWin.webContents.on("did-finish-load", () => {
        if (!petWin || petWin.isDestroyed()) return;
        sendTo(petWin, "app:state", buildStatePayload());
        sendPetImage();
        updateFlip(true);
    });

    petWin.webContents.on("render-process-gone", (_event, details) => {
        debugLog("pet", `render-process-gone ${details && details.reason}`);
    });

    petWin.once("ready-to-show", () => {
        if (!petWin || petWin.isDestroyed() || petHidden) return;
        petWin.showInactive();
        applyHoverIgnore(true);
        keepPetOnTop();
        repositionSettingsIfVisible();
        repositionChatIfVisible();
        if (welcomeOnReady) {
            welcomeOnReady = false;
            setTimeout(() => showMiniNotice("welcome"), 120);
        }
        if (!token) {
            setTimeout(() => {
                if (petHidden || !petWin || petWin.isDestroyed()) return;
                if (!bubbleType) showPanel();
            }, 700);
        }
    });

    // 加载异常时兜底显示，避免窗口永远不出现
    setTimeout(() => {
        if (petWin && !petWin.isDestroyed() && !petHidden && !petWin.isVisible()) {
            petWin.showInactive();
        }
    }, 2000);

    void petWin.loadFile(path.join(rendererDir, "pet.html"));
    startHoverGuard();
    startTopGuard();
    updateTrayMenu();
}

function destroyPetWindow() {
    if (!petWin || petWin.isDestroyed()) return;
    const win = petWin;
    petWin = null;
    try {
        win.destroy();
    } catch {
        /* 已销毁时忽略 */
    }
}

function keepPetOnTop() {
    if (!petWin || petWin.isDestroyed() || petHidden) return;
    petWin.setAlwaysOnTop(true, "screen-saver");
}

function applyHoverIgnore(ignore) {
    if (!petWin || petWin.isDestroyed()) return;
    const value = Boolean(ignore);
    if (value === lastIgnore) return;
    lastIgnore = value;
    petWin.setIgnoreMouseEvents(value, { forward: false });
}

// 命中判断只看桌宠小窗口的屏幕矩形：光标在窗内才接收鼠标，其余全部穿透。
function startHoverGuard() {
    if (hoverTimer) return;
    hoverTimer = setInterval(() => {
        if (!petWin || petWin.isDestroyed() || petHidden) return;
        if (hiding) {
            hoverInside = null;
            applyHoverIgnore(true);
            return;
        }
        if (petDrag) {
            // 页面 rAF 停止 1.5 秒仍未收到 tick，说明拖动已经中断，主动收尾
            if (Date.now() - (petDrag.lastTick || 0) > 1500) {
                endPetDrag();
                return;
            }
            hoverInside = true;
            applyHoverIgnore(false);
            return;
        }
        const bounds = petWin.getBounds();
        const point = screen.getCursorScreenPoint();
        const inside =
            point.x >= bounds.x &&
            point.x < bounds.x + bounds.width &&
            point.y >= bounds.y &&
            point.y < bounds.y + bounds.height;
        if (inside === hoverInside) return;
        hoverInside = inside;
        applyHoverIgnore(!inside);
    }, 16);
    hoverTimer.unref?.();
}

function startTopGuard() {
    if (topGuardTimer) return;
    // 只补置顶标记，不周期性 moveTop：后者会干扰浏览器标签拖拽。
    topGuardTimer = setInterval(() => {
        if (petDrag || petHidden) return;
        keepPetOnTop();
    }, 5000);
    topGuardTimer.unref?.();
}

function movePetToDisplay(displayId) {
    const target = screen.getAllDisplays().find((display) => display.id === Number(displayId));
    if (!target || !petWin || petWin.isDestroyed()) {
        if (target) {
            petDisplayId = target.id;
            petWindowX = null;
            petWindowY = null;
            saveDisplayStateFromBounds(defaultPetBounds(target));
            updateTrayMenu();
        }
        return;
    }
    const bounds = defaultPetBounds(target);
    petDisplayId = target.id;
    petWindowX = bounds.x;
    petWindowY = bounds.y;
    petWin.setBounds(bounds);
    saveDisplayState();
    updateFlip(true);
    updateTrayMenu();
    repositionBubbleIfVisible();
    repositionSettingsIfVisible();
    repositionChatIfVisible();
}

function saveDisplayStateFromBounds(bounds) {
    const display = screen.getDisplayMatching(bounds);
    petDisplayId = display.id;
    petWindowX = bounds.x;
    petWindowY = bounds.y;
    displayState = {
        displayId: petDisplayId,
        x: bounds.x,
        y: bounds.y,
        scaleFactor: display.scaleFactor,
        workArea: { width: display.workArea.width, height: display.workArea.height }
    };
    writeJson(files.display, displayState);
}

function handleDisplaysChanged() {
    if (!petWin || petWin.isDestroyed()) {
        updateTrayMenu();
        return;
    }
    const current = screen.getAllDisplays().find((display) => display.id === petDisplayId);
    if (!current) {
        const primary = screen.getPrimaryDisplay();
        petDisplayId = primary.id;
        petWin.setBounds(defaultPetBounds(primary));
    } else {
        const bounds = petWin.getBounds();
        const area = current.workArea;
        const x = alignDip(clamp(bounds.x, area.x, area.x + area.width - bounds.width), current.scaleFactor);
        const y = alignDip(clamp(bounds.y, area.y, area.y + area.height - bounds.height), current.scaleFactor);
        if (x !== bounds.x || y !== bounds.y) {
            petWin.setPosition(x, y);
        }
    }
    saveDisplayState();
    updateFlip(true);
    updateTrayMenu();
    repositionBubbleIfVisible();
    repositionSettingsIfVisible();
    repositionChatIfVisible();
}

function resizePetForSize() {
    if (!petWin || petWin.isDestroyed()) return;
    const { width, height } = petWindowSize();
    const bounds = petWin.getBounds();
    if (bounds.width === width && bounds.height === height) return;
    const center = {
        x: bounds.x + PET_PADDING + prefs.size / 2,
        y: bounds.y + PET_PADDING + prefs.size / 2
    };
    const display = screen.getDisplayNearestPoint(center);
    const area = display.workArea;
    const origin = clampPetOrigin(
        center.x - PET_PADDING - prefs.size / 2,
        center.y - PET_PADDING - prefs.size / 2,
        area
    );
    const x = alignDip(origin.x, display.scaleFactor);
    const y = alignDip(origin.y, display.scaleFactor);
    petWin.setBounds({ x, y, width, height });
    saveDisplayState();
    updateFlip(true);
    repositionBubbleIfVisible();
    repositionSettingsIfVisible();
    repositionChatIfVisible();
}

// ---------- 拖动 ----------
function startPetDrag(offsetX, offsetY) {
    if (!petWin || petWin.isDestroyed() || petHidden) return;
    const { width, height } = petWindowSize();
    petDrag = {
        x: clamp(Number(offsetX) || width / 2, 0, width - 1),
        y: clamp(Number(offsetY) || height / 2, 0, height - 1),
        lastTick: Date.now()
    };
    hoverInside = true;
    applyHoverIgnore(false);
    hideBubble({ silent: true });
    closeSettingsWindow();
    closeChatWindow();
}

function movePetDragFrame() {
    if (!petDrag || !petWin || petWin.isDestroyed()) return;
    petDrag.lastTick = Date.now();
    const point = screen.getCursorScreenPoint();
    const display = screen.getDisplayNearestPoint(point);
    const area = display.workArea;
    const origin = clampPetOrigin(point.x - petDrag.x, point.y - petDrag.y, area);
    const x = alignDip(origin.x, display.scaleFactor);
    const y = alignDip(origin.y, display.scaleFactor);
    petDisplayId = display.id;
    const bounds = petWin.getBounds();
    if (bounds.x !== x || bounds.y !== y) {
        petWin.setPosition(x, y);
        petWindowX = x;
        petWindowY = y;
    }
    updateFlip(false);
}

function endPetDrag() {
    if (!petDrag) return;
    petDrag = null;
    hoverInside = null;
    applyHoverIgnore(true);
    saveDisplayState();
    updateFlip(false);
    updateTrayMenu();
    keepPetOnTop();
    repositionSettingsIfVisible();
    repositionChatIfVisible();
    setTimeout(maybeShowNextReminder, 300);
}

// ---------- 气泡窗口 ----------
function createBubbleWindow() {
    if (bubbleWin && !bubbleWin.isDestroyed()) return bubbleWin;
    bubbleReady = false;
    bubbleWin = new BrowserWindow({
        width: 380,
        height: 260,
        show: false,
        frame: false,
        transparent: true,
        backgroundColor: "#00000000",
        resizable: false,
        movable: false,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        skipTaskbar: true,
        alwaysOnTop: true,
        hasShadow: false,
        thickFrame: false,
        focusable: true,
        title: "GitStatus 桌宠气泡",
        webPreferences: {
            preload: preloadPath,
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            backgroundThrottling: false
        }
    });
    bubbleWin.setMenuBarVisibility(false);
    bubbleWin.setBackgroundColor("#00000000");
    bubbleWin.setHasShadow(false);
    bubbleWin.setAlwaysOnTop(true, "screen-saver");
    if (process.env.PET_DEBUG === "1") {
        bubbleWin.webContents.on("console-message", (_event, _level, message) => {
            debugLog("bubble-renderer", message);
        });
    }

    bubbleWin.on("closed", () => {
        if (bubbleShowTimer) {
            clearTimeout(bubbleShowTimer);
            bubbleShowTimer = null;
        }
        bubbleWin = null;
        bubbleReady = false;
        bubbleVisible = false;
        bubbleType = null;
        bubbleData = null;
    });

    bubbleWin.webContents.on("did-finish-load", () => {
        bubbleReady = true;
        if (bubbleType) renderBubble(true);
    });

    void bubbleWin.loadFile(path.join(rendererDir, "bubble.html"));
    return bubbleWin;
}

function maxBubbleHeight() {
    const area = getSelectedDisplay().workArea;
    // 与网页版一致：面板最高 560px，避免超出工作区
    return Math.max(220, Math.min(560, area.height - 24));
}

function buildBubbleView(type) {
    if (type === "mini") {
        return {
            loggedIn,
            offline,
            serverUrl,
            compact: copy.buildMini({ loggedIn, summary })
        };
    }
    if (type === "panel") {
        return {
            loggedIn,
            offline,
            serverUrl,
            muted: prefs.muted,
            summary: summary
                ? {
                      today: summary.today,
                      now: summary.now,
                      stats: summary.stats,
                      preview: summary.preview,
                      nextReminder: summary.nextReminder
                  }
                : null
        };
    }
    return bubbleData || {};
}

function renderBubble(force) {
    if (!bubbleWin || bubbleWin.isDestroyed() || !bubbleType) return;
    if (!bubbleReady && !force) return;
    const data = buildBubbleView(bubbleType);
    sendTo(bubbleWin, "bubble:render", {
        type: bubbleType,
        data,
        maxHeight: maxBubbleHeight(),
        playSound: bubbleType === "reminder" && !prefs.muted
    });
}

function showBubble(type, data, autoHideMs) {
    if (!petWin || petWin.isDestroyed() || petHidden) return;
    debugLog("bubble", `show ${type} visible=${bubbleVisible}`);
    if (bubbleShowTimer) {
        clearTimeout(bubbleShowTimer);
        bubbleShowTimer = null;
    }
    bubbleType = type;
    bubbleData = data || null;
    bubbleDirty = false;
    createBubbleWindow();
    renderBubble();
    // 小气泡 / 完整面板 / 隐藏播报打开时，设置浮窗让位（与旧版同一个气泡容器一致）
    if (type === "mini" || type === "panel" || type === "notice") closeSettingsWindow();
    if (autoHideMs) scheduleBubbleHide(autoHideMs);
    else clearBubbleHide();
}

function scheduleBubbleHide(ms) {
    if (bubbleHideTimer) {
        clearTimeout(bubbleHideTimer);
        bubbleHideTimer = null;
    }
    if (!ms || bubbleHover) return;
    bubbleHideTimer = setTimeout(() => {
        bubbleHideTimer = null;
        if (bubbleHover) return;
        hideBubble();
    }, ms);
}

function clearBubbleHide() {
    if (!bubbleHideTimer) return;
    clearTimeout(bubbleHideTimer);
    bubbleHideTimer = null;
}

function hideBubble(options) {
    const opts = options || {};
    if (bubbleType) debugLog("bubble", `hide ${bubbleType}`);
    if (bubbleShowTimer) {
        clearTimeout(bubbleShowTimer);
        bubbleShowTimer = null;
    }
    clearBubbleHide();
    bubbleType = null;
    bubbleData = null;
    bubbleDirty = false;
    bubbleHover = false;
    bubbleSize = { width: 0, height: 0 };
    if (bubbleWin && !bubbleWin.isDestroyed() && bubbleVisible) {
        sendTo(bubbleWin, "bubble:hidden", true);
        bubbleWin.hide();
    }
    bubbleVisible = false;
    if (!opts.silent) setTimeout(maybeShowNextReminder, 350);
}

// 桌宠可视区域（不含窗口四周的透明内边距）
function petVisualRect() {
    if (!petWin || petWin.isDestroyed()) return null;
    const bounds = petWin.getBounds();
    return {
        left: bounds.x + PET_PADDING,
        top: bounds.y + PET_PADDING,
        right: bounds.x + PET_PADDING + prefs.size,
        bottom: bounds.y + PET_PADDING + prefs.size,
        width: prefs.size,
        height: prefs.size
    };
}

/**
 * 按旧版桌宠的贴边规则计算气泡/设置浮窗的位置：
 * - 面板：优先在桌宠上方，左右两种对齐依次尝试，放不下再看下方
 * - 小气泡：按桌宠在中线左右决定向左还是向右展开，优先上方
 * - 桌宠镜像后气泡沿中线反射到另一侧，与当前朝向一致
 * 返回的 x/y 是窗口坐标（已含透明内边距）。
 */
function computeFloatingBounds(mode, cardWidth, cardHeight) {
    const pet = petVisualRect();
    if (!pet) return null;
    const display = screen.getDisplayMatching({
        x: pet.left,
        y: pet.top,
        width: pet.width,
        height: pet.height
    });
    const area = display.workArea;
    const pad = BUBBLE_PADDING;
    const edge = 10;
    const gap = mode === "mini" ? 8 : 12;
    const width = cardWidth + pad * 2;
    const height = cardHeight + pad * 2;
    const isRight = pet.left + pet.width / 2 > area.x + area.width / 2;
    // 气泡跟随桌宠当前朝向：镜像后沿中线反射到另一侧
    const preferRight = isRight !== shouldFlip();

    // 旧版小气泡会与桌宠重叠 20px，面板则在桌宠左右外侧 4px
    const rightAlignedLeft =
        mode === "mini" ? pet.left + 20 - cardWidth - pad : pet.right + 4 - cardWidth - pad;
    const leftAlignedLeft = mode === "mini" ? pet.right - 20 - pad : pet.left - 4 - pad;
    const aboveTop = pet.top - gap - cardHeight - pad;
    const belowTop = pet.bottom + gap - pad;

    const candidates = [];
    if (mode === "mini") {
        // 先按镜像后的朝向展开，贴边放不下时再退到另一侧
        for (const side of [preferRight, !preferRight]) {
            const x = side ? rightAlignedLeft : leftAlignedLeft;
            candidates.push({ above: true, alignRight: side, x, y: aboveTop });
            candidates.push({ above: false, alignRight: side, x, y: belowTop });
        }
    } else {
        for (const above of [true, false]) {
            for (const alignRight of preferRight ? [true, false] : [false, true]) {
                candidates.push({
                    above,
                    alignRight,
                    x: alignRight ? rightAlignedLeft : leftAlignedLeft,
                    y: above ? aboveTop : belowTop
                });
            }
        }
    }

    const fits = (candidate) => {
        const cardLeft = candidate.x + pad;
        const cardTop = candidate.y + pad;
        return (
            cardLeft >= area.x + edge &&
            cardLeft + cardWidth <= area.x + area.width - edge &&
            cardTop >= area.y + edge &&
            cardTop + cardHeight <= area.y + area.height - edge
        );
    };
    let chosen = candidates.find(fits);
    if (!chosen) {
        chosen = { ...candidates[0] };
        const cardLeft = clamp(
            chosen.x + pad,
            area.x + edge,
            area.x + area.width - cardWidth - edge
        );
        const cardTop = clamp(
            chosen.y + pad,
            area.y + edge,
            area.y + area.height - cardHeight - edge
        );
        chosen.x = cardLeft - pad;
        chosen.y = cardTop - pad;
    }

    return {
        x: Math.round(alignDip(chosen.x, display.scaleFactor)),
        y: Math.round(alignDip(chosen.y, display.scaleFactor)),
        width,
        height,
        above: chosen.above,
        alignRight: chosen.alignRight
    };
}

function positionBubbleWindow(width, height) {
    if (!bubbleWin || bubbleWin.isDestroyed()) return { above: true, alignRight: true };
    const mode = bubbleType === "mini" || bubbleType === "notice" ? "mini" : "panel";
    const bounds = computeFloatingBounds(mode, width - BUBBLE_PADDING * 2, height - BUBBLE_PADDING * 2);
    if (!bounds) return { above: true, alignRight: true };
    bubbleWin.setBounds({ x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height });
    return { above: bounds.above, alignRight: bounds.alignRight };
}

function repositionBubbleIfVisible() {
    if (!bubbleVisible || !bubbleWin || bubbleWin.isDestroyed()) return;
    if (!bubbleSize.width || !bubbleSize.height) return;
    const placement = positionBubbleWindow(bubbleSize.width, bubbleSize.height);
    sendTo(bubbleWin, "bubble:placement", placement);
}

function applySettingsBounds() {
    if (!settingsWin || settingsWin.isDestroyed()) return;
    if (!settingsSize.width || !settingsSize.height) return;
    let bounds = computeFloatingBounds(
        "panel",
        settingsSize.width - BUBBLE_PADDING * 2,
        settingsSize.height - BUBBLE_PADDING * 2
    );
    if (!bounds) {
        // 桌宠隐藏时从托盘打开设置，先贴到当前显示器右上角
        const area = getSelectedDisplay().workArea;
        bounds = {
            x: area.x + area.width - settingsSize.width - 20,
            y: area.y + 20,
            width: settingsSize.width,
            height: settingsSize.height
        };
    }
    settingsWin.setBounds({ x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height });
}

function repositionSettingsIfVisible() {
    if (!settingsWin || settingsWin.isDestroyed() || !settingsWin.isVisible()) return;
    applySettingsBounds();
}

function closeSettingsWindow() {
    if (settingsWin && !settingsWin.isDestroyed()) {
        try {
            settingsWin.close();
        } catch {
            /* 已销毁时忽略 */
        }
    }
    settingsWin = null;
    settingsSize = { width: 0, height: 0 };
}

function showMini() {
    showBubble("mini", null, 7000);
}

function showPanel() {
    showBubble("panel", null, 10000);
}

function toggleMini() {
    if (bubbleVisible && bubbleType === "mini") {
        hideBubble();
        return;
    }
    showMini();
}

function togglePanel() {
    if (bubbleVisible && bubbleType === "panel") {
        hideBubble();
        return;
    }
    showPanel();
}

function showMiniNotice(kind) {
    if (!petWin || petWin.isDestroyed() || petHidden) return;
    hideBubble({ silent: true });
    showBubble("notice", copy.buildNotice(kind), kind === "goodbye" ? 0 : 7000);
}

// ---------- 提醒队列 ----------
function enqueueNotice(notice) {
    if (!notice) return;
    // 桌宠收进托盘时不再排队，避免重新显示后一次性弹出一堆积压提醒
    if (petHidden || hiding) {
        notifySystem(notice);
        return;
    }
    if (noticeQueue.length >= 20) noticeQueue.shift();
    noticeQueue.push(notice);
    maybeShowNextReminder();
}

function notifySystem(notice) {
    if (!notice || !Notification.isSupported()) return;
    try {
        new Notification({
            title: notice.kicker || "待办提醒",
            body: notice.title || "",
            silent: prefs.muted
        }).show();
    } catch {
        /* 通知失败不影响提醒队列 */
    }
}

function maybeShowNextReminder() {
    if (noticeQueue.length === 0) return;
    if (!petWin || petWin.isDestroyed() || petHidden || hiding || petDrag) return;
    if (bubbleType === "reminder" || bubbleType === "panel") return;
    // 旧版设置面板打开时提醒会排队，这里保持同样行为
    if (settingsWin && !settingsWin.isDestroyed()) return;
    const notice = noticeQueue.shift();
    showBubble("reminder", notice, 30000);
    sendTo(petWin, "pet:alert", true);
    // 桌宠窗口异常消失时用系统通知兜底；气泡可见时不再重复弹通知
    if (!petVisible()) notifySystem(notice);
}

function petVisible() {
    return Boolean(petWin && !petWin.isDestroyed() && petWin.isVisible() && !petHidden);
}

// ---------- 显示 / 隐藏 ----------
function hidePet() {
    if (!petWin || petWin.isDestroyed() || petHidden) return;
    if (hiding) {
        if (hideTimer) {
            clearTimeout(hideTimer);
            hideTimer = null;
            finishHide();
        }
        return;
    }
    hiding = true;
    noticeQueue = [];
    showMiniNotice("goodbye");
    hideTimer = setTimeout(() => {
        hideTimer = null;
        finishHide();
    }, 1200);
}

function finishHide() {
    if (!hiding) return;
    // 销毁前再存一次位置，避免隐藏后丢失最后一次移动
    saveDisplayState();
    hiding = false;
    if (hideTimer) {
        clearTimeout(hideTimer);
        hideTimer = null;
    }
    petHidden = true;
    hideBubble({ silent: true });
    closeSettingsWindow();
    destroyPetWindow();
    updateTrayMenu();
}

function showPet() {
    if (petHidden || !petWin || petWin.isDestroyed()) {
        const wasHidden = petHidden;
        petHidden = false;
        welcomeOnReady = wasHidden;
        createPetWindow();
        updateTrayMenu();
        return;
    }
    if (hideTimer) {
        clearTimeout(hideTimer);
        hideTimer = null;
    }
    hiding = false;
    petHidden = false;
    hoverInside = null;
    lastIgnore = null;
    petWin.showInactive();
    applyHoverIgnore(true);
    keepPetOnTop();
    setTimeout(keepPetOnTop, 30);
    repositionSettingsIfVisible();
    repositionChatIfVisible();
    sendTo(petWin, "app:state", buildStatePayload());
    sendTo(petWin, "pet:alert", false);
    showMiniNotice("welcome");
    updateTrayMenu();
}

function restartDesktop() {
    allowQuit = true;
    const portableExecutable = process.env.PORTABLE_EXECUTABLE_FILE;
    if (portableExecutable) app.relaunch({ execPath: portableExecutable });
    else app.relaunch();
    app.exit(0);
}

// ---------- 外部程序 / 窗口 ----------
function openExternal(value) {
    try {
        const url = new URL(String(value || ""));
        if (url.protocol === "http:" || url.protocol === "https:") {
            void shell.openExternal(url.href);
        }
    } catch {
        /* 非法地址忽略 */
    }
}

function openLoginWindow() {
    closeSettingsWindow();
    if (loginWin && !loginWin.isDestroyed()) {
        loginWin.show();
        loginWin.focus();
        return;
    }
    const area = getSelectedDisplay().workArea;
    const width = Math.min(460, area.width);
    const height = Math.min(620, area.height);
    loginWin = new BrowserWindow({
        width,
        height,
        x: area.x + Math.max(0, Math.floor((area.width - width) / 2)),
        y: area.y + Math.max(0, Math.floor((area.height - height) / 2)),
        minWidth: Math.min(380, width),
        minHeight: Math.min(520, height),
        title: "登录 GitStatus 桌宠",
        autoHideMenuBar: true,
        // 登录页是独立的浅色一次性窗口，不参与全站深浅配色，底色固定
        backgroundColor: "#f3f7f2",
        icon: trayIconPath,
        webPreferences: {
            preload: preloadPath,
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true
        }
    });
    loginWin.setMenuBarVisibility(false);
    loginWin.loadURL(loginUrl).catch(() => {
        if (loginWin && !loginWin.isDestroyed()) {
            void loginWin.loadFile(offlinePage, { query: { server: serverUrl, target: "login" } });
        }
    });
    loginWin.on("closed", () => {
        loginWin = null;
        maybeShowNextReminder();
    });
}

function openTodoWindow(add, forceReload) {
    closeSettingsWindow();
    const target = `${todoUrl}${add ? "?add=1" : ""}`;
    if (todoWin && !todoWin.isDestroyed()) {
        todoWin.show();
        todoWin.focus();
        if (forceReload || add || !String(todoWin.webContents.getURL()).includes("/pages/todo.html")) {
            void todoWin.loadURL(target);
        }
        return;
    }
    const area = getSelectedDisplay().workArea;
    const width = Math.min(1280, area.width);
    const height = Math.min(860, area.height);
    todoWin = new BrowserWindow({
        width,
        height,
        x: area.x + Math.max(0, Math.floor((area.width - width) / 2)),
        y: area.y + Math.max(0, Math.floor((area.height - height) / 2)),
        minWidth: Math.min(900, width),
        minHeight: Math.min(600, height),
        title: "GitStatus 待办",
        autoHideMenuBar: true,
        backgroundColor: pageBackgroundColor(),
        icon: trayIconPath,
        show: false,
        webPreferences: {
            preload: pagesPreloadPath,
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            backgroundThrottling: false
        }
    });
    todoWin.setMenuBarVisibility(false);
    todoWin.once("ready-to-show", () => {
        if (!todoWin || todoWin.isDestroyed()) return;
        todoWin.show();
        todoWin.focus();
    });
    todoWin.loadURL(target).catch(() => {
        if (todoWin && !todoWin.isDestroyed()) {
            void todoWin.loadFile(offlinePage, { query: { server: serverUrl, target: "todo" } });
        }
    });
    todoWin.on("closed", () => {
        todoWin = null;
        maybeShowNextReminder();
    });
}

function openChatWindow() {
    closeSettingsWindow();
    if (chatWin && !chatWin.isDestroyed()) {
        // 已经是完整页形态：托盘/菜单里的「打开助手」只做显示与聚焦，
        // 不把用户正在用的大窗打回浮窗；要回到浮窗就把这扇窗关掉再开
        if (chatMode === "page") {
            chatWin.show();
            chatWin.focus();
            return;
        }
        applyChatBounds();
        if (chatWin.isVisible()) {
            chatWin.focus();
            chatWin.moveTop();
        } else {
            showFloatingWindow(chatWin, { focus: true });
            sendTo(chatWin, "chat:shown", true);
        }
        return;
    }
    hideBubble({ silent: true });
    const width = CHAT_WIDTH + BUBBLE_PADDING * 2;
    const cardHeight = Math.min(CHAT_MAX_HEIGHT, getSelectedDisplay().workArea.height - 24);
    chatSize = { width, height: cardHeight + BUBBLE_PADDING * 2 };
    chatWin = new BrowserWindow({
        width,
        height: chatSize.height,
        show: false,
        frame: false,
        transparent: true,
        backgroundColor: "#00000000",
        resizable: false,
        movable: false,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        skipTaskbar: true,
        alwaysOnTop: true,
        hasShadow: false,
        thickFrame: false,
        focusable: true,
        title: "GitStatus AI 助手",
        icon: trayIconPath,
        webPreferences: {
            preload: preloadPath,
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            // 变形为完整页后要走 SSE 流式输出，后台节流会把回复卡在半途
            backgroundThrottling: false
        }
    });
    chatWin.setMenuBarVisibility(false);
    chatWin.setBackgroundColor("#00000000");
    chatWin.setHasShadow(false);
    chatWin.setAlwaysOnTop(true, "screen-saver");
    // 变形为完整页后页面里会有外链与站内跳转：外链交系统浏览器，站内留在本窗口
    chatWin.webContents.setWindowOpenHandler(({ url }) => {
        openExternal(url);
        return { action: "deny" };
    });
    chatWin.webContents.on("will-navigate", (event, url) => {
        if (chatMode !== "page") return;
        if (url.startsWith(serverUrl)) return;
        event.preventDefault();
        openExternal(url);
    });
    if (process.env.PET_DEBUG === "1") {
        chatWin.webContents.on("console-message", (_event, _level, message) => {
            debugLog("chat-renderer", message);
        });
    }
    // 等页面首帧画完再贴到桌宠旁，避免先闪一下旧位置
    chatWin.once("ready-to-show", () => {
        setTimeout(() => {
            if (!chatWin || chatWin.isDestroyed() || chatWin.isVisible()) return;
            applyChatBounds();
            showFloatingWindow(chatWin, { focus: true });
            sendTo(chatWin, "chat:shown", true);
        }, 60);
    });
    void chatWin.loadFile(path.join(rendererDir, "chat.html"));
    chatWin.on("closed", () => {
        if (chatAbort) {
            chatAbort.abort();
            chatAbort = null;
        }
        chatWin = null;
        // 窗口没了就回到默认的浮窗形态，下次双击桌宠仍是贴桌宠的小窗
        chatMode = "float";
        chatSize = { width: 0, height: 0 };
        maybeShowNextReminder();
    });
}

function applyChatBounds() {
    if (!chatWin || chatWin.isDestroyed()) return;
    // 完整页形态是大窗，不能按桌宠位置去摆
    if (chatMode !== "float") return;
    if (!chatSize.width || !chatSize.height) return;
    let bounds = computeFloatingBounds(
        "panel",
        chatSize.width - BUBBLE_PADDING * 2,
        chatSize.height - BUBBLE_PADDING * 2
    );
    if (!bounds) {
        // 桌宠隐藏时从托盘打开：先贴到当前显示器右上角
        const area = getSelectedDisplay().workArea;
        bounds = {
            x: area.x + area.width - chatSize.width - 20,
            y: area.y + 20,
            width: chatSize.width,
            height: chatSize.height
        };
    }
    chatWin.setBounds({ x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height });
}

function closeChatWindow() {
    if (chatWin && !chatWin.isDestroyed()) {
        try {
            chatWin.close();
        } catch {
            /* 已销毁时忽略 */
        }
    }
    chatWin = null;
    chatMode = "float";
    chatSize = { width: 0, height: 0 };
}

function repositionChatIfVisible() {
    if (chatMode !== "float") return;
    if (!chatWin || chatWin.isDestroyed() || !chatWin.isVisible()) return;
    applyChatBounds();
}

/**
 * 双击桌宠：浮窗已显示就关掉，否则打开。
 * 与托盘/右键菜单的 openChatWindow 区分——那里始终是「打开或聚焦」。
 */
function toggleChatWindow() {
    if (chatWin && !chatWin.isDestroyed() && chatWin.isVisible()) {
        closeChatWindow();
        return;
    }
    openChatWindow();
}

/**
 * 在当前助手窗口里打开完整对话页：同一实例原地变形，不另开一扇窗。
 * 浮窗是 frameless + transparent 的贴宠卡片，完整页需要标题栏才能最大化与关闭，
 * 所以要把窗口形态整个翻过来；变形后同一个 preload 会按远程页分支重跑，
 * 页面只拿到登录态与配色桥，拿不到 desktopApi。
 */
function presentChatPage() {
    if (!chatWin || chatWin.isDestroyed()) {
        openChatWindow();
        if (!chatWin || chatWin.isDestroyed()) return;
    }
    if (chatMode === "page") {
        chatWin.show();
        chatWin.focus();
        if (!String(chatWin.webContents.getURL()).includes("/pages/chat.html")) {
            void chatWin.loadURL(chatUrl);
        }
        return;
    }
    chatMode = "page";
    const area = getSelectedDisplay().workArea;
    const width = Math.min(1120, area.width);
    const height = Math.min(820, area.height);
    // 顺序要紧：Windows 上透明只在无边框下有意义，先把框立起来再去透明
    try {
        chatWin.setFrame(true);
    } catch (error) {
        debugLog("chat-morph", `setFrame(true) failed: ${String(error)}`);
    }
    try {
        chatWin.setTransparent(false);
    } catch (error) {
        debugLog("chat-morph", `setTransparent(false) failed: ${String(error)}`);
    }
    chatWin.setAlwaysOnTop(false);
    chatWin.setResizable(true);
    chatWin.setMaximizable(true);
    chatWin.setMinimizable(true);
    chatWin.setFullScreenable(true);
    // 浮窗靠主进程摆位所以锁了拖动，完整页必须能用手拖走
    chatWin.setMovable(true);
    chatWin.setSkipTaskbar(false);
    chatWin.setHasShadow(true);
    chatWin.setMinimumSize(Math.min(860, width), Math.min(560, height));
    chatWin.setAutoHideMenuBar(true);
    chatWin.setMenuBarVisibility(false);
    chatWin.setBackgroundColor(pageBackgroundColor());
    // 框重建会把位置一起重置，所以摆尺寸放在形态切换之后
    chatWin.setBounds({
        x: area.x + Math.max(0, Math.floor((area.width - width) / 2)),
        y: area.y + Math.max(0, Math.floor((area.height - height) / 2)),
        width,
        height
    });
    chatWin.show();
    chatWin.focus();
    void chatWin.loadURL(chatUrl);
}

// ---------- AI 助手浮窗数据 ----------
/**
 * 对话接口全部由主进程代理：浮窗是 file:// 页面，直接跨域调不到后端，
 * 且登录 token 只保存在主进程（网页版的 localStorage 与它不互通）。
 */
const CHAT_API = `${serverUrl}/gitstatus/api/chat`;
const MIME_BY_EXT = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".webp": "image/webp",
    ".bmp": "image/bmp",
    ".avif": "image/avif",
    ".pdf": "application/pdf",
    ".txt": "text/plain",
    ".md": "text/markdown",
    ".csv": "text/csv",
    ".json": "application/json",
    ".zip": "application/zip",
    ".doc": "application/msword",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".xls": "application/vnd.ms-excel",
    ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
};

const guessMime = (fileName) =>
    MIME_BY_EXT[path.extname(String(fileName || "")).toLowerCase()] || "application/octet-stream";

/** 发一个 JSON 请求给对话接口；网络错误也归一成返回值，不抛异常 */
async function chatRequest(method, route, body) {
    const headers = { Accept: "application/json" };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    let response;
    try {
        response = await fetch(`${CHAT_API}${route}`, {
            method,
            headers,
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
            signal: AbortSignal.timeout(30000)
        });
    } catch {
        return { ok: false, status: 0, json: null, networkError: true, message: "后台还没有启动喵" };
    }
    let json = null;
    try {
        json = await response.json();
    } catch {
        json = null;
    }
    return {
        ok: response.ok && (!json || json.res !== false),
        status: response.status,
        json,
        networkError: false,
        message: json && typeof json.message === "string" ? json.message : ""
    };
}

/** 浮窗首屏数据：会话列表 + 模型配置状态 */
async function chatStatePayload() {
    const [sessions, llm] = await Promise.all([
        chatRequest("GET", "/sessions"),
        chatRequest("GET", "/llm")
    ]);
    return {
        loggedIn: Boolean(token),
        serverUrl,
        offline: Boolean(sessions.networkError),
        message: sessions.message || "",
        sessions: sessions.ok && sessions.json ? sessions.json.sessions || [] : [],
        llm: llm.ok && llm.json ? llm.json.llm || null : null
    };
}

/** 发一条消息并逐条转发 SSE；返回后窗口已经收到 done / error */
async function chatSendStream(sessionId, content, attachmentIds) {
    if (!token) return { ok: false, message: "请先登录" };
    if (chatAbort) chatAbort.abort();
    const controller = new AbortController();
    chatAbort = controller;
    const target = chatWin;

    try {
        const response = await fetch(
            `${CHAT_API}/sessions/${encodeURIComponent(sessionId)}/messages`,
            {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    Accept: "text/event-stream",
                    Authorization: `Bearer ${token}`
                },
                body: JSON.stringify({ content, attachmentIds }),
                signal: controller.signal
            }
        );

        if (!response.ok || !response.body) {
            let message = `请求失败（${response.status}）`;
            try {
                const json = await response.json();
                if (json && typeof json.message === "string") message = json.message;
            } catch {
                /* 非 JSON 响应 */
            }
            sendTo(target, "chat:stream", { event: "error", data: { message } });
            return { ok: false, message };
        }

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let eventName = "";
        let dataLines = [];

        const flush = () => {
            if (dataLines.length === 0) return;
            const raw = dataLines.join("\n");
            dataLines = [];
            const name = eventName || "message";
            eventName = "";
            let data = null;
            try {
                data = JSON.parse(raw);
            } catch {
                data = null;
            }
            if (data !== null) sendTo(target, "chat:stream", { event: name, data });
        };

        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            let index = buffer.indexOf("\n");
            while (index >= 0) {
                const line = buffer.slice(0, index).replace(/\r$/, "");
                buffer = buffer.slice(index + 1);
                if (line === "") flush();
                else if (line.startsWith(":")) {
                    /* 心跳 */
                } else if (line.startsWith("event:")) eventName = line.slice(6).trim();
                else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
                index = buffer.indexOf("\n");
            }
        }
        flush();
        return { ok: true };
    } catch (error) {
        const aborted = controller.signal.aborted;
        if (!aborted) {
            sendTo(target, "chat:stream", {
                event: "error",
                data: { message: error instanceof Error ? error.message : String(error) }
            });
        }
        return { ok: false, aborted };
    } finally {
        if (chatAbort === controller) chatAbort = null;
    }
}

/** 选文件并上传到对话暂存区 */
async function chatPickAttachments() {
    if (!token) return { ok: false, message: "请先登录" };
    const owner = chatWin && !chatWin.isDestroyed() ? chatWin : undefined;
    const options = {
        title: "选择附件",
        properties: ["openFile", "multiSelections"]
    };
    // 有父窗口时挂上去，模态感更自然；没有则退化成无主对话框
    const result = owner
        ? await dialog.showOpenDialog(owner, options)
        : await dialog.showOpenDialog(options);
    if (result.canceled || result.filePaths.length === 0) return { ok: true, attachments: [] };

    const form = new FormData();
    let count = 0;
    for (const filePath of result.filePaths.slice(0, 5)) {
        try {
            const buffer = fs.readFileSync(filePath);
            const name = path.basename(filePath);
            form.append("files", new Blob([buffer], { type: guessMime(name) }), name);
            count += 1;
        } catch {
            /* 读不到就跳过这个文件 */
        }
    }
    if (count === 0) return { ok: false, message: "没有可上传的文件" };

    let response;
    try {
        response = await fetch(`${CHAT_API}/attachments`, {
            method: "POST",
            headers: { Authorization: `Bearer ${token}` },
            body: form,
            signal: AbortSignal.timeout(60000)
        });
    } catch {
        return { ok: false, message: "后台还没有启动喵" };
    }
    let json = null;
    try {
        json = await response.json();
    } catch {
        json = null;
    }
    if (!response.ok || !json || json.res === false) {
        return { ok: false, message: (json && json.message) || `上传失败（${response.status}）` };
    }
    return { ok: true, attachments: Array.isArray(json.attachments) ? json.attachments : [] };
}

async function chatRemoveAttachment(id) {
    const result = await chatRequest("DELETE", `/attachments/${Number(id)}`);
    return { ok: result.ok, message: result.message };
}

function openSettingsWindow() {
    closeChatWindow();
    if (settingsWin && !settingsWin.isDestroyed()) {
        applySettingsBounds();
        if (settingsWin.isVisible()) {
            settingsWin.focus();
            settingsWin.moveTop();
        } else {
            showFloatingWindow(settingsWin, { focus: true });
            sendTo(settingsWin, "settings:shown", true);
        }
        return;
    }
    hideBubble({ silent: true });
    const width = SETTINGS_WIDTH + BUBBLE_PADDING * 2;
    const cardHeight = Math.min(560, getSelectedDisplay().workArea.height - 24);
    settingsSize = { width, height: cardHeight + BUBBLE_PADDING * 2 };
    settingsWin = new BrowserWindow({
        width,
        height: settingsSize.height,
        show: false,
        frame: false,
        transparent: true,
        backgroundColor: "#00000000",
        resizable: false,
        movable: false,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        skipTaskbar: true,
        alwaysOnTop: true,
        hasShadow: false,
        thickFrame: false,
        focusable: true,
        title: "GitStatus 桌宠设置",
        icon: trayIconPath,
        webPreferences: {
            preload: preloadPath,
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true
        }
    });
    settingsWin.setMenuBarVisibility(false);
    settingsWin.setBackgroundColor("#00000000");
    settingsWin.setHasShadow(false);
    settingsWin.setAlwaysOnTop(true, "screen-saver");
    if (process.env.PET_DEBUG === "1") {
        settingsWin.webContents.on("console-message", (_event, _level, message) => {
            debugLog("settings-renderer", message);
        });
    }
    // 等页面量好高度再显示；1 秒没量到就按默认高度贴到桌宠旁
    settingsWin.once("ready-to-show", () => {
        setTimeout(() => {
            if (!settingsWin || settingsWin.isDestroyed() || settingsWin.isVisible()) return;
            applySettingsBounds();
            showFloatingWindow(settingsWin, { focus: true });
            sendTo(settingsWin, "settings:shown", true);
        }, 900);
    });
    settingsWin.on("closed", () => {
        settingsWin = null;
        settingsSize = { width: 0, height: 0 };
        maybeShowNextReminder();
    });
    void settingsWin.loadFile(path.join(rendererDir, "settings.html"));
}

// 设置窗口打开后，主进程同步一次完整状态
function settingsStatePayload() {
    debugLog("settings", `state petImage=${petImageDataUrl ? petImageDataUrl.length : 0} loggedIn=${loggedIn} offline=${offline}`);
    return {
        ...buildStatePayload(),
        petImage: petImageDataUrl
    };
}

let backendLaunching = false;

/** 探一次接口判断后台是否在运行（未登录时也能区分网络错误） */
async function isBackendUp() {
    const probe = await api.summary("");
    return !probe.networkError;
}

/**
 * 拉起 GitStatus 后台服务本身。
 * 与“一键启动项目”不同，这里启动的是本仓库的后端进程，供后台未运行时一键恢复。
 */
async function startBackendFromDesktop() {
    if (backendLaunching) return { ok: false, message: "后台正在启动中喵" };
    if (await isBackendUp()) {
        await refreshSummary();
        return { ok: true, message: "后台已经在运行喵" };
    }
    const backendLaunch = currentBackendLaunch();
    if (!backendLaunch.command || !backendLaunch.cwd) {
        return { ok: false, message: "还没设置后台项目目录，先在设置里填写喵" };
    }

    backendLaunching = true;
    try {
        const child = launchBackendProcess();
        backendChildPid = child.pid ?? null;

        const deadline = Date.now() + 40000;
        while (Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, 1200));
            if (await isBackendUp()) {
                await refreshSummary();
                updateTrayMenu();
                return { ok: true, message: "后台已启动喵" };
            }
        }
        return { ok: false, message: "后台启动超时，看看 src/output/logs 里的当天日志" };
    } catch (error) {
        return { ok: false, message: `启动失败：${error.message}` };
    } finally {
        backendLaunching = false;
    }
}

async function stopBackendFromDesktop() {
    if (!(await isBackendUp())) {
        await refreshSummary();
        return { ok: true, message: "后台没有在运行喵" };
    }
    killBackendProcessTree();
    // 等端口释放，避免重启时新进程抢不到端口
    for (let i = 0; i < 20; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 400));
        if (!(await isBackendUp())) {
            backendChildPid = null;
            await refreshSummary();
            updateTrayMenu();
            return { ok: true, message: "后台已停止喵" };
        }
    }
    return { ok: false, message: "停止超时，可能还有残留进程" };
}

async function restartBackendFromDesktop() {
    const stopped = await stopBackendFromDesktop();
    if (!stopped.ok) return stopped;
    return startBackendFromDesktop();
}

/** 启动时自动检测：本机后端没跑就静默拉起，成功后不打扰 */
async function autoStartBackend() {
    if (!isLocalServer()) return;
    // 给同时在外部启动的后台留一点时间，避免刚起就被判定为离线
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const result = await startBackendFromDesktop();
    if (!result.ok) showBackendNotice(result.message);
}

/** 托盘动作统一入口：先提示进度，完成后提示结果 */
async function runBackendAction(action) {
    const pending = {
        start: "正在启动后台…",
        stop: "正在停止后台…",
        restart: "正在重启后台…"
    }[action];
    if (pending) showBackendNotice(pending);
    const result =
        action === "stop"
            ? await stopBackendFromDesktop()
            : action === "restart"
              ? await restartBackendFromDesktop()
              : await startBackendFromDesktop();
    showBackendNotice(result && result.message ? result.message : "操作完成");
}

function showBackendNotice(message) {
    if (Notification.isSupported()) {
        new Notification({ title: "GitStatus 后台", body: message, silent: true }).show();
        return;
    }
    dialog.showMessageBox({ type: "info", title: "GitStatus 后台", message });
}
// ---------- 桌面端自更新 ----------
// 托盘「检查并更新」：在源码仓库执行 git pull → npm install → npm run dist，
// 再用退出后脚本把新产物覆盖到便携 exe 并重启。
// 仓库根复用「后台项目目录」（开发态默认仓库根，打包态由设置项指定）。
let updating = false;
// 设置面板「检查更新」的结果：待更新提交数，用于更新按钮的小红点
let updateChecking = false;
let updateBehind = 0;
const updateLogPath = path.join(app.getPath("userData"), "desktop-update.log");

function writeUpdateLog(text) {
    try {
        fs.appendFileSync(updateLogPath, text.endsWith("\n") ? text : text + "\n");
    } catch {
        /* 日志失败不影响更新 */
    }
}

function resolveRepoRoot() {
    const cwd = String(currentBackendLaunch().cwd || "").trim();
    return cwd && fs.existsSync(cwd) ? cwd : "";
}

/** 校验目录是否能作为更新用的源码仓库根 */
function isValidRepoRoot(dir) {
    if (!dir) return false;
    try {
        if (!fs.existsSync(path.join(dir, ".git"))) return false;
        return fs.existsSync(path.join(dir, "desktop", "package.json"));
    } catch {
        return false;
    }
}

async function pickRepoRoot() {
    const current = resolveRepoRoot();
    const result = await dialog.showOpenDialog({
        title: "选择 GitStatus 源码仓库目录",
        defaultPath: isValidRepoRoot(current) ? current : undefined,
        properties: ["openDirectory"]
    });
    if (result.canceled || !result.filePaths.length) return "";
    const dir = result.filePaths[0];
    if (!isValidRepoRoot(dir)) {
        dialog.showErrorBox(
            "目录不合法",
            `所选目录不是 GitStatus 源码仓库：\n${dir}\n需要同时包含 .git 与 desktop/ 目录。`
        );
        return "";
    }
    prefs.backendCwd = dir;
    savePrefs();
    backendLaunchCache = null;
    return dir;
}

/** 取输出末尾几行，用于把命令的真实报错（stderr）带进提示 */
function tailOutput(output) {
    const lines = String(output || "")
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
    return lines.slice(-3).join(" / ");
}

/** 执行单个命令并收集输出到更新日志；env 用于按需覆盖代理环境变量 */
function runStep(command, args, cwd, env) {
    return new Promise((resolve, reject) => {
        const child = spawn(command, args, {
            cwd: cwd || undefined,
            windowsHide: true,
            env: env || process.env
        });
        let output = "";
        const collect = (chunk) => {
            const text = String(chunk);
            output += text;
            writeUpdateLog(text.trimEnd());
        };
        if (child.stdout) child.stdout.on("data", collect);
        if (child.stderr) child.stderr.on("data", collect);
        child.on("error", reject);
        child.on("close", (code) => {
            if (code === 0) return resolve(output);
            // 只报退出码看不出原因（连不上网、冲突、权限都挤在 128 里），所以带上命令末尾的输出
            const tail = tailOutput(output);
            reject(new Error(`命令失败（退出码 ${code}）：${command} ${args.join(" ")}${tail ? `\n${tail}` : ""}`));
        });
    });
}

/** 更新/检查共用的 git 参数与环境变量（代理策略） */
function gitProxyArgs(repoRoot) {
    const args = ["-C", repoRoot];
    const env = { ...process.env };
    if (prefs.updateProxy) {
        const proxy = readRepoGitProxy(repoRoot);
        if (proxy) args.push("-c", `http.proxy=${proxy}`, "-c", `https.proxy=${proxy}`);
    } else {
        args.push("-c", "http.proxy=", "-c", "https.proxy=");
        for (const key of ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"]) {
            delete env[key];
        }
    }
    return { args, env };
}

/** 检查远端是否有新提交：fetch 后比较本地 HEAD 与上游分支 */
async function checkForUpdates(repoRoot) {
    const { args, env } = gitProxyArgs(repoRoot);
    try {
        await runStep("git", [...args, "fetch", "--prune", "--quiet"], repoRoot, env);
    } catch (error) {
        throw withDirectConnectHint(repoRoot, error);
    }
    const output = await runStep("git", [...args, "rev-list", "--count", "HEAD..@{u}"], repoRoot, env);
    return Number(String(output).trim()) || 0;
}

/** 强制直连却连不上远端时，把可执行的引导拼到原错误后面（已勾选代理则不提示，免得指错方向） */
function withDirectConnectHint(repoRoot, error) {
    if (!error || prefs.updateProxy) return error;
    const message = String(error.message || "");
    const networkFailure = /unable to access|Failed to connect|Could not connect|Couldn't connect|Connection was reset|Recv failure|Connection timed out|Could not resolve host/i.test(message);
    if (!networkFailure) return error;
    const proxy = readRepoGitProxy(repoRoot) || readGlobalGitProxy();
    const hint = proxy
        ? `当前按强制直连检查更新，直连远端失败；检测到可用的 Git 代理 ${proxy}，在设置里勾选「更新时使用 Git 代理」即可改走代理。`
        : "当前按强制直连检查更新，直连远端失败；请先为仓库或全局配置 Git 代理（http.proxy），再在设置里勾选「更新时使用 Git 代理」。";
    error.message = `${message}\n${hint}`;
    return error;
}

/** 读取仓库局部 git 代理（先 http.proxy，再 https.proxy） */
function readRepoGitProxy(repoRoot) {
    for (const key of ["http.proxy", "https.proxy"]) {
        try {
            const value = String(
                execFileSync("git", ["-C", repoRoot, "config", "--local", "--get", key], {
                    encoding: "utf8",
                    windowsHide: true
                })
            ).trim();
            if (value) return value;
        } catch {
            /* 未配置则继续 */
        }
    }
    return "";
}

/** 读取全局 git 代理（项目局部未配置时的回退） */
function readGlobalGitProxy() {
    for (const key of ["http.proxy", "https.proxy"]) {
        try {
            const value = String(
                execFileSync("git", ["config", "--global", "--get", key], {
                    encoding: "utf8",
                    windowsHide: true
                })
            ).trim();
            if (value) return value;
        } catch {
            /* 未配置则继续 */
        }
    }
    return "";
}

/**
 * 按开关状态同步仓库局部 git 代理：
 * 勾选时把当前生效的代理（局部优先，否则全局）写入 .git/config 的 http(s).proxy；
 * 取消时移除这两项局部配置。
 */
function syncRepoGitProxy(repoRoot, enabled) {
    if (!isValidRepoRoot(repoRoot)) return { ok: false, message: "仓库目录无效，无法设置代理" };
    try {
        if (enabled) {
            const proxy = readRepoGitProxy(repoRoot) || readGlobalGitProxy();
            if (!proxy) {
                return { ok: false, message: "未找到可用的 Git 代理（本仓库与全局都没配置 http.proxy）" };
            }
            execFileSync("git", ["-C", repoRoot, "config", "--local", "http.proxy", proxy], { windowsHide: true });
            execFileSync("git", ["-C", repoRoot, "config", "--local", "https.proxy", proxy], { windowsHide: true });
            return { ok: true, message: `已为本仓库设置局部代理：${proxy}` };
        }
        for (const key of ["http.proxy", "https.proxy"]) {
            try {
                execFileSync("git", ["-C", repoRoot, "config", "--local", "--unset-all", key], {
                    windowsHide: true,
                    stdio: "ignore"
                });
            } catch {
                /* 未配置时忽略 */
            }
        }
        return { ok: true, message: "已移除本仓库的局部 Git 代理（更新时强制直连）" };
    } catch (error) {
        return { ok: false, message: error && error.message ? error.message : String(error) };
    }
}

function showUpdateNotice(title, message) {
    if (Notification.isSupported()) {
        new Notification({ title, body: message, silent: false }).show();
        return;
    }
    dialog.showMessageBox({ type: "info", title, message });
}

/**
 * 更新完成后要重新拉起的可执行文件。
 * 便携版用 Electron 注入的原始 exe 路径；从 dist\\win-unpacked 直接运行时，构建会原地重写
 * 同一个路径，所以 execPath 本身就是可复用的目标；开发态（electron .）返回空串。
 */
function resolveRestartTarget(desktopDir) {
    const portable = String(process.env.PORTABLE_EXECUTABLE_FILE || "").trim();
    if (portable) return portable;
    const exe = String(process.execPath || "");
    if (!exe) return "";
    const unpacked = `${path.join(desktopDir, "dist", "win-unpacked")}\\`.toLowerCase();
    return exe.toLowerCase().startsWith(unpacked) ? exe : "";
}

/**
 * 生成进程外重建脚本：等本进程结束 → 装依赖 → 打包 → 拉起新版本。
 * 打包不能在桌宠进程内做：electron-builder 第一步就清空 dist\\win-unpacked，
 * 而从那里启动的桌宠正锁着里面的文件，必然 EBUSY。
 * 拆成纯返文本的函数，便于单独校验脚本内容。
 */
function buildRebuildScript(options) {
    const { desktopDir, distDir, targetExe, reuseUnpacked, pid, logPath } = options;
    return [
        "@echo off",
        // 脚本本身按 utf8 写入，不改代码页的话下面的中文进度提示会乱码
        "chcp 65001 >nul",
        "setlocal",
        `set "LOG=${logPath}"`,
        `set "DIST=${distDir}"`,
        `set "TARGET=${targetExe}"`,
        `set "REUSE=${reuseUnpacked ? 1 : 0}"`,
        'set "ICACHEDIR=%LOCALAPPDATA%\\Microsoft\\Windows\\Explorer"',
        `echo ===== ${new Date().toISOString()} 桌宠已退出，开始重建 ===== >> "%LOG%"`,
        ":wait",
        `tasklist /FI "PID eq ${pid}" /NH 2>nul | find "${pid}" >nul`,
        "if not errorlevel 1 (",
        "  timeout /t 1 /nobreak >nul",
        "  goto wait",
        ")",
        `cd /d "${desktopDir}" || goto fail`,
        "echo [1/2] 安装依赖…（本窗口是更新进度，请勿关闭）",
        'call npm install --no-audit --no-fund >> "%LOG%" 2>&1 || goto fail',
        "echo [2/2] 重新打包，可能需要几分钟…",
        'call npm run dist >> "%LOG%" 2>&1 || goto fail',
        // /o-d 按修改时间降序，取第一个就是最新产物
        'set "NEWEXE="',
        'for /f "delims=" %%f in (\'dir /b /a-d /o-d "%DIST%\\*.exe" 2^>nul\') do if not defined NEWEXE set "NEWEXE=%DIST%\\%%f"',
        "if not defined NEWEXE goto fail",
        "if not defined TARGET goto no_target",
        // win-unpacked 下的 exe 已被构建原地重写，把便携包 copy 进去会破坏同级 dll 依赖
        'if "%REUSE%"=="1" goto launch',
        'if /i "%TARGET%"=="%NEWEXE%" goto launch',
        'copy /y "%NEWEXE%" "%TARGET%" >nul || goto fail',
        ":launch",
        'start "" "%TARGET%"',
        "call :refresh_icons",
        'echo [ok] 已重启到新版本 >> "%LOG%"',
        "goto done",
        ":no_target",
        'start "" "%DIST%"',
        "call :refresh_icons",
        'echo [info] 开发态运行，不自动重启，已打开产物目录 >> "%LOG%"',
        "goto done",
        ":fail",
        'echo [failed] 更新未完成，详见日志 >> "%LOG%"',
        'start "" "%LOG%"',
        "echo 更新失败，日志已打开，可直接关闭本窗口。",
        ":done",
        "endlocal",
        'del "%~f0"',
        // 子过程放在末尾，exit /b 返回调用点
        // 更新是原地覆盖同一个 exe 路径，Explorer 不会重扫，iconcache 会停在旧图
        // 上，桌面快捷方式于是一直显示上一个版本的图标（ie4uinit -show 刷不动）
        ":refresh_icons",
        "taskkill /f /im explorer.exe >nul 2>&1",
        "timeout /t 2 /nobreak >nul",
        'del /f /q "%ICACHEDIR%\\iconcache_*.db" >nul 2>&1',
        'start "" "%SystemRoot%\\explorer.exe"',
        'tasklist /FI "IMAGENAME eq explorer.exe" /NH 2>nul | find /i "explorer.exe" >nul',
        'if errorlevel 1 start "" "%SystemRoot%\\explorer.exe"',
        "exit /b 0"
    ];
}

/** 写脚本并脱离本进程启动；cmd 窗口不隐藏，让用户看得到进度 */
function scheduleRebuildAndRestart(desktopDir) {
    const targetExe = resolveRestartTarget(desktopDir);
    const scriptPath = path.join(app.getPath("temp"), `gitstatus-rebuild-${Date.now()}.bat`);
    const lines = buildRebuildScript({
        desktopDir,
        distDir: path.join(desktopDir, "dist"),
        targetExe,
        reuseUnpacked: Boolean(targetExe) && !process.env.PORTABLE_EXECUTABLE_FILE,
        pid: process.pid,
        logPath: updateLogPath
    });
    try {
        fs.writeFileSync(scriptPath, lines.join("\r\n"), "utf8");
        const child = spawn(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", scriptPath], {
            detached: true,
            stdio: "inherit",
            cwd: desktopDir
        });
        child.unref();
        return true;
    } catch {
        return false;
    }
}

async function runDesktopUpdate() {
    if (updating) return;
    let repoRoot = resolveRepoRoot();
    if (!isValidRepoRoot(repoRoot)) {
        repoRoot = await pickRepoRoot();
        if (!repoRoot) return;
    }
    const confirm = await dialog.showMessageBox({
        type: "question",
        title: "检查并更新桌面端",
        message: "将拉取最新代码并重新打包桌面端",
        detail: `仓库：${repoRoot}\n更新需要先退出桌宠，随后在弹出的窗口里拉取代码并重新打包，完成后自动重启。首次构建可能需要几分钟。`,
        buttons: ["开始更新", "取消"],
        defaultId: 0,
        cancelId: 1,
        noLink: true
    });
    if (confirm.response !== 0) return;

    updating = true;
    updateTrayMenu();
    writeUpdateLog(`\n===== ${new Date().toISOString()} 开始更新 ${repoRoot} =====`);

    try {
        // 代理策略见 gitProxyArgs：勾选用仓库局部代理，不勾选强制直连
        const { args: gitArgs, env: gitEnv } = gitProxyArgs(repoRoot);
        gitArgs.push("pull", "--ff-only");
        try {
            await runStep("git", gitArgs, repoRoot, gitEnv);
        } catch (error) {
            throw withDirectConnectHint(repoRoot, error);
        }
        const desktopDir = path.join(repoRoot, "desktop");
        // 依赖安装与打包交给退出后的脚本，理由见 scheduleRebuildAndRestart 注释
        if (!scheduleRebuildAndRestart(desktopDir)) {
            throw new Error("无法启动构建脚本，请手动在 desktop 目录执行 npm run dist");
        }
        updating = false;
        updateBehind = 0;
        updateTrayMenu();
        allowQuit = true;
        // 先把通知发出去再退出，否则窗口和托盘一起消失，没人知道发生了什么
        showUpdateNotice("GitStatus 更新", "桌宠正在退出，进度看弹出的黑色窗口，完成后自动重启");
        setTimeout(() => app.exit(0), 500);
    } catch (error) {
        updating = false;
        updateTrayMenu();
        const message = error && error.message ? error.message : String(error);
        writeUpdateLog(`[failed] ${message}`);
        dialog.showErrorBox("更新失败", `${message}\n\n完整日志：${updateLogPath}`);
    }
}

// ---------- 托盘 ----------
/**
 * 刷新托盘提示与右键菜单。
 * 状态广播每 25 秒就会走到这里一次（refreshSummary 里还多调了一次），
 * 而菜单内容绝大多数时候毫无变化，所以先比签名再决定要不要重建，
 * 免得空闲挂机时反复创建 native Menu/MenuItem。
 */
function updateTrayMenu() {
    if (!tray) return;
    const visible = Boolean(petWin && !petWin.isDestroyed() && !petHidden);
    const displays = describeDisplays();
    const pending = Math.max(0, Number(summary && summary.stats && summary.stats.pending) || 0);
    const tooltip = updating
        ? "GitStatus 桌宠 · 正在更新…"
        : pending > 0
          ? `GitStatus 桌宠 · 还有 ${pending} 条待办喵`
          : "GitStatus 桌宠";
    if (tooltip !== trayTooltipText) {
        trayTooltipText = tooltip;
        tray.setToolTip(tooltip);
    }
    // 菜单项只由这几项决定，与待办条数无关
    const menuSignature = JSON.stringify([
        visible,
        displays.map((item) => [item.id, item.label, item.id === petDisplayId]),
        Boolean(token),
        offline,
        isLocalServer(),
        updating
    ]);
    if (menuSignature === trayMenuSignature) return;
    trayMenuSignature = menuSignature;
    const template = [
        {
            label: visible ? "隐藏桌宠" : "显示桌宠",
            click: () => {
                if (visible) hidePet();
                else showPet();
            }
        },
        ...(displays.length > 1
            ? [
                  {
                      label: "显示器",
                      submenu: displays.map((item) => ({
                          label: item.label,
                          type: "radio",
                          checked: item.id === petDisplayId,
                          click: () => movePetToDisplay(item.id)
                      }))
                  }
              ]
            : []),
        { label: "打开待办", click: () => openTodoWindow(false) },
        { label: "AI 助手", click: () => openChatWindow() },
        { label: "桌宠设置", click: () => openSettingsWindow() },
        ...(token ? [] : [{ label: "登录 GitStatus", click: () => openLoginWindow() }]),
        { label: offline ? "启动后台（未运行）" : "启动后台", click: () => void runBackendAction("start") },
        ...(isLocalServer()
            ? [
                  { label: "停止后台", click: () => void runBackendAction("stop") },
                  { label: "重启后台", click: () => void runBackendAction("restart") }
              ]
            : []),
        {
            label: updating ? "正在更新…" : "检查并更新",
            enabled: !updating,
            click: () => void runDesktopUpdate()
        },
        { label: "重启桌宠", click: restartDesktop },
        { type: "separator" },
        { label: "退出桌宠", click: () => app.quit() }
    ];
    tray.setContextMenu(Menu.buildFromTemplate(template));
    debugLog("tray", `rebuild menu visible=${visible} displays=${displays.length} loggedIn=${Boolean(token)} offline=${offline} local=${isLocalServer()}`);
}

function createTray() {
    if (tray) return;
    const icon = nativeImage.createFromPath(trayIconPath);
    tray = new Tray(icon);
    tray.setToolTip("GitStatus 桌宠");
    tray.on("click", () => {
        if (petWin && !petWin.isDestroyed() && !petHidden) hidePet();
        else showPet();
    });
    updateTrayMenu();
}

// ---------- 设置与数据 ----------
const CLIENT_DEFAULTS = {
    intervalEnabled: true,
    intervalMinutes: 60,
    intervalWithinWorkHours: false,
    workStart: "09:00",
    workEnd: "18:00",
    workStartEnabled: true,
    workEndEnabled: true,
    dueLeadMinutes: 15
};

function toBoundedInt(value, fallback, min, max) {
    if (value === null || value === undefined || value === "") return fallback;
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return fallback;
    return Math.min(max, Math.max(min, Math.round(parsed)));
}

function normalizeTimeText(value, fallback) {
    const text = String(value || "");
    return /^([01]\d|2[0-3]):[0-5]\d$/.test(text) ? text : fallback;
}

function normalizeSettings(raw) {
    const source = raw && typeof raw === "object" ? raw : {};
    return {
        intervalEnabled: source.intervalEnabled !== false,
        intervalMinutes: toBoundedInt(source.intervalMinutes, CLIENT_DEFAULTS.intervalMinutes, 5, 480),
        intervalWithinWorkHours: source.intervalWithinWorkHours === true,
        workStart: normalizeTimeText(source.workStart, CLIENT_DEFAULTS.workStart),
        workEnd: normalizeTimeText(source.workEnd, CLIENT_DEFAULTS.workEnd),
        workStartEnabled: source.workStartEnabled !== false,
        workEndEnabled: source.workEndEnabled !== false,
        dueLeadMinutes: toBoundedInt(source.dueLeadMinutes, CLIENT_DEFAULTS.dueLeadMinutes, 0, 1440),
        petImageUrl: typeof source.petImageUrl === "string" ? source.petImageUrl : "",
        updatedAt: source.updatedAt || null
    };
}

function clearSessionAndSummary() {
    token = "";
    saveSession();
    summary = null;
    settings = null;
    loggedIn = false;
    lastSync = "";
    currentPetImageUrl = "";
    petImageDataUrl = "";
    sendPetImage();
}

async function refreshSummary() {
    if (!token) {
        // 未登录时也探一次接口，用来判断后端是否在运行
        const probe = await api.summary("");
        offline = probe.networkError;
        loggedIn = false;
        summary = null;
        broadcastState();
        refreshOpenBubble();
        return;
    }

    const result = await api.summary(lastSync);
    if (result.networkError) {
        offline = true;
        broadcastState();
        refreshOpenBubble();
        return;
    }
    if (result.status === 401) {
        clearSessionAndSummary();
        offline = false;
        broadcastState();
        refreshOpenBubble();
        return;
    }
    if (!result.ok || !result.json || !result.json.res) {
        offline = result.status >= 500;
        broadcastState();
        refreshOpenBubble();
        return;
    }

    offline = false;
    loggedIn = true;
    summary = result.json;
    if (result.json.settings && typeof result.json.settings === "object") {
        settings = normalizeSettings(result.json.settings);
        void syncPetImage(settings.petImageUrl);
    }
    if (typeof result.json.now === "string" && result.json.now) lastSync = result.json.now;
    handleIncoming(result.json.events, result.json.dueSoon);
    broadcastState();
    refreshOpenBubble();
    runLocalReminderChecks();
}

function refreshOpenBubble() {
    if (!bubbleVisible || !bubbleType) return;
    if (bubbleType === "reminder" || bubbleType === "notice") return;
    if (bubbleHover) {
        bubbleDirty = true;
        return;
    }
    renderBubble();
}

function handleIncoming(events, dueSoon) {
    const fresh = [];
    const accept = (key, notice) => {
        if (!notice || typeof key !== "string" || !key) return;
        if (seen.has(key)) return;
        seen.add(key);
        fresh.push(notice);
    };
    if (Array.isArray(events)) {
        for (const event of events) {
            if (event) accept(event.key, copy.makeServerNotice(event, summary?.today));
        }
    }
    if (Array.isArray(dueSoon)) {
        for (const item of dueSoon) {
            if (item) accept(item.key, copy.makeDueNotice(item));
        }
    }
    if (fresh.length === 0) return;
    seen = new Set(Array.from(seen).slice(-200));
    saveReminderState();
    for (const notice of fresh) noticeQueue.push(notice);
    maybeShowNextReminder();
}

function currentStats() {
    return copy.currentStats(summary);
}

const pad2 = (value) => String(value).padStart(2, "0");

function localDayKey(date) {
    return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function minutesOfDay(date) {
    return date.getHours() * 60 + date.getMinutes();
}

function timeToMinutes(text) {
    const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(text || ""));
    return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

function withinWorkHours(current, date) {
    const start = timeToMinutes(current.workStart);
    const end = timeToMinutes(current.workEnd);
    if (start === null || end === null || end <= start) return true;
    const nowMinutes = minutesOfDay(date);
    return nowMinutes >= start && nowMinutes < end;
}

function runLocalReminderChecks() {
    if (!token || !settings) return;
    const now = new Date();
    maybeIntervalReminder(now);
    maybeWorkMomentReminder(now);
}

function maybeIntervalReminder(now) {
    if (!settings || !settings.intervalEnabled) return;
    const { pending, overdue } = currentStats();
    if (pending <= 0) return;
    if (settings.intervalWithinWorkHours && !withinWorkHours(settings, now)) return;

    const intervalMs = Math.max(1, Number(settings.intervalMinutes) || 60) * 60000;
    const nowMs = now.getTime();
    if (!intervalLastAt) {
        intervalLastAt = nowMs;
        saveReminderState();
        return;
    }
    const elapsed = nowMs - intervalLastAt;
    if (elapsed < intervalMs) return;
    // 桌面版长时间未运行时不补发，重新开始计时
    if (elapsed > intervalMs * 2) {
        intervalLastAt = nowMs;
        saveReminderState();
        return;
    }
    intervalLastAt = nowMs;
    saveReminderState();
    enqueueNotice(copy.makeIntervalNotice(pending, overdue));
}

function maybeWorkMomentReminder(now) {
    if (!settings) return;
    const { pending, overdue } = currentStats();
    if (pending <= 0) return;

    const dayKey = localDayKey(now);
    let changed = false;
    if (workState.date !== dayKey) {
        workState = { date: dayKey, start: false, end: false };
        changed = true;
    }
    const current = minutesOfDay(now);
    const grace = Math.max(1, WORK_GRACE_MINUTES);

    if (settings.workStartEnabled && !workState.start) {
        const start = timeToMinutes(settings.workStart);
        if (start !== null) {
            if (current >= start && current < start + grace) {
                workState.start = true;
                saveReminderState();
                enqueueNotice(copy.makeWorkStartNotice(pending));
                return;
            }
            if (current >= start + grace) {
                workState.start = true;
                changed = true;
            }
        }
    }

    if (settings.workEndEnabled && !workState.end) {
        const end = timeToMinutes(settings.workEnd);
        if (end !== null) {
            if (current >= end && current < end + grace) {
                workState.end = true;
                saveReminderState();
                enqueueNotice(copy.makeWorkEndNotice(pending, overdue));
                return;
            }
            if (current >= end + grace) {
                workState.end = true;
                changed = true;
            }
        }
    }

    if (changed) saveReminderState();
}

function startPolling() {
    if (pollTimer) clearInterval(pollTimer);
    if (tickTimer) clearInterval(tickTimer);
    pollTimer = setInterval(() => void refreshSummary(), POLL_MS);
    tickTimer = setInterval(runLocalReminderChecks, TICK_MS);
    void refreshSummary();
}

async function saveSettingsFromRenderer(payload) {
    const result = await api.saveSettings(payload);
    if (result.networkError) return { ok: false, message: "后台还没有启动喵" };
    const json = result.json || {};
    if (!result.ok || !json.res) {
        return { ok: false, message: json.message || `保存失败（${result.status}）` };
    }
    settings = normalizeSettings(json.settings);
    // 重新开始间隔计时，且清空当天已提醒标记，避免刚改完设置就立刻弹一次
    intervalLastAt = Date.now();
    workState = { date: "", start: false, end: false };
    saveReminderState();
    void syncPetImage(settings.petImageUrl);
    broadcastState();
    void refreshSummary();
    return { ok: true, settings };
}

async function uploadPetFromRenderer(payload) {
    const bytes = payload && payload.bytes;
    const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes || []);
    const result = await api.uploadPetImage(buffer, payload && payload.mime, payload && payload.name);
    if (result.networkError) return { ok: false, message: "后台还没有启动喵" };
    const json = result.json || {};
    if (!result.ok || !json.res) {
        return { ok: false, message: json.message || `上传失败（${result.status}）` };
    }
    settings = normalizeSettings(json.settings);
    currentPetImageUrl = "";
    petImageDataUrl = "";
    await syncPetImage(settings.petImageUrl);
    broadcastState();
    return { ok: true, settings };
}

async function deletePetFromRenderer() {
    const result = await api.deletePetImage();
    if (result.networkError) return { ok: false, message: "后台还没有启动喵" };
    const json = result.json || {};
    if (!result.ok || !json.res) {
        return { ok: false, message: json.message || `恢复默认失败（${result.status}）` };
    }
    settings = normalizeSettings(json.settings);
    currentPetImageUrl = "";
    petImageDataUrl = "";
    sendPetImage();
    broadcastState();
    return { ok: true, settings };
}

// ---------- 右键菜单 ----------
function showPetContextMenu() {
    if (!petWin || petWin.isDestroyed()) return;
    Menu.buildFromTemplate([
        { label: "查看今日待办", click: () => showPanel() },
        { label: "打开待办", click: () => openTodoWindow(false) },
        { label: "新建待办", click: () => openTodoWindow(true) },
        { label: "AI 助手", click: () => openChatWindow() },
        { label: "桌宠设置", click: () => openSettingsWindow() },
        { type: "separator" },
        { label: "隐藏桌宠", click: () => hidePet() },
        { label: "退出桌宠", click: () => app.quit() }
    ]).popup({ window: petWin });
}

// ---------- IPC ----------
function senderIs(event, win) {
    return Boolean(win && !win.isDestroyed() && event.sender === win.webContents);
}

function senderIsApp(event) {
    return [petWin, bubbleWin, settingsWin, loginWin, todoWin, chatWin].some((win) =>
        senderIs(event, win)
    );
}

/** 加载 serverUrl 网页的窗口（待办 / 变形后的助手完整页） */
function senderIsPages(event) {
    const pageChat = chatMode === "page" ? chatWin : null;
    return [todoWin, pageChat].some((win) => senderIs(event, win));
}

function bubbleAutoHideMs(type) {
    if (type === "reminder") return 30000;
    if (type === "panel") return 10000;
    return 7000;
}

function handleBubbleAction(action, payload) {
    switch (action) {
        case "open-todo":
            openTodoWindow(false);
            hideBubble({ silent: true });
            break;
        case "open-todo-add":
            openTodoWindow(true);
            hideBubble({ silent: true });
            break;
        case "open-settings":
            openSettingsWindow();
            break;
        case "open-login":
            openLoginWindow();
            hideBubble({ silent: true });
            break;
        case "hide-pet":
            hideBubble({ silent: true });
            hidePet();
            break;
        case "close":
            hideBubble();
            break;
        case "quit":
            app.quit();
            break;
        case "toggle-mute":
            prefs.muted = !prefs.muted;
            savePrefs();
            broadcastState();
            if (bubbleVisible && bubbleType === "panel") renderBubble(true);
            break;
        case "snooze": {
            const notice = bubbleData;
            const minutes = clamp(Number(payload && payload.minutes) || 0, 1, 120);
            if (notice && minutes > 0) {
                const timer = setTimeout(() => {
                    snoozeTimers.delete(timer);
                    noticeQueue.unshift({ ...notice, snoozeMinutes: 0 });
                    maybeShowNextReminder();
                }, minutes * 60000);
                snoozeTimers.add(timer);
            }
            hideBubble();
            break;
        }
        case "retry":
            // 保留气泡，等待 refreshSummary 把离线状态刷新掉后自动重渲染
            void refreshSummary();
            break;
        case "open-external":
            openExternal(payload && payload.url);
            break;
        default:
            break;
    }
}

function registerIpc() {
    // 用户没手动切过配色时以系统深浅为准，系统改了要同步给小窗
    nativeTheme.on("update", () => {
        if (pageTheme) return;
        syncThemeToWindows();
    });

    ipcMain.handle("app:get-state", (event) => (senderIsApp(event) ? settingsStatePayload() : null));
    ipcMain.handle("app:get-pet-image", (event) => (senderIsApp(event) ? petImageDataUrl : ""));

    // 页面窗口的登录态桥：主进程 token 是唯一真源
    ipcMain.on("pages:desktop-token", (event) => {
        event.returnValue = senderIsPages(event) ? token : "";
    });
    ipcMain.on("pages:token-changed", (event, value) => {
        if (!senderIsPages(event)) return;
        const next = String(value || "").trim();
        if (next === token) return;
        if (!next) {
            // 页面里退出了登录，桌宠跟着退出，避免两边各说各话
            clearSessionAndSummary();
            broadcastState();
            updateTrayMenu();
            return;
        }
        token = next;
        saveSession();
        void refreshSummary();
        updateTrayMenu();
    });

    // 页面主题上报：只有用户手动切过配色时 preload 才会发这里
    ipcMain.on("pages:theme", (event, value) => {
        if (!senderIsPages(event)) return;
        applyPageTheme(String(value || ""));
    });
    // 内部小窗启动时取当前配色（file:// 页面读不到站点 localStorage）
    ipcMain.handle("theme:get", (event) =>
        senderIsApp(event) || senderIsPages(event) ? currentTheme() : "light");

    ipcMain.on("app:open-todo", (event, add) => {
        if (!senderIsApp(event)) return;
        openTodoWindow(Boolean(add));
    });
    ipcMain.on("app:open-todo-add", (event) => {
        if (!senderIsApp(event)) return;
        openTodoWindow(true);
    });
    ipcMain.on("app:open-chat", (event) => {
        if (!senderIsApp(event)) return;
        openChatWindow();
    });
    ipcMain.on("app:toggle-chat", (event) => {
        if (!senderIsApp(event)) return;
        toggleChatWindow();
    });

    // AI 助手浮窗：数据代理与流式转发
    ipcMain.handle("chat:get-state", (event) => (senderIs(event, chatWin) ? chatStatePayload() : null));
    ipcMain.handle("chat:create", async (event) => {
        if (!senderIs(event, chatWin)) return { ok: false };
        return chatRequest("POST", "/sessions");
    });
    ipcMain.handle("chat:messages", async (event, id) => {
        if (!senderIs(event, chatWin)) return { ok: false };
        return chatRequest("GET", `/sessions/${encodeURIComponent(String(id))}/messages`);
    });
    ipcMain.handle("chat:stats", async (event, id) => {
        if (!senderIs(event, chatWin)) return { ok: false };
        return chatRequest("GET", `/sessions/${encodeURIComponent(String(id))}/stats`);
    });
    // 助手工具选择：和网页版走同一个接口，浮窗里也能按分类开关
    ipcMain.handle("chat:get-tools", async (event) => {
        if (!senderIs(event, chatWin)) return { ok: false };
        return chatRequest("GET", "/tools");
    });
    ipcMain.handle("chat:save-tools", async (event, disabled) => {
        if (!senderIs(event, chatWin)) return { ok: false };
        return chatRequest("PUT", "/tools", { disabled: Array.isArray(disabled) ? disabled : [] });
    });
    // 项目启停的人工确认：工具在 SSE 请求里挂起，这里把「允许/拒绝」送回去
    ipcMain.handle("chat:confirm", async (event, payload) => {
        if (!senderIs(event, chatWin)) return { ok: false };
        const sessionId = encodeURIComponent(String(payload?.sessionId ?? ""));
        return chatRequest("POST", `/sessions/${sessionId}/confirm`, {
            confirmId: String(payload?.confirmId ?? ""),
            approved: payload?.approved === true
        });
    });
    ipcMain.handle("chat:delete", async (event, id) => {
        if (!senderIs(event, chatWin)) return { ok: false };
        return chatRequest("DELETE", `/sessions/${encodeURIComponent(String(id))}`);
    });
    ipcMain.handle("chat:send", async (event, payload) => {
        if (!senderIs(event, chatWin)) return { ok: false };
        const sessionId = String((payload && payload.sessionId) || "");
        const content = String((payload && payload.content) || "");
        const raw = payload && Array.isArray(payload.attachmentIds) ? payload.attachmentIds : [];
        const attachmentIds = raw
            .map((id) => Number(id))
            .filter((id) => Number.isInteger(id) && id > 0);
        if (!sessionId) return { ok: false, message: "会话不存在" };
        return chatSendStream(sessionId, content, attachmentIds);
    });
    ipcMain.on("chat:stop", (event) => {
        if (!senderIs(event, chatWin)) return;
        if (chatAbort) chatAbort.abort();
    });
    ipcMain.handle("chat:pick-attachment", async (event) => {
        if (!senderIs(event, chatWin)) return { ok: false };
        return chatPickAttachments();
    });
    ipcMain.handle("chat:remove-attachment", async (event, id) => {
        if (!senderIs(event, chatWin)) return { ok: false };
        return chatRemoveAttachment(id);
    });
    ipcMain.on("chat:close", (event) => {
        if (!senderIs(event, chatWin)) return;
        closeChatWindow();
    });
    ipcMain.on("chat:open-page", (event) => {
        if (!senderIs(event, chatWin)) return;
        presentChatPage();
    });
    ipcMain.on("app:open-settings", (event) => {
        if (!senderIsApp(event)) return;
        openSettingsWindow();
    });
    ipcMain.on("app:open-login", (event) => {
        if (!senderIsApp(event)) return;
        openLoginWindow();
    });
    ipcMain.on("app:hide-pet", (event) => {
        if (!senderIsApp(event)) return;
        hidePet();
    });
    ipcMain.on("app:quit", (event) => {
        if (!senderIsApp(event)) return;
        app.quit();
    });
    ipcMain.on("app:open-external", (event, url) => {
        if (!senderIsApp(event)) return;
        openExternal(url);
    });
    ipcMain.handle("app:start-backend", async (event) => {
        if (!senderIsApp(event)) return { ok: false, message: "窗口已失效" };
        return startBackendFromDesktop();
    });
    ipcMain.on("app:retry", (event) => {
        if (senderIs(event, loginWin)) {
            loginWin.loadURL(loginUrl).catch(() => {
                if (loginWin && !loginWin.isDestroyed()) {
                    void loginWin.loadFile(offlinePage, { query: { server: serverUrl, target: "login" } });
                }
            });
            return;
        }
        if (senderIs(event, todoWin)) {
            openTodoWindow(false, true);
            return;
        }
        if (senderIsApp(event)) void refreshSummary();
    });

    ipcMain.on("app:login-done", (event, nextToken) => {
        if (!senderIs(event, loginWin)) return;
        const value = String(nextToken || "").trim();
        if (value) {
            token = value;
            saveSession();
        }
        if (loginWin && !loginWin.isDestroyed()) loginWin.close();
        loginWin = null;
        summary = null;
        loggedIn = Boolean(token);
        offline = false;
        lastSync = "";
        currentPetImageUrl = "";
        petImageDataUrl = "";
        sendPetImage();
        void refreshSummary();
        broadcastState();
        if (petWin && !petHidden) showMiniNotice("welcome");
    });

    // 桌宠窗口
    ipcMain.on("pet:toggle-mini", (event) => {
        if (!senderIs(event, petWin)) return;
        toggleMini();
    });
    ipcMain.on("pet:toggle-panel", (event) => {
        if (!senderIs(event, petWin)) return;
        debugLog("pet", `toggle-panel visible=${bubbleVisible} type=${bubbleType || "-"}`);
        togglePanel();
    });
    ipcMain.on("pet:context-menu", (event) => {
        if (!senderIs(event, petWin)) return;
        showPetContextMenu();
    });
    ipcMain.on("pet:drag-start", (event, offset) => {
        if (!senderIs(event, petWin)) return;
        startPetDrag(offset && offset.x, offset && offset.y);
    });
    ipcMain.on("pet:drag-tick", (event) => {
        if (!senderIs(event, petWin)) return;
        movePetDragFrame();
    });
    ipcMain.on("pet:drag-end", (event) => {
        if (!senderIs(event, petWin)) return;
        endPetDrag();
    });

    // 气泡窗口
    ipcMain.on("bubble:resize", (event, size) => {
        if (!senderIs(event, bubbleWin)) return;
        // 页面刚加载完、还没有渲染内容时不要显示空窗
        if (!bubbleType) return;
        const width = clamp(Math.ceil(Number(size && size.width) || 0), 120, 560);
        const height = clamp(
            Math.ceil(Number(size && size.height) || 0),
            60,
            maxBubbleHeight() + BUBBLE_PADDING * 2
        );
        if (!width || !height) return;
        bubbleSize = { width, height };
        if (!bubbleWin || bubbleWin.isDestroyed()) return;
        const placement = positionBubbleWindow(width, height);
        sendTo(bubbleWin, "bubble:placement", placement);
        if (!bubbleVisible && !bubbleShowTimer) {
            // 给渲染进程一帧时间，把卡片先画成透明再显示窗口
            bubbleShowTimer = setTimeout(() => {
                bubbleShowTimer = null;
                if (!bubbleWin || bubbleWin.isDestroyed() || bubbleVisible || !bubbleType) return;
                bubbleVisible = true;
                showFloatingWindow(bubbleWin, {});
                sendTo(bubbleWin, "bubble:shown", true);
            }, 24);
        }
    });
    ipcMain.on("bubble:hover", (event, value) => {
        if (!senderIs(event, bubbleWin)) return;
        bubbleHover = Boolean(value);
        if (bubbleHover) {
            clearBubbleHide();
            return;
        }
        if (bubbleDirty) {
            bubbleDirty = false;
            renderBubble(true);
        }
        scheduleBubbleHide(bubbleAutoHideMs(bubbleType));
    });
    ipcMain.on("bubble:close", (event) => {
        if (!senderIs(event, bubbleWin)) return;
        hideBubble();
    });
    ipcMain.on("bubble:action", (event, action, payload) => {
        if (!senderIs(event, bubbleWin)) return;
        handleBubbleAction(String(action || ""), payload || {});
    });

    // 设置窗口
    ipcMain.handle("settings:get-state", (event) => (senderIs(event, settingsWin) ? settingsStatePayload() : null));
    ipcMain.handle("settings:save", async (event, payload) => {
        if (!senderIs(event, settingsWin)) return { ok: false, message: "窗口已失效" };
        return saveSettingsFromRenderer(payload);
    });
    ipcMain.handle("settings:upload-pet", async (event, payload) => {
        if (!senderIs(event, settingsWin)) return { ok: false, message: "窗口已失效" };
        return uploadPetFromRenderer(payload);
    });
    ipcMain.handle("settings:delete-pet", async (event) => {
        if (!senderIs(event, settingsWin)) return { ok: false, message: "窗口已失效" };
        return deletePetFromRenderer();
    });
    ipcMain.handle("settings:set-pref", (event, key, value) => {
        if (!senderIs(event, settingsWin)) return { ok: false };
        let notice = "";
        if (key === "size") {
            prefs.size = clampInt(value, prefs.size, PET_SIZE_MIN, PET_SIZE_MAX);
            resizePetForSize();
        } else if (key === "backendCwd") {
            prefs.backendCwd = String(value || "").trim();
            // 路径变了，托盘“启动后台”的启动参数要重算
            backendLaunchCache = null;
        } else if (key === "updateProxy") {
            prefs.updateProxy = Boolean(value);
            // 勾选时把当前生效的代理写入项目局部配置；取消时移除
            const repoRoot = resolveRepoRoot();
            if (repoRoot) {
                const result = syncRepoGitProxy(repoRoot, prefs.updateProxy);
                notice = result.message || "";
                debugLog("update", `proxy sync ok=${result.ok} ${notice}`);
            } else if (prefs.updateProxy) {
                notice = "还没设置后台项目目录，无法写入项目局部代理";
            }
        } else if (
            key === "mirrored" ||
            key === "mirror" ||
            key === "muted" ||
            key === "debug"
        ) {
            prefs[key] = Boolean(value);
        } else {
            return { ok: false };
        }
        savePrefs();
        broadcastState();
        updateFlip(true);
        // 镜像决定气泡的展开方向和侧边按钮位置，切换后立即重新摆位
        if (key === "mirrored" || key === "mirror") {
            repositionBubbleIfVisible();
            repositionSettingsIfVisible();
            repositionChatIfVisible();
        }
        if (bubbleVisible && bubbleType === "panel") renderBubble(true);
        return { ok: true, prefs: { ...prefs }, message: notice };
    });
    // 设置面板：检查更新 / 立即更新
    ipcMain.handle("update:check", async (event) => {
        if (!senderIs(event, settingsWin)) return { ok: false, message: "窗口已失效" };
        const repoRoot = resolveRepoRoot();
        if (!isValidRepoRoot(repoRoot)) return { ok: false, message: "先在设置里填写「后台项目目录」" };
        if (updateChecking) return { ok: true, behind: updateBehind, checking: true };
        updateChecking = true;
        try {
            const behind = await checkForUpdates(repoRoot);
            updateBehind = behind;
            broadcastState();
            return { ok: true, behind };
        } catch (error) {
            return { ok: false, message: error && error.message ? error.message : String(error) };
        } finally {
            updateChecking = false;
        }
    });
    ipcMain.handle("update:run", (event) => {
        if (!senderIs(event, settingsWin)) return { ok: false };
        void runDesktopUpdate();
        return { ok: true };
    });

    ipcMain.on("settings:move-display", (event, displayId) => {
        if (!senderIs(event, settingsWin)) return;
        movePetToDisplay(displayId);
    });
    ipcMain.on("settings:close", (event) => {
        if (!senderIs(event, settingsWin)) return;
        settingsWin.close();
    });
    ipcMain.on("settings:resize", (event, size) => {
        if (!senderIs(event, settingsWin)) return;
        const width = clamp(Math.ceil(Number(size && size.width) || 0), 260, 600);
        const height = clamp(Math.ceil(Number(size && size.height) || 0), 120, 720);
        if (!width || !height) return;
        settingsSize = { width, height };
        applySettingsBounds();
        if (!settingsWin.isVisible()) {
            showFloatingWindow(settingsWin, { focus: true });
            sendTo(settingsWin, "settings:shown", true);
        }
        settingsWin.setAlwaysOnTop(true, "screen-saver");
    });
}

// ---------- 全局网络策略 ----------
app.on("web-contents-created", (_event, contents) => {
    contents.setWindowOpenHandler(({ url }) => {
        openExternal(url);
        return { action: "deny" };
    });
    contents.on("will-navigate", (event, url) => {
        if (url.startsWith("file:") || url.startsWith("devtools:")) return;
        try {
            if (new URL(url).origin === new URL(serverUrl).origin) return;
        } catch {
            /* 非法地址按外部处理 */
        }
        event.preventDefault();
        openExternal(url);
    });
});

// ---------- 生命周期 ----------
const hasLock = app.requestSingleInstanceLock();
debugLog("app", `singleInstanceLock=${hasLock}`);
if (!hasLock) {
    app.quit();
} else {
    app.setAppUserModelId("com.gitstatus.pet");

    app.on("before-quit", () => {
        allowQuit = true;
        if (hideTimer) {
            clearTimeout(hideTimer);
            hideTimer = null;
        }
        if (pollTimer) clearInterval(pollTimer);
        if (tickTimer) clearInterval(tickTimer);
        for (const timer of snoozeTimers) clearTimeout(timer);
        snoozeTimers.clear();
        saveDisplayState();
    });

    app.on("second-instance", () => {
        showPet();
    });

    app.on("browser-window-focus", () => {
        // 桌宠与其他窗口完全独立：不因待办/登录/设置获得焦点而降层或强制穿透
        if (petWin && !petWin.isDestroyed() && !petHidden) {
            setTimeout(keepPetOnTop, 50);
        }
    });

    app.whenReady().then(() => {
        debugLog(
            "app",
            `ready displays=${screen.getAllDisplays().length} primary=${screen.getPrimaryDisplay().workArea.width}x${screen.getPrimaryDisplay().workArea.height}`
        );
        registerIpc();
        createPetWindow();
        // 预热气泡窗口：第一次点击时不用等页面加载，直接量高、淡入
        createBubbleWindow();
        createTray();
        screen.on("display-metrics-changed", handleDisplaysChanged);
        screen.on("display-added", handleDisplaysChanged);
        screen.on("display-removed", handleDisplaysChanged);
        startPolling();
        // 启动时自动检测：本机后端没跑就静默拉起
        void autoStartBackend();
    });

    app.on("will-quit", () => {
        if (tray) {
            tray.destroy();
            tray = null;
        }
    });

    app.on("window-all-closed", () => {
        // 托盘常驻应用：桌宠隐藏时不能退出进程
    });

    app.on("activate", () => {
        showPet();
    });
}
