/* ============================================================
   全局配色主题（浅色 / 深色）
   - 偏好键 gitstatus_theme_v1，值为 "light" 或 "dark"；没存过就跟随系统深浅
   - 各页 <head> 内联脚本负责首帧定型（防闪白），本文件负责切换、开关绑定与跨窗口同步
   - 账号信息卡片里的 [data-theme-toggle] 开关控制，所有页面与桌面端窗口同步生效
   - 没有账号卡片的页面（AI 助手）用顶栏 [data-theme-toggle-btn] 图标按钮切换
   - 切换后派发 gitstatus:themechange 事件，供编辑器、图表等运行时配色使用
   ============================================================ */
(function (global) {
    "use strict";

    const KEY = "gitstatus_theme_v1";
    const TOGGLE_SELECTOR = "[data-theme-toggle]";
    const BUTTON_SELECTOR = "[data-theme-toggle-btn]";
    const META_SELECTOR = 'meta[name="color-scheme"]';
    const DARK_QUERY = "(prefers-color-scheme: dark)";
    let media = null;

    function readStored() {
        try {
            const value = global.localStorage.getItem(KEY);
            return value === "light" || value === "dark" ? value : null;
        } catch {
            return null;
        }
    }

    function systemTheme() {
        if (!global.matchMedia) return "light";
        try {
            if (!media) media = global.matchMedia(DARK_QUERY);
            return media.matches ? "dark" : "light";
        } catch {
            return "light";
        }
    }

    function currentTheme() {
        return readStored() || systemTheme();
    }

    function syncToggles(theme) {
        const dark = theme === "dark";
        for (const toggle of document.querySelectorAll(TOGGLE_SELECTOR)) {
            toggle.checked = dark;
        }
        // 图标按钮入口（AI 助手页顶栏）只汇报状态，图标本身由 CSS 按 data-theme 切换
        for (const button of document.querySelectorAll(BUTTON_SELECTOR)) {
            button.setAttribute("aria-pressed", dark ? "true" : "false");
        }
    }

    function applyTheme(theme, animate) {
        const root = document.documentElement;
        const next = theme === "dark" ? "dark" : "light";
        const changed = root.dataset.theme !== next;
        root.dataset.theme = next;
        // 原生控件（下拉列表、复选框、滚动条）与浏览器界面跟着配色走
        const meta = document.querySelector(META_SELECTOR);
        if (meta) meta.setAttribute("content", next);
        if (changed) global.dispatchEvent(new CustomEvent("gitstatus:themechange", { detail: { theme: next } }));
        return changed;
    }

    // 主题切换整页换色，瞬时跳变比较生硬；加一个短过渡类，由 theme.css 控制时长
    function withTransition(fn) {
        const root = document.documentElement;
        root.classList.add("theme-switching");
        fn();
        global.setTimeout(() => root.classList.remove("theme-switching"), 220);
    }

    function setTheme(theme, { animate = true } = {}) {
        try {
            global.localStorage.setItem(KEY, theme === "dark" ? "dark" : "light");
        } catch {
            /* 隐私模式下 localStorage 可能不可用，本次会话内仍然生效 */
        }
        if (animate) withTransition(() => applyTheme(theme, true));
        else applyTheme(theme, false);
        syncToggles(theme === "dark" ? "dark" : "light");
    }

    function toggleTheme() {
        setTheme(currentTheme() === "dark" ? "light" : "dark");
    }

    function bindToggles() {
        for (const toggle of document.querySelectorAll(TOGGLE_SELECTOR)) {
            if (toggle.dataset.themeBound === "1") continue;
            toggle.dataset.themeBound = "1";
            toggle.addEventListener("change", () => setTheme(toggle.checked ? "dark" : "light"));
        }
        for (const button of document.querySelectorAll(BUTTON_SELECTOR)) {
            if (button.dataset.themeBound === "1") continue;
            button.dataset.themeBound = "1";
            button.addEventListener("click", toggleTheme);
        }
    }

    // 其他标签页 / 桌面端窗口改了配色，本页同步跟上
    function bindSync() {
        global.addEventListener("storage", (event) => {
            if (event.key !== KEY && event.key !== null) return;
            const theme = currentTheme();
            applyTheme(theme, true);
            syncToggles(theme);
        });
        if (!global.matchMedia) return;
        try {
            if (!media) media = global.matchMedia(DARK_QUERY);
            const onChange = () => {
                if (readStored()) return;
                const theme = systemTheme();
                applyTheme(theme, true);
                syncToggles(theme);
            };
            if (typeof media.addEventListener === "function") media.addEventListener("change", onChange);
            else if (typeof media.addListener === "function") media.addListener(onChange);
        } catch {
            /* 老内核不支持媒体查询监听，忽略 */
        }
    }

    function boot() {
        bindToggles();
        bindSync();
        const theme = currentTheme();
        applyTheme(theme, false);
        syncToggles(theme);
    }

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", boot, { once: true });
    } else {
        boot();
    }

    global.GitStatusTheme = {
        KEY,
        get: currentTheme,
        set: setTheme,
        toggle: toggleTheme,
        isDark: () => currentTheme() === "dark",
    };
})(window);
