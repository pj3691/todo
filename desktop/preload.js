/* ============================================================
   GitStatus 桌宠桌面版 preload
   同一份 preload 供桌宠窗 / 气泡窗 / 设置窗 / 登录窗 / 离线页使用，
   渲染进程只拿到白名单方法，不接触 Node。
   ============================================================ */
const { contextBridge, ipcRenderer } = require("electron");

function subscribe(channel, callback) {
    if (typeof callback !== "function") return () => {};
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on(channel, listener);
    return () => {
        try {
            ipcRenderer.removeListener(channel, listener);
        } catch {
            /* 窗口销毁时忽略 */
        }
    };
}

contextBridge.exposeInMainWorld("desktopApi", {
    // 状态
    getState: () => ipcRenderer.invoke("app:get-state"),
    getPetImage: () => ipcRenderer.invoke("app:get-pet-image"),
    onState: (callback) => subscribe("app:state", callback),
    onPetImage: (callback) => subscribe("app:pet-image", callback),
    onFlip: (callback) => subscribe("pet:flip", callback),
    onAlert: (callback) => subscribe("pet:alert", callback),
    onBubbleRender: (callback) => subscribe("bubble:render", callback),
    onBubblePlacement: (callback) => subscribe("bubble:placement", callback),
    onBubbleShown: (callback) => subscribe("bubble:shown", callback),
    onBubbleHidden: (callback) => subscribe("bubble:hidden", callback),
    onSettingsShown: (callback) => subscribe("settings:shown", callback),

    // 桌宠窗口
    startDrag: (x, y) => ipcRenderer.send("pet:drag-start", { x: Number(x), y: Number(y) }),
    dragTick: () => ipcRenderer.send("pet:drag-tick"),
    endDrag: () => ipcRenderer.send("pet:drag-end"),
    toggleMini: () => ipcRenderer.send("pet:toggle-mini"),
    togglePanel: () => ipcRenderer.send("pet:toggle-panel"),
    showContextMenu: () => ipcRenderer.send("pet:context-menu"),

    // 气泡窗口
    resizeBubble: (width, height) =>
        ipcRenderer.send("bubble:resize", { width: Number(width), height: Number(height) }),
    setBubbleHover: (value) => ipcRenderer.send("bubble:hover", Boolean(value)),
    closeBubble: () => ipcRenderer.send("bubble:close"),
    bubbleAction: (action, payload) => ipcRenderer.send("bubble:action", String(action || ""), payload || {}),

    // 通用动作
    openTodo: (add) => ipcRenderer.send("app:open-todo", Boolean(add)),
    openTodoAdd: () => ipcRenderer.send("app:open-todo-add"),
    // 独立对话窗口：双击桌宠或菜单里打开
    openChat: () => ipcRenderer.send("app:open-chat"),
    // 双击场景：已打开则关闭
    toggleChat: () => ipcRenderer.send("app:toggle-chat"),
    openSettings: () => ipcRenderer.send("app:open-settings"),
    openLogin: () => ipcRenderer.send("app:open-login"),
    hidePet: () => ipcRenderer.send("app:hide-pet"),
    quitApp: () => ipcRenderer.send("app:quit"),
    openExternal: (url) => ipcRenderer.send("app:open-external", String(url || "")),
    retry: () => ipcRenderer.send("app:retry"),
    // 后台未运行时一键拉起本地后端
    startBackend: () => ipcRenderer.invoke("app:start-backend"),
    loginDone: (token) => ipcRenderer.send("app:login-done", token === undefined ? "" : String(token || "")),

    // 设置窗口
    getSettingsState: () => ipcRenderer.invoke("settings:get-state"),
    saveSettings: (payload) => ipcRenderer.invoke("settings:save", payload),
    uploadPet: (bytes, mime, name) => ipcRenderer.invoke("settings:upload-pet", { bytes, mime, name }),
    deletePet: () => ipcRenderer.invoke("settings:delete-pet"),
    setPreference: (key, value) => ipcRenderer.invoke("settings:set-pref", String(key), value),
    checkUpdate: () => ipcRenderer.invoke("update:check"),
    runUpdate: () => ipcRenderer.invoke("update:run"),
    moveToDisplay: (displayId) => ipcRenderer.send("settings:move-display", Number(displayId)),
    closeSettings: () => ipcRenderer.send("settings:close"),
    resizeSettings: (width, height) =>
        ipcRenderer.send("settings:resize", { width: Number(width), height: Number(height) }),

    // AI 助手浮窗：数据都经主进程代理，页面不直接访问后端
    chatGetState: () => ipcRenderer.invoke("chat:get-state"),
    chatCreateSession: () => ipcRenderer.invoke("chat:create"),
    chatMessages: (id) => ipcRenderer.invoke("chat:messages", String(id || "")),
    chatStats: (id) => ipcRenderer.invoke("chat:stats", String(id || "")),
    // 助手工具选择：读取当前角色可用的工具清单，保存时只提交被关掉的
    chatGetTools: () => ipcRenderer.invoke("chat:get-tools"),
    chatSaveTools: (disabled) => ipcRenderer.invoke("chat:save-tools", Array.isArray(disabled) ? disabled : []),
    chatConfirm: (payload) => ipcRenderer.invoke("chat:confirm", payload || {}),
    chatDeleteSession: (id) => ipcRenderer.invoke("chat:delete", String(id || "")),
    chatSend: (payload) => ipcRenderer.invoke("chat:send", payload || {}),
    chatStop: () => ipcRenderer.send("chat:stop"),
    chatPickAttachment: () => ipcRenderer.invoke("chat:pick-attachment"),
    chatRemoveAttachment: (id) => ipcRenderer.invoke("chat:remove-attachment", Number(id)),
    chatClose: () => ipcRenderer.send("chat:close"),
    // 在 Electron 窗口里打开完整对话页
    chatOpenPage: () => ipcRenderer.send("chat:open-page"),
    onChatStream: (callback) => subscribe("chat:stream", callback),
    onChatShown: (callback) => subscribe("chat:shown", callback)
});
