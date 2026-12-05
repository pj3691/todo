/* ============================================================
   GitStatus 备忘录页（todo 式工作台）
   依赖 auth-client.js；Markdown 编辑/预览直接使用 md-editor-v3（vendor 打包）
   ============================================================ */
(function () {
    "use strict";

    const Auth = window.GitStatusAuth;
    const SAVE_DELAY = 800;
    // 正文超过这个量就分帧打开：预览渲染出的节点数远多于源码字符数，
    // 几百 KB 的文档排版要几百毫秒，和弹窗外壳挤在同一帧会让整扇弹窗一起卡住
    const DEFER_LAYOUT_BYTES = 40 * 1024;
    // 三视图的轮换顺序与直切键位（Alt + V 轮换，Alt + E / S / P 直达）：
    // 视图按钮的悬停提示、快捷键面板都引这一组，改键位只需改这里
    const VIEW_MODES = ["edit", "split", "preview"];
    const VIEW_MODE_KEYS = { e: "edit", s: "split", p: "preview" };
    const VIEW_MODE_LABELS = { edit: "编辑", split: "分屏", preview: "预览" };
    // 反向表：模式名 -> 悬停提示里的键位，免得改了键位忘了改提示
    const VIEW_MODE_HINT = Object.keys(VIEW_MODE_KEYS).reduce((map, letter) => {
        map[VIEW_MODE_KEYS[letter]] = "Alt+" + letter.toUpperCase();
        return map;
    }, {});
    const PAGE_SIZE_DEFAULT = 24;
    const UNGROUPED = "__ungrouped__";
    // 编辑器正文可选字体，与 memo.html 里字体下拉一一对应：
    // value 存偏好、label 进下拉、stack 写进弹窗的 --memo-editor-font；
    // default 不带字族，正文沿用页面与库自带字体。stack 里带上别名与回退档，
    // 系统没装那个字体时自动落到下一档，不会变成空白。
    const EDITOR_FONTS = [
        { value: "default", label: "系统默认", stack: "" },
        { value: "yahei", label: "微软雅黑", stack: '"Microsoft YaHei", "微软雅黑", "PingFang SC", sans-serif' },
        { value: "siyuan", label: "思源黑体", stack: '"Source Han Sans SC", "Noto Sans SC", "Microsoft YaHei", sans-serif' },
        { value: "pingfang", label: "苹方", stack: '"PingFang SC", "苹方-简", "Microsoft YaHei", sans-serif' },
        { value: "hei", label: "黑体", stack: 'SimHei, "黑体", "Microsoft YaHei", sans-serif' },
        { value: "song", label: "宋体", stack: 'SimSun, "宋体", "Songti SC", serif' },
        { value: "kaiti", label: "楷体", stack: 'KaiTi, "楷体", "STKaiti", "Kaiti SC", serif' },
        { value: "fangsong", label: "仿宋", stack: 'FangSong, "仿宋", "STFangsong", serif' },
        { value: "mono", label: "等宽", stack: "var(--mono)" },
        { value: "arial", label: "Arial", stack: 'Arial, "Helvetica Neue", Helvetica, sans-serif' },
        { value: "georgia", label: "Georgia", stack: 'Georgia, "Times New Roman", serif' },
        { value: "times", label: "Times New Roman", stack: '"Times New Roman", Times, serif' }
    ];
    const EDITOR_FONT_KEY = "gitstatus_memo_editor_font";
    // 正文字号：库自带 16px，档位从 12 到 32；手填允许 12-40，超出夹紧。
    // custom 是手填出来的值不在档位里时下拉显示的那一项，不参与应用。
    const EDITOR_FONT_SIZE_DEFAULT = 16;
    const EDITOR_FONT_SIZE_MIN = 12;
    const EDITOR_FONT_SIZE_MAX = 40;
    const EDITOR_FONT_SIZE_PRESETS = [12, 14, 16, 18, 20, 22, 24, 26, 28, 32];
    const EDITOR_FONT_SIZE_KEY = "gitstatus_memo_editor_font_size";

    const state = {
        user: null,
        memos: [],
        folders: [],
        activeId: null,
        activeFolder: null,
        collapsedFolders: new Set(),
        collapsedSections: new Set(),
        sectionDrill: new Map(),
        selectedDate: "",
        calendarCursor: new Date(new Date().getFullYear(), new Date().getMonth(), 1),
        keyword: "",
        timeRange: "all",
        sortKey: "updated-desc",
        page: 1,
        pageSize: PAGE_SIZE_DEFAULT,
        viewMode: "split",
        layoutMode: "card",
        editorFullscreen: false,
        editorRestoreMode: "",
        editorFont: "default",
        editorFontSize: 0, // 0 表示不覆盖，用库自带的字号
        createKind: "md",
        saveTimer: 0,
        saving: false,
        pendingSave: false,
        dirty: false,
        folderModalMode: "create",
        folderModalOldName: "",
        confirmHandler: null,
        mobilePanel: "",
        dragFolder: null,
        dragMemoId: null,
        inlineFolderParent: null,
        folderAddMenuName: null,
        folderAddMenuTrigger: null
    };

    const el = {
        authPanel: document.getElementById("authPanel"),
        loginForm: document.getElementById("loginForm"),
        loginUsername: document.getElementById("loginUsername"),
        loginPassword: document.getElementById("loginPassword"),
        loginError: document.getElementById("loginError"),
        loginSubmitBtn: document.getElementById("loginSubmitBtn"),
        accessPanel: document.getElementById("accessPanel"),
        pageBody: document.getElementById("pageBody"),
        userMenu: document.getElementById("userMenu"),
        userTrigger: document.getElementById("userTrigger"),
        userAvatar: document.getElementById("userAvatar"),
        userName: document.getElementById("userName"),
        userRole: document.getElementById("userRole"),
        popoverStatus: document.getElementById("popoverStatus"),
        popoverLastLogin: document.getElementById("popoverLastLogin"),
        navAccountLink: document.getElementById("navAccountLink"),
        accountManageLink: document.getElementById("accountManageLink"),
        userLoginBtn: document.getElementById("userLoginBtn"),
        logoutBtn: document.getElementById("logoutBtn"),
        workspaceShell: document.getElementById("workspaceShell"),
        folderPanel: document.getElementById("folderPanel"),
        folderTree: document.getElementById("folderTree"),
        folderAddMenu: document.getElementById("folderAddMenu"),
        newFolderBtn: document.getElementById("newFolderBtn"),
        folderCollapseBtn: document.getElementById("folderCollapseBtn"),
        folderExpandRail: document.getElementById("folderExpandRail"),
        mobileFolderOpenBtn: document.getElementById("mobileFolderOpenBtn"),
        mobileFilterOpenBtn: document.getElementById("mobileFilterOpenBtn"),
        panelBackdrop: document.getElementById("panelBackdrop"),
        boardTitle: document.getElementById("boardTitle"),
        resultCount: document.getElementById("resultCount"),
        newMemoBtn: document.getElementById("newMemoBtn"),
        memoGrid: document.getElementById("memoGrid"),
        layoutBtn: document.getElementById("memoLayoutBtn"),
        paginationBar: document.getElementById("paginationBar"),
        pageSizeSelect: document.getElementById("pageSizeSelect"),
        pagination: document.getElementById("pagination"),
        filterSidebar: document.getElementById("filterSidebar"),
        filterCollapseBtn: document.getElementById("filterCollapseBtn"),
        filterExpandRail: document.getElementById("filterExpandRail"),
        calendarPrevBtn: document.getElementById("calendarPrevBtn"),
        calendarNextBtn: document.getElementById("calendarNextBtn"),
        calendarMonth: document.getElementById("calendarMonth"),
        calendarSelectedLabel: document.getElementById("calendarSelectedLabel"),
        calendarGrid: document.getElementById("calendarGrid"),
        memoSearchInput: document.getElementById("memoSearchInput"),
        memoSearchClearBtn: document.getElementById("memoSearchClearBtn"),
        memoFolderFilter: document.getElementById("memoFolderFilter"),
        memoTimeFilter: document.getElementById("memoTimeFilter"),
        memoSortSelect: document.getElementById("memoSortSelect"),
        resetFiltersBtn: document.getElementById("resetFiltersBtn"),
        statTotal: document.getElementById("statTotal"),
        statToday: document.getElementById("statToday"),
        statWeek: document.getElementById("statWeek"),
        statFolders: document.getElementById("statFolders"),
        folderChart: document.getElementById("folderChart"),
        editorLayer: document.getElementById("memoEditorLayer"),
        editorDialog: document.getElementById("memoEditorDialog"),
        memoTitle: document.getElementById("memoTitle"),
        memoSaveState: document.getElementById("memoSaveState"),
        memoImportBtn: document.getElementById("memoImportBtn"),
        memoExportBtn: document.getElementById("memoExportBtn"),
        memoShortcutsBtn: document.getElementById("memoShortcutsBtn"),
        memoShortcutsPanel: document.getElementById("memoShortcutsPanel"),
        closeMemoShortcutsBtn: document.getElementById("closeMemoShortcutsBtn"),
        memoDeleteBtn: document.getElementById("memoDeleteBtn"),
        closeMemoEditorBtn: document.getElementById("closeMemoEditorBtn"),
        memoMeta: document.getElementById("memoMeta"),
        memoMdContainer: document.getElementById("memoMdContainer"),
        memoPdfViewer: document.getElementById("memoPdfViewer"),
        memoPdfFrame: document.getElementById("memoPdfFrame"),
        memoPdfHint: document.getElementById("memoPdfHint"),
        memoPrevBtn: document.getElementById("memoPrevBtn"),
        memoNextBtn: document.getElementById("memoNextBtn"),
        memoFontSelect: document.getElementById("memoFontSelect"),
        memoFontSizeSelect: document.getElementById("memoFontSizeSelect"),
        memoFontSizeInput: document.getElementById("memoFontSizeInput"),
        memoFullscreenBtn: document.getElementById("memoFullscreenBtn"),
        memoFindBtn: document.getElementById("memoFindBtn"),
        memoFindBar: document.getElementById("memoFindBar"),
        memoFindInput: document.getElementById("memoFindInput"),
        memoFindCount: document.getElementById("memoFindCount"),
        memoFindCaseBtn: document.getElementById("memoFindCaseBtn"),
        memoFindWordBtn: document.getElementById("memoFindWordBtn"),
        memoFindRegexBtn: document.getElementById("memoFindRegexBtn"),
        memoFindPrevBtn: document.getElementById("memoFindPrevBtn"),
        memoFindNextBtn: document.getElementById("memoFindNextBtn"),
        memoFindCloseBtn: document.getElementById("memoFindCloseBtn"),
        modeButtons: Array.from(document.querySelectorAll("[data-memo-mode]")),
        memoCreateModal: document.getElementById("memoCreateModal"),
        memoCreateForm: document.getElementById("memoCreateForm"),
        memoCreateTitle: document.getElementById("memoCreateTitle"),
        memoCreateFolder: document.getElementById("memoCreateFolder"),
        memoCreatePdfField: document.getElementById("memoCreatePdfField"),
        memoCreatePdfFile: document.getElementById("memoCreatePdfFile"),
        memoCreateKindButtons: Array.from(document.querySelectorAll("[data-memo-create-kind]")),
        memoCreateError: document.getElementById("memoCreateError"),
        closeMemoCreateBtn: document.getElementById("closeMemoCreateBtn"),
        cancelMemoCreateBtn: document.getElementById("cancelMemoCreateBtn"),
        memoCreateSubmitBtn: document.getElementById("memoCreateSubmitBtn"),
        folderModal: document.getElementById("folderModal"),
        folderModalTitle: document.getElementById("folderModalTitle"),
        folderForm: document.getElementById("folderForm"),
        folderName: document.getElementById("folderName"),
        folderParentSelect: document.getElementById("folderParentSelect"),
        folderError: document.getElementById("folderError"),
        closeFolderModalBtn: document.getElementById("closeFolderModalBtn"),
        cancelFolderBtn: document.getElementById("cancelFolderBtn"),
        saveFolderBtn: document.getElementById("saveFolderBtn"),
        confirmModal: document.getElementById("confirmModal"),
        confirmModalTitle: document.getElementById("confirmModalTitle"),
        confirmModalText: document.getElementById("confirmModalText"),
        confirmActionBtn: document.getElementById("confirmActionBtn"),
        cancelConfirmBtn: document.getElementById("cancelConfirmBtn"),
        closeConfirmModalBtn: document.getElementById("closeConfirmModalBtn"),
        toastContainer: document.getElementById("toastContainer")
    };

    const pad = (value) => String(value).padStart(2, "0");
    const escapeHtml = (value) =>
        String(value ?? "").replace(/[&<>"']/g, (char) => ({
            "&": "&amp;",
            "<": "&lt;",
            ">": "&gt;",
            '"': "&quot;",
            "'": "&#39;"
        }[char]));

    function showToast(message, type = "success") {
        if (!el.toastContainer) return;
        const toast = document.createElement("div");
        toast.className = `toast ${type}`;
        toast.innerHTML = `<span class="toast-icon">${type === "error" ? "!" : "✓"}</span><span>${escapeHtml(message)}</span>`;
        el.toastContainer.appendChild(toast);
        window.setTimeout(() => {
            toast.classList.add("is-leaving");
            window.setTimeout(() => toast.remove(), 220);
        }, 2600);
    }

    function humanizeAuthMessage(message) {
        const map = {
            "account pending approval; please wait for an administrator to review it": "账号正在等待管理员审核，暂时无法登录",
            "account is disabled": "账号已被禁用，请联系管理员"
        };
        return map[message] || message;
    }

    async function api(path, options = {}) {
        const response = await Auth.apiFetch(path, options);
        const json = await Auth.parseJson(response);
        if (!response.ok || json.res === false) {
            const error = new Error(json.message || `请求失败（${response.status}）`);
            error.status = response.status;
            throw error;
        }
        return json;
    }

    function handleAuthError(error) {
        if (error.status === 401) {
            state.user = null;
            renderUserUi();
            showAuthPanel();
            return true;
        }
        if (error.status === 403) {
            showAccessPanel();
            return true;
        }
        return false;
    }

    // ---------- 登录与账号 ----------
    function showLoginError(message) {
        el.loginError.textContent = message;
        el.loginError.classList.remove("hidden");
    }

    function clearLoginError() {
        el.loginError.textContent = "";
        el.loginError.classList.add("hidden");
    }

    function showAuthPanel() {
        el.authPanel.classList.remove("hidden");
        el.accessPanel.classList.add("hidden");
        el.pageBody.classList.add("hidden");
    }

    function showAccessPanel() {
        el.authPanel.classList.add("hidden");
        el.accessPanel.classList.remove("hidden");
        el.pageBody.classList.add("hidden");
    }

    function showPage() {
        el.authPanel.classList.add("hidden");
        el.accessPanel.classList.add("hidden");
        el.pageBody.classList.remove("hidden");
    }

    function renderUserUi() {
        const user = state.user;
        if (!user) {
            el.userName.textContent = "未登录";
            el.userRole.textContent = "请先登录";
            el.userAvatar.textContent = "?";
            el.popoverStatus.textContent = "—";
            el.popoverLastLogin.textContent = "—";
            el.navAccountLink.classList.add("hidden");
            el.accountManageLink.classList.add("hidden");
            el.userLoginBtn.classList.remove("hidden");
            el.logoutBtn.classList.add("hidden");
            return;
        }
        el.userName.textContent = user.username || "—";
        el.userRole.textContent = Auth.roleLabel(user.role);
        el.userAvatar.textContent = String(user.username || "?").slice(0, 1).toUpperCase();
        el.popoverStatus.textContent = Auth.statusLabel(user.status);
        el.popoverLastLogin.textContent = user.lastLoginAt || "—";
        el.navAccountLink.classList.remove("hidden");
        el.accountManageLink.classList.remove("hidden");
        el.userLoginBtn.classList.add("hidden");
        el.logoutBtn.classList.remove("hidden");
    }

    function bindUserMenu() {
        el.userTrigger.addEventListener("click", (event) => {
            event.stopPropagation();
            if (!state.user) {
                showAuthPanel();
                return;
            }
            const open = el.userMenu.classList.toggle("is-open");
            el.userTrigger.setAttribute("aria-expanded", open ? "true" : "false");
        });
        document.addEventListener("click", (event) => {
            if (el.userMenu.contains(event.target)) return;
            el.userMenu.classList.remove("is-open");
            el.userTrigger.setAttribute("aria-expanded", "false");
        });
        el.userLoginBtn.addEventListener("click", () => showAuthPanel());
        el.logoutBtn.addEventListener("click", () => {
            Auth.clearSession();
            window.location.reload();
        });
    }

    // ---------- 时间与摘要 ----------
    function parseDateParts(value) {
        const matched = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/.exec(String(value || ""));
        if (!matched) return null;
        return {
            year: Number(matched[1]),
            month: Number(matched[2]),
            day: Number(matched[3]),
            hour: matched[4],
            minute: matched[5]
        };
    }

    function dayKeyOf(value) {
        const parts = parseDateParts(value);
        return parts ? `${parts.year}-${pad(parts.month)}-${pad(parts.day)}` : "";
    }

    function dayKeyOfDate(date) {
        return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
    }

    function formatListTime(value) {
        const parts = parseDateParts(value);
        if (!parts) return value || "—";
        const now = new Date();
        if (parts.year === now.getFullYear() && parts.month === now.getMonth() + 1 && parts.day === now.getDate()) {
            return `今天 ${parts.hour}:${parts.minute}`;
        }
        return `${pad(parts.month)}-${pad(parts.day)} ${parts.hour}:${parts.minute}`;
    }

    function formatClock(value) {
        const parts = parseDateParts(value);
        return parts ? `${parts.hour}:${parts.minute}` : "";
    }

    function displayTitle(memo) {
        return String(memo.title || "").trim() || "未命名备忘录";
    }

    function snippetOf(memo) {
        if (isPdfMemo(memo)) return memo.fileName || "未命名 PDF";
        const plain = String(memo.content || "")
            .replace(/```[\s\S]*?```/g, " ")
            .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
            .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
            .replace(/[#>*`_~|-]/g, " ")
            .replace(/\s+/g, " ")
            .trim();
        return plain ? plain.slice(0, 90) : "暂无内容";
    }

    function wordCountOf(memo) {
        return String(memo?.content || "").replace(/\s/g, "").length;
    }

    function isPdfMemo(memo) {
        return memo?.kind === "pdf";
    }

    function formatBytes(bytes) {
        const size = Number(bytes) || 0;
        if (size < 1024) return `${size} B`;
        if (size < 1024 * 1024) return `${Math.round(size / 1024)} KB`;
        return `${(size / 1024 / 1024).toFixed(1)} MB`;
    }

    // 卡片与列表行右下角：Markdown 显示字数，PDF 显示文件大小
    function memoSizeText(memo) {
        return isPdfMemo(memo) ? formatBytes(memo.fileSize) : `${wordCountOf(memo)} 字`;
    }

    // PDF 角标只出现在标题前，卡片和列表行共用同一份标记
    function memoKindTagHtml(memo) {
        return isPdfMemo(memo) ? `<span class="memo-kind-tag" title="PDF 备忘录，只读预览">PDF</span>` : "";
    }

    function folderOf(memo) {
        return String(memo.folder || "").trim();
    }

    // ---------- 分组层级 ----------
    const FOLDER_COLLAPSED_KEY = "gitstatus_memo_collapsed_folders";
    const SECTION_COLLAPSED_KEY = "gitstatus_memo_collapsed_sections";
    // 中间面板的显示方式（卡片 / 列表），只记偏好不记数据
    const LAYOUT_MODE_KEY = "gitstatus_memo_layout_mode";

    const SVG_FOLDER = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"></path></svg>`;
    const SVG_ALL = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="3"></rect><line x1="9" y1="10" x2="15" y2="10"></line><line x1="9" y1="14" x2="13" y2="14"></line></svg>`;
    const SVG_INBOX = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="22 12 16 12 14 15 10 15 8 12 2 12"></polyline><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"></path></svg>`;
    const SVG_CHEVRON = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 18 15 12 9 6"></polyline></svg>`;
    const SVG_PLUS = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>`;
    const SVG_EDIT = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"></path><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4z"></path></svg>`;
    const SVG_TRASH = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>`;
        const SVG_CHECK = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"></polyline></svg>`;
        const SVG_CLOSE = `<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>`;

    function readCollapsedSet(key) {
        try {
            const parsed = JSON.parse(localStorage.getItem(key) || "[]");
            return new Set(Array.isArray(parsed) ? parsed.map(String) : []);
        } catch {
            return new Set();
        }
    }

    function persistCollapsedSet(key, set) {
        try {
            localStorage.setItem(key, JSON.stringify([...set]));
        } catch {
            /* localStorage 不可用时只保留当前会话 */
        }
    }

    function folderMap() {
        const map = new Map();
        for (const folder of state.folders) map.set(folder.name, folder);
        // 兼容只有 memos.folder 的旧数据
        for (const memo of state.memos) {
            const name = folderOf(memo);
            if (name && !map.has(name)) map.set(name, { name, parent: "", sortOrder: 0 });
        }
        return map;
    }

    function sortFolders(list) {
        return [...list].sort(
            (a, b) => (a.sortOrder || 0) - (b.sortOrder || 0) || a.name.localeCompare(b.name, "zh-CN")
        );
    }

    function childrenOf(parent, map = folderMap()) {
        return sortFolders([...map.values()].filter((folder) => (folder.parent || "") === parent));
    }

    function folderPath(name) {
        const map = folderMap();
        const path = [];
        const seen = new Set();
        let current = map.get(name);
        while (current && !seen.has(current.name)) {
            seen.add(current.name);
            path.unshift(current.name);
            current = current.parent ? map.get(current.parent) : null;
        }
        return path;
    }

    function folderPathLabel(name) {
        const path = folderPath(name);
        return path.length ? path.join(" / ") : name;
    }

    function folderSubtree(name, map = folderMap()) {
        const result = [];
        const queue = [name];
        while (queue.length) {
            const current = queue.shift();
            if (!current || result.includes(current)) continue;
            result.push(current);
            for (const folder of map.values()) {
                if ((folder.parent || "") === current) queue.push(folder.name);
            }
        }
        return result;
    }

    function directFolderCounts() {
        const map = new Map();
        map.set("", 0);
        for (const memo of state.memos) {
            const name = folderOf(memo);
            map.set(name, (map.get(name) || 0) + 1);
        }
        return map;
    }

    function subtreeFolderCount(name, counts = directFolderCounts(), map = folderMap()) {
        return folderSubtree(name, map).reduce((sum, item) => sum + (counts.get(item) || 0), 0);
    }

    function folderNameSet() {
        return new Set(folderMap().keys());
    }

    function filteredMemos(options = {}) {
        const ignoreFolder = Boolean(options.ignoreFolder);
        let list = [...state.memos];
        if (!ignoreFolder) {
            if (state.activeFolder === UNGROUPED) {
                list = list.filter((memo) => !folderOf(memo));
            } else if (state.activeFolder) {
                list = list.filter((memo) => folderOf(memo) === state.activeFolder);
            }
        }
        if (state.selectedDate) {
            list = list.filter((memo) => dayKeyOf(memo.updatedAt) === state.selectedDate);
        }
        if (state.timeRange !== "all") {
            const now = new Date();
            if (state.timeRange === "today") {
                const today = dayKeyOfDate(now);
                list = list.filter((memo) => dayKeyOf(memo.updatedAt) === today);
            } else {
                const days = Number(state.timeRange) || 7;
                const start = new Date(now);
                start.setDate(start.getDate() - (days - 1));
                const startKey = dayKeyOfDate(start);
                list = list.filter((memo) => dayKeyOf(memo.updatedAt) >= startKey);
            }
        }
        const query = state.keyword.trim().toLowerCase();
        if (query) {
            list = list.filter(
                (memo) =>
                    String(memo.title || "").toLowerCase().includes(query) ||
                    String(memo.content || "").toLowerCase().includes(query)
            );
        }
        if (state.sortKey === "title") {
            list.sort((a, b) => displayTitle(a).localeCompare(displayTitle(b), "zh-CN"));
        } else if (state.sortKey === "updated-asc") {
            list.sort((a, b) => String(a.updatedAt).localeCompare(String(b.updatedAt)));
        } else {
            list.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
        }
        return list;
    }

    // ---------- 左侧分组树（todo 同款：展开显示组内备忘录） ----------
    function memosOfFolder(name) {
        return state.memos
            .filter((memo) => folderOf(memo) === name)
            .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    }

    function folderProjectListHtml(name) {
        const memos = memosOfFolder(name);
        if (!memos.length) return "";
        return `<ul class="folder-project-list">${memos.map((memo) => `<li>
            <button class="folder-project-btn" type="button" draggable="true" data-memo-id="${memo.id}" title="打开备忘录：${escapeHtml(displayTitle(memo))} · 可拖动">
                <span class="folder-project-status" aria-hidden="true"></span>
                <span class="folder-project-name">${escapeHtml(displayTitle(memo))}</span>
            </button>
        </li>`).join("")}</ul>`;
    }

    // 行内新建分组表单：parentKey 为 "" 表示根目录，否则是父分组名
    function folderInlineFormHtml(parentKey) {
        if (state.inlineFolderParent === null) return "";
        if (String(state.inlineFolderParent) !== String(parentKey)) return "";
        return `<form class="folder-inline-form" data-folder-create="${escapeHtml(String(parentKey))}">
            <input class="folder-inline-input" name="folderName" type="text" maxlength="80" placeholder="新建分组" autocomplete="off" aria-label="分组名称" required>
            <button type="submit" title="创建" aria-label="创建">${SVG_CHECK}</button>
            <button type="button" data-folder-cancel title="取消" aria-label="取消">${SVG_CLOSE}</button>
        </form>`;
    }

    function focusInlineFolderInput() {
        window.setTimeout(() => el.folderTree.querySelector(".folder-inline-input")?.focus(), 30);
    }

    function renderFolderNode(name, map) {
        const children = childrenOf(name, map);
        const memos = memosOfFolder(name);
        const active = state.activeFolder === name;
        const expandable = children.length > 0 || memos.length > 0;
        const expanded = !state.collapsedFolders.has(name);
        return `<li class="folder-tree-node">
            <div class="folder-tree-row${active ? " active" : ""}" data-folder-drop="${escapeHtml(name)}">
                <button class="folder-expand-btn${expanded && expandable ? " expanded" : ""}${expandable ? "" : " is-empty"}" type="button" data-folder-expand="${escapeHtml(name)}" aria-label="${expanded ? "收起" : "展开"} ${escapeHtml(name)}" aria-expanded="${expanded && expandable}"${expandable ? "" : ' tabindex="-1"'}>${SVG_CHEVRON}</button>
                <button class="folder-select-btn" type="button" draggable="true" data-folder-value="${escapeHtml(name)}" title="${escapeHtml(folderPathLabel(name))} · 可拖动">
                    ${SVG_FOLDER}<span class="folder-name">${escapeHtml(name)}</span>
                </button>
                <button class="folder-add-child-btn" type="button" data-folder-add="${escapeHtml(name)}" title="在 ${escapeHtml(name)} 中新建" aria-label="在 ${escapeHtml(name)} 中新建" aria-haspopup="menu" aria-expanded="false">${SVG_PLUS}</button>
                <button class="folder-icon-action" type="button" data-folder-edit="${escapeHtml(name)}" title="重命名分组" aria-label="重命名分组 ${escapeHtml(name)}">${SVG_EDIT}</button>
                <button class="folder-icon-action is-danger" type="button" data-folder-delete="${escapeHtml(name)}" title="删除分组" aria-label="删除分组 ${escapeHtml(name)}">${SVG_TRASH}</button>
            </div>
            ${folderInlineFormHtml(name)}
            ${expanded ? folderProjectListHtml(name) : ""}
            ${expanded && children.length ? `<ul class="folder-child-list">${children.map((child) => renderFolderNode(child.name, map)).join("")}</ul>` : ""}
        </li>`;
    }

    function renderFolders() {
        const map = folderMap();
        const roots = childrenOf("", map);
        const allActive = !state.activeFolder ? " active" : "";
        const inboxActive = state.activeFolder === UNGROUPED ? " active" : "";
        const inboxMemos = memosOfFolder("");
        const inboxExpandable = inboxMemos.length > 0;
        const inboxExpanded = !state.collapsedFolders.has(UNGROUPED);
        el.folderTree.innerHTML = `<div class="folder-root-list">
            <div class="folder-root-item">
                <div class="folder-tree-row${allActive}" data-folder-root-drop="true">
                    <span class="folder-expand-btn is-empty" aria-hidden="true"></span>
                    <button class="folder-select-btn" type="button" data-folder-value="" title="全部备忘录 · 分组可拖入此处移至根目录">
                        ${SVG_ALL}<span class="folder-name">全部备忘录</span>
                    </button>
                </div>
            </div>
            <div class="folder-root-item">
                <div class="folder-tree-row${inboxActive}" data-folder-drop="${UNGROUPED}">
                    <button class="folder-expand-btn${inboxExpanded && inboxExpandable ? " expanded" : ""}${inboxExpandable ? "" : " is-empty"}" type="button" data-folder-expand="${UNGROUPED}" aria-label="${inboxExpanded ? "收起" : "展开"} 未分组" aria-expanded="${inboxExpanded && inboxExpandable}"${inboxExpandable ? "" : ' tabindex="-1"'}>${SVG_CHEVRON}</button>
                    <button class="folder-select-btn" type="button" data-folder-value="${UNGROUPED}" title="未分组备忘录 · 可把备忘录拖到这里">
                        ${SVG_INBOX}<span class="folder-name">未分组</span>
                    </button>
                </div>
                ${inboxExpanded ? folderProjectListHtml("") : ""}
            </div>
        </div>
        ${folderInlineFormHtml("")}
        <ul class="folder-tree-list">${roots.map((folder) => renderFolderNode(folder.name, map)).join("")}</ul>`;
    }

    // 编辑弹窗里不再改分组，这里只渲染右侧筛选下拉
    function renderFolderFilter() {
        const counts = directFolderCounts();
        const map = folderMap();
        const options = [...map.values()]
            .map((folder) => ({ name: folder.name, label: folderPathLabel(folder.name) }))
            .sort((a, b) => a.label.localeCompare(b.label, "zh-CN"));
        const filterValue = state.activeFolder || "";
        el.memoFolderFilter.innerHTML = [
            `<option value="">全部分组</option>`,
            `<option value="${UNGROUPED}">未分组（${counts.get("") || 0}）</option>`,
            ...options.map((item) => `<option value="${escapeHtml(item.name)}">${escapeHtml(item.label)}（${subtreeFolderCount(item.name, counts, map)}）</option>`)
        ].join("");
        el.memoFolderFilter.value = [...el.memoFolderFilter.options].some((option) => option.value === filterValue)
            ? filterValue
            : "";
        if (el.memoFolderFilter.value !== filterValue) state.activeFolder = el.memoFolderFilter.value || null;
    }

    // ---------- 中间面板（卡片：复刻 todo，全部=分区、选中分组=单分区+分组卡片钻取；列表：平铺不分区） ----------
    function boardTitleText() {
        if (state.activeFolder === UNGROUPED) return "未分组";
        if (state.activeFolder) return folderPathLabel(state.activeFolder);
        return "全部备忘录";
    }

    function memoCardHtml(memo) {
        const folder = folderOf(memo);
        const folderLabel = folder ? folderPathLabel(folder) : "未分组";
        // PDF 备忘录没有可编辑的正文，卡片上的铅笔按钮改成"查看"
        const actionLabel = isPdfMemo(memo) ? "查看" : "编辑";
        return `<article class="memo-card" data-memo-id="${memo.id}" draggable="true" tabindex="0" role="button" aria-label="打开备忘录 ${escapeHtml(displayTitle(memo))}">
            <div class="memo-card-top">
                <span class="memo-card-folder${folder ? "" : " is-empty"}" title="${escapeHtml(folderLabel)}">${escapeHtml(folderLabel)}</span>
                <span class="memo-card-meta-right">
                    <span class="memo-card-time">${escapeHtml(formatListTime(memo.updatedAt))}</span>
                    <span class="memo-card-menu">
                        <button class="icon-btn" type="button" data-card-action="edit" data-memo-id="${memo.id}" title="${actionLabel}" aria-label="${actionLabel} ${escapeHtml(displayTitle(memo))}">${SVG_EDIT}</button>
                        <button class="icon-btn delete" type="button" data-card-action="delete" data-memo-id="${memo.id}" title="删除" aria-label="删除 ${escapeHtml(displayTitle(memo))}">${SVG_TRASH}</button>
                    </span>
                </span>
            </div>
            <h3>${memoKindTagHtml(memo)}${escapeHtml(displayTitle(memo))}</h3>
            <p class="memo-card-snippet">${escapeHtml(snippetOf(memo))}</p>
            <div class="memo-card-foot">
                <span>${memoSizeText(memo)}</span>
                <span>点击打开</span>
            </div>
        </article>`;
    }

    // 列表视图的一行：左边标题与摘要，右边分组、字数、时间与操作按钮
    function memoRowHtml(memo) {
        const folder = folderOf(memo);
        const folderLabel = folder ? folderPathLabel(folder) : "未分组";
        const title = escapeHtml(displayTitle(memo));
        const actionLabel = isPdfMemo(memo) ? "查看" : "编辑";
        return `<article class="memo-row" data-memo-id="${memo.id}" draggable="true" tabindex="0" role="button" aria-label="打开备忘录 ${title}">
            <div class="memo-row-main">
                <h3 class="memo-row-title">${memoKindTagHtml(memo)}${title}</h3>
                <p class="memo-row-snippet">${escapeHtml(snippetOf(memo))}</p>
            </div>
            <span class="memo-row-folder${folder ? "" : " is-empty"}" title="${escapeHtml(folderLabel)}">${escapeHtml(folderLabel)}</span>
            <span class="memo-row-words">${memoSizeText(memo)}</span>
            <span class="memo-row-time">${escapeHtml(formatListTime(memo.updatedAt))}</span>
            <span class="memo-row-menu">
                <button class="icon-btn" type="button" data-card-action="edit" data-memo-id="${memo.id}" title="${actionLabel}" aria-label="${actionLabel} ${title}">${SVG_EDIT}</button>
                <button class="icon-btn delete" type="button" data-card-action="delete" data-memo-id="${memo.id}" title="删除" aria-label="删除 ${title}">${SVG_TRASH}</button>
            </span>
        </article>`;
    }

    // 列表视图的取数：日期、时间、关键词与排序沿用卡片视图的口径，
    // 差别只在于选中分组时把子分组的备忘录一起摊平进来，不再按分组分区
    function listModeMemos() {
        const alone = state.activeFolder === null || state.activeFolder === UNGROUPED;
        const list = filteredMemos({ ignoreFolder: !alone });
        if (alone) return list;
        const names = new Set(folderSubtree(state.activeFolder));
        return list.filter((memo) => names.has(folderOf(memo)));
    }

    // 切换按钮与列表样式都靠这一个类名驱动，渲染前统一同步一次
    function syncLayoutUi() {
        const isList = state.layoutMode === "list";
        el.memoGrid.classList.toggle("is-list", isList);
        if (!el.layoutBtn) return;
        const label = isList ? "切换为卡片显示" : "切换为列表显示";
        el.layoutBtn.classList.toggle("is-list", isList);
        el.layoutBtn.setAttribute("aria-pressed", isList ? "true" : "false");
        el.layoutBtn.title = label;
        el.layoutBtn.setAttribute("aria-label", label);
    }

    function toggleLayoutMode() {
        state.layoutMode = state.layoutMode === "list" ? "card" : "list";
        state.page = 1;
        try {
            localStorage.setItem(LAYOUT_MODE_KEY, state.layoutMode);
        } catch {
            /* localStorage 不可用时只保留当前会话 */
        }
        renderBoard();
    }

    // 首屏先按已存偏好定好按钮样式，避免数据加载完成前图标跳一下
    function restoreLayoutMode() {
        try {
            if (localStorage.getItem(LAYOUT_MODE_KEY) === "list") state.layoutMode = "list";
        } catch {
            /* localStorage 不可用时保持卡片视图 */
        }
        syncLayoutUi();
    }

    function filteredCounts(list) {
        const map = new Map();
        map.set("", 0);
        for (const memo of list) {
            const name = folderOf(memo);
            map.set(name, (map.get(name) || 0) + 1);
        }
        return map;
    }

    function folderNavCardHtml(name, counts, map) {
        const total = subtreeFolderCount(name, counts, map);
        const childCount = childrenOf(name, map).length;
        return `<button class="memo-card folder-nav-card" type="button" data-folder-nav="${escapeHtml(name)}" title="进入分组 ${escapeHtml(name)}">
            <span class="folder-nav-card-top">
                <span class="folder-nav-icon" aria-hidden="true">${SVG_FOLDER}</span>
                <span class="folder-nav-title">${escapeHtml(name)}</span>
            </span>
            <span class="folder-nav-meta">
                <span>${total} 篇备忘录</span>
                <span>${childCount} 个子分组</span>
            </span>
            <span class="folder-nav-footer">
                <span>进入分组</span>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 18 15 12 9 6"></polyline></svg>
            </span>
        </button>`;
    }

    function sectionActionsHtml(name) {
        if (!name) return "";
        return `<div class="folder-section-actions">
            <button class="folder-mini-btn" type="button" data-folder-new-memo="${escapeHtml(name)}" title="在 ${escapeHtml(name)} 中新建备忘录">新建</button>
        </div>`;
    }

    function breadcrumbHtml(rootName, currentName) {
        const full = folderPath(currentName);
        const index = full.indexOf(rootName);
        const items = index >= 0 ? full.slice(index) : full;
        const parts = items.map((item, position) => {
            if (position === items.length - 1) {
                return `<span class="section-crumb-current">${escapeHtml(item)}</span>`;
            }
            return `<button class="section-crumb-btn" type="button" data-section-crumb="${escapeHtml(item)}">${escapeHtml(item)}</button>`;
        });
        return `<div class="folder-inline-breadcrumb" aria-label="分组路径">${parts.join('<span class="section-crumb-sep" aria-hidden="true">/</span>')}</div>`;
    }

    function sectionHtml({ key, icon, titleHtml, count, collapsible, current, cards, childSections, emptyText, dropTarget }) {
        const collapsed = collapsible && state.collapsedSections.has(key);
        const drop = dropTarget === undefined ? current : dropTarget;
        return `<section class="folder-section${collapsed ? " is-collapsed" : ""}"${collapsible ? ' data-collapsible="1"' : ""} data-section-key="${escapeHtml(key)}" data-folder-drop="${escapeHtml(drop || "")}">
            <div class="folder-section-header" role="button" tabindex="0" aria-expanded="${collapsed ? "false" : "true"}">
                <span class="folder-section-icon" aria-hidden="true">${icon}</span>
                <div class="folder-section-title">${titleHtml}<span class="folder-section-count">${count}</span></div>
                ${sectionActionsHtml(current)}
            </div>
            ${childSections && childSections.length ? `<div class="folder-children">${childSections.join("")}</div>` : ""}
            ${cards ? `<div class="folder-section-grid">${cards}</div>` : ""}
            ${!cards && !(childSections && childSections.length) ? `<div class="folder-empty-slot" data-folder-drop="${escapeHtml(drop || "")}">${emptyText}</div>` : ""}
        </section>`;
    }

    // 全部视图：根分组分区（可折叠），组内直接备忘录 + 子分组分区；子分区内以分组卡片继续钻取
    function renderChildSection(rootName, map, counts, groups) {
        const stored = state.sectionDrill.get(rootName) || rootName;
        const current = folderSubtree(rootName, map).includes(stored) ? stored : rootName;
        const currentMemos = groups.get(current) || [];
        const currentChildren = childrenOf(current, map);
        if (current === rootName && !currentMemos.length && !currentChildren.length) return "";
        const cards = currentMemos.map(memoCardHtml).join("")
            + currentChildren.map((child) => folderNavCardHtml(child.name, counts, map)).join("");
        const titleHtml = current === rootName
            ? `<span class="section-crumb-current">${escapeHtml(rootName)}</span>`
            : breadcrumbHtml(rootName, current);
        return sectionHtml({
            key: rootName,
            icon: SVG_FOLDER,
            titleHtml,
            count: subtreeFolderCount(current, counts, map),
            collapsible: true,
            current,
            cards,
            emptyText: "空分组"
        });
    }

    function renderAllView(list) {
        if (!list.length) return "";
        const map = folderMap();
        const counts = filteredCounts(list);
        const groups = new Map();
        for (const memo of list) {
            const name = folderOf(memo);
            if (!groups.has(name)) groups.set(name, []);
            groups.get(name).push(memo);
        }
        const sections = [];
        for (const root of childrenOf("", map)) {
            const direct = groups.get(root.name) || [];
            const childSections = childrenOf(root.name, map)
                .map((child) => renderChildSection(child.name, map, counts, groups))
                .filter(Boolean);
            if (!direct.length && !childSections.length) continue;
            sections.push(sectionHtml({
                key: root.name,
                icon: SVG_FOLDER,
                titleHtml: `<span class="section-crumb-current">${escapeHtml(root.name)}</span>`,
                count: subtreeFolderCount(root.name, counts, map),
                collapsible: true,
                current: root.name,
                cards: direct.map(memoCardHtml).join(""),
                childSections,
                emptyText: "空分组"
            }));
        }
        const inbox = groups.get("") || [];
        if (inbox.length) {
            sections.push(sectionHtml({
                key: UNGROUPED,
                icon: SVG_INBOX,
                titleHtml: `<span class="section-crumb-current">未分组</span>`,
                count: inbox.length,
                collapsible: true,
                current: "",
                dropTarget: UNGROUPED,
                cards: inbox.map(memoCardHtml).join(""),
                emptyText: "未分组还没有备忘录"
            }));
        }
        return sections.join("");
    }

    // 选中分组视图：单分区，卡片中包含子分组导航卡片；点击卡片在本分区内钻取
    function renderSelectedView(pageList, allFiltered) {
        const root = state.activeFolder === UNGROUPED ? "" : state.activeFolder;
        const map = folderMap();
        const counts = filteredCounts(allFiltered);
        const stored = root ? state.sectionDrill.get(root) || root : "";
        const current = root && folderSubtree(root, map).includes(stored) ? stored : root;
        const drilled = Boolean(root) && current !== root;
        const currentMemos = drilled ? allFiltered.filter((memo) => folderOf(memo) === current) : pageList;
        const children = root ? childrenOf(current, map) : [];
        const cards = currentMemos.map(memoCardHtml).join("")
            + children.map((child) => folderNavCardHtml(child.name, counts, map)).join("");
        const titleHtml = !root
            ? `<span class="section-crumb-current">未分组</span>`
            : drilled
                ? breadcrumbHtml(root, current)
                : `<span class="section-crumb-current">${escapeHtml(root)}</span>`;
        const html = sectionHtml({
            key: root || UNGROUPED,
            icon: root ? SVG_FOLDER : SVG_INBOX,
            titleHtml,
            count: root ? (counts.get(current) || 0) : currentMemos.length,
            collapsible: false,
            current: root ? current : "",
            dropTarget: root ? undefined : UNGROUPED,
            cards,
            emptyText: root ? "这个分组还没有备忘录" : "未分组还没有备忘录"
        });
        return { html, drilled };
    }

    function renderPager(list) {
        const totalPages = Math.max(1, Math.ceil(list.length / state.pageSize));
        if (state.page > totalPages) state.page = totalPages;
        el.paginationBar.classList.toggle("hidden", list.length <= state.pageSize);
        if (list.length <= state.pageSize) {
            el.pagination.innerHTML = "";
            return;
        }
        const pages = [];
        const from = Math.max(1, state.page - 2);
        const to = Math.min(totalPages, state.page + 2);
        pages.push(`<button class="page-btn" type="button" data-page="${state.page - 1}"${state.page <= 1 ? " disabled" : ""}>‹</button>`);
        if (from > 1) {
            pages.push(`<button class="page-btn" type="button" data-page="1">1</button>`);
            if (from > 2) pages.push(`<span class="page-btn" style="border-color: transparent;">…</span>`);
        }
        for (let page = from; page <= to; page += 1) {
            pages.push(`<button class="page-btn${page === state.page ? " is-active" : ""}" type="button" data-page="${page}">${page}</button>`);
        }
        if (to < totalPages) {
            if (to < totalPages - 1) pages.push(`<span class="page-btn" style="border-color: transparent;">…</span>`);
            pages.push(`<button class="page-btn" type="button" data-page="${totalPages}">${totalPages}</button>`);
        }
        pages.push(`<button class="page-btn" type="button" data-page="${state.page + 1}"${state.page >= totalPages ? " disabled" : ""}>›</button>`);
        el.pagination.innerHTML = pages.join("");
    }

    function renderBoard() {
        el.boardTitle.textContent = boardTitleText();
        syncLayoutUi();
        if (state.layoutMode === "list") {
            const list = listModeMemos();
            el.resultCount.textContent = String(list.length);
            // 页码可能因为筛选变严而超出总页数，切片前先收敛（renderPager 只做按钮）
            const totalPages = Math.max(1, Math.ceil(list.length / state.pageSize));
            if (state.page > totalPages) state.page = totalPages;
            const start = (state.page - 1) * state.pageSize;
            const pageList = list.slice(start, start + state.pageSize);
            el.memoGrid.innerHTML = pageList.length ? pageList.map(memoRowHtml).join("") : `<div class="grid-empty">
                <p>${list.length ? "没有符合筛选条件的备忘录" : "还没有备忘录"}</p>
                <button class="btn btn-primary" type="button" data-new-memo>新建备忘录</button>
            </div>`;
            renderPager(list);
            return;
        }
        if (state.activeFolder === null) {
            const list = filteredMemos({ ignoreFolder: true });
            el.resultCount.textContent = String(list.length);
            const html = renderAllView(list);
            el.memoGrid.innerHTML = html || `<div class="grid-empty">
                <p>${list.length ? "没有符合筛选条件的备忘录" : "还没有备忘录"}</p>
                <button class="btn btn-primary" type="button" data-new-memo>新建备忘录</button>
            </div>`;
            el.paginationBar.classList.add("hidden");
            el.pagination.innerHTML = "";
            return;
        }
        const list = filteredMemos();
        const allFiltered = filteredMemos({ ignoreFolder: true });
        const root = state.activeFolder === UNGROUPED ? "" : state.activeFolder;
        const stored = root ? state.sectionDrill.get(root) || root : "";
        const drilled = Boolean(root) && stored !== root && folderSubtree(root).includes(stored);
        let pageList = list;
        if (!drilled) {
            const totalPages = Math.max(1, Math.ceil(list.length / state.pageSize));
            if (state.page > totalPages) state.page = totalPages;
            const start = (state.page - 1) * state.pageSize;
            pageList = list.slice(start, start + state.pageSize);
        }
        el.resultCount.textContent = String(drilled ? allFiltered.filter((memo) => folderOf(memo) === stored).length : list.length);
        const view = renderSelectedView(pageList, allFiltered);
        el.memoGrid.innerHTML = view.html;
        if (view.drilled) {
            el.paginationBar.classList.add("hidden");
            el.pagination.innerHTML = "";
        } else {
            renderPager(list);
        }
    }

    // ---------- 日历 ----------
    function calendarCounts() {
        const map = new Map();
        state.memos.forEach((memo) => {
            const key = dayKeyOf(memo.updatedAt);
            if (key) map.set(key, (map.get(key) || 0) + 1);
        });
        return map;
    }

    function renderCalendar() {
        const cursor = state.calendarCursor;
        const year = cursor.getFullYear();
        const month = cursor.getMonth();
        el.calendarMonth.textContent = `${year} 年 ${month + 1} 月`;
        el.calendarSelectedLabel.textContent = state.selectedDate || "全部日期";

        const counts = calendarCounts();
        const firstDay = new Date(year, month, 1);
        const start = new Date(year, month, 1 - firstDay.getDay());
        const todayKey = dayKeyOfDate(new Date());
        const cells = [];
        for (let i = 0; i < 42; i += 1) {
            const date = new Date(start);
            date.setDate(start.getDate() + i);
            const key = dayKeyOfDate(date);
            const outside = date.getMonth() !== month ? " is-outside" : "";
            const today = key === todayKey ? " is-today" : "";
            const selected = key === state.selectedDate ? " is-selected" : "";
            const count = counts.get(key) || 0;
            cells.push(`<button class="calendar-day${outside}${today}${selected}" type="button" data-calendar-day="${key}" title="${key}${count ? ` · ${count} 篇` : ""}">
                <span class="cal-number">${date.getDate()}</span>${count ? `<span class="cal-count">${count}</span>` : ""}
            </button>`);
        }
        el.calendarGrid.innerHTML = cells.join("");
    }

    // ---------- 统计 ----------
    function renderStats() {
        const counts = directFolderCounts();
        const todayKey = dayKeyOfDate(new Date());
        const weekStart = new Date();
        weekStart.setDate(weekStart.getDate() - 6);
        const weekStartKey = dayKeyOfDate(weekStart);
        let today = 0;
        let week = 0;
        state.memos.forEach((memo) => {
            const key = dayKeyOf(memo.updatedAt);
            if (key === todayKey) today += 1;
            if (key >= weekStartKey) week += 1;
        });
        const map = folderMap();
        const names = [...map.keys()];
        el.statTotal.textContent = String(state.memos.length);
        el.statToday.textContent = String(today);
        el.statWeek.textContent = String(week);
        el.statFolders.textContent = String(names.length);

        const rows = names
            .map((name) => ({ label: folderPathLabel(name), count: subtreeFolderCount(name, counts, map) }))
            .sort((a, b) => b.count - a.count)
            .slice(0, 6);
        const max = Math.max(1, ...rows.map((row) => row.count));
        el.folderChart.innerHTML = rows.length
            ? rows.map((row) => `<div class="bar-row">
                    <span class="bar-label" title="${escapeHtml(row.label)}">${escapeHtml(row.label)}</span>
                    <div class="bar-track"><div class="bar-fill" style="width:${Math.max(4, Math.round((row.count / max) * 100))}%"></div></div>
                    <span class="bar-value">${row.count}</span>
                </div>`).join("")
            : `<div class="bar-row"><span class="bar-label">还没有分组</span></div>`;
    }

    function renderAll() {
        renderFolders();
        renderFolderFilter();
        renderBoard();
        renderCalendar();
        renderStats();
    }

    async function loadAll() {
        try {
            const [memosJson, foldersJson] = await Promise.all([api("/memos"), api("/memos/folders")]);
            state.memos = Array.isArray(memosJson.memos) ? memosJson.memos : [];
            state.folders = Array.isArray(foldersJson.folders) ? foldersJson.folders : [];
            renderAll();
        } catch (error) {
            if (!handleAuthError(error)) showToast(error.message || "加载备忘录失败", "error");
        }
    }

    function activeMemo() {
        return state.memos.find((memo) => memo.id === state.activeId) || null;
    }

    // ---------- 编辑弹窗 ----------
    function setSaveState(kind, memo = activeMemo()) {
        el.memoSaveState.className = "memo-save-state";
        if (kind === "dirty") {
            el.memoSaveState.textContent = "未保存";
            el.memoSaveState.classList.add("is-dirty");
            return;
        }
        if (kind === "saving") {
            el.memoSaveState.textContent = "保存中…";
            el.memoSaveState.classList.add("is-saving");
            return;
        }
        if (kind === "error") {
            el.memoSaveState.textContent = "保存失败";
            el.memoSaveState.classList.add("is-error");
            return;
        }
        el.memoSaveState.textContent = memo ? `已保存 ${formatClock(memo.updatedAt)}` : "已保存";
    }

    function updateEditorMeta() {
        const memo = activeMemo();
        if (!memo) {
            el.memoMeta.innerHTML = "";
            return;
        }
        // PDF 没有字数可说，改成文件名与大小
        const sizeItem = isPdfMemo(memo)
            ? `<span>${escapeHtml(memo.fileName || "未命名 PDF")} · ${formatBytes(memo.fileSize)}</span>`
            : `<span>${wordCountOf(memo)} 字</span>`;
        el.memoMeta.innerHTML = `
            <span>创建于 ${escapeHtml(memo.createdAt || "—")}</span>
            <span>更新于 ${escapeHtml(memo.updatedAt || "—")}</span>
            ${sizeItem}
        `;
    }

    // ---------- md-editor-v3 挂载（库自带分屏预览、工具栏与快捷键） ----------
    // 库把预览 HTML 的生成挂在一份全局配置的 renderDelay 后面（默认 500ms），本意是给
    // 连续打字防抖。但整篇换文档也走这条路，于是切到哪篇都要先把上一篇的正文在屏幕上
    // 空挂半秒（实测 32 帧 / 510ms，与文档大小、编辑/分屏/预览都无关）。
    // 这个值只能经库导出的 config() 改——它是模块级配置，传组件属性无效。
    const PREVIEW_RENDER_DELAY = 500;
    const mdEditor = {
        app: null,
        content: null,
        instance: null,
        onChange: null,
        themeBound: false,
        lib: null,
        mountIfNeeded() {
            if (this.app) return true;
            const bundle = window.GitStatusMdEditor;
            const host = el.memoMdContainer;
            if (!bundle || !bundle.Vue || !bundle.MdEditorV3 || !host) return false;
            const { Vue, MdEditorV3 } = bundle;
            this.lib = MdEditorV3;
            const content = Vue.ref("");
            // 编辑器配色跟随全站主题：库的 .md-editor-dark 里已经带全套深色预览样式（github-theme 的
            // --md-theme-* 变量）与深色代码高亮样式表，所以只需要把 theme 这一个 prop 翻成 dark，
            // previewTheme / codeTheme 保持 github 即可整体变深，不必换主题名。
            const editorTheme = Vue.ref(document.documentElement.dataset.theme === "dark" ? "dark" : "light");
            if (!this.themeBound) {
                this.themeBound = true;
                window.addEventListener("gitstatus:themechange", (event) => {
                    editorTheme.value = event.detail && event.detail.theme === "dark" ? "dark" : "light";
                });
            }
            const self = this;
            const setInstance = (instance) => {
                self.instance = instance;
            };
            // 0 是自定义工具栏（分割线）的插入位，1 是全屏；右侧留目录开关与全屏，
            // 不放库自带的 preview 按钮——它只有两态，会和头部「编辑/分屏/预览」失同步
            const toolbars = [
                "bold", "underline", "italic", "strikeThrough", "-",
                "title", "sub", "sup", "quote", "unorderedList", "orderedList", "task", "-",
                "codeRow", "code", "link", "image", "table", 0, "-",
                "revoke", "next", "=", 1, "-", "catalog"
            ];
            // 自定义「分割线」按钮（与之前工具栏保持一致）
            const hrToolbar = Vue.h(MdEditorV3.NormalToolbar, {
                title: "分割线",
                onClick: () => {
                    const instance = mdEditor.instance;
                    if (instance) instance.insert(() => ({ targetValue: "\n---\n" }));
                }
            }, () => Vue.h("span", { style: "font-size:15px;line-height:1;display:inline-flex;align-items:center;transform:translateY(-1px);" }, "—"));
            // 自定义「全屏」按钮：挂在右侧，预览态那排按钮被禁也轮不到它（同目录开关一样放行）
            const fullscreenToolbar = Vue.h(MdEditorV3.NormalToolbar, {
                title: "全屏 / 复原（Ctrl+Shift+F）",
                onClick: () => toggleEditorFullscreen()
            }, () => Vue.h("svg", {
                class: "md-editor-icon",
                width: 16,
                height: 16,
                viewBox: "0 0 24 24",
                fill: "none",
                stroke: "currentColor",
                "stroke-width": 2,
                "stroke-linecap": "round",
                "stroke-linejoin": "round",
                "aria-hidden": "true"
            }, [
                Vue.h("path", { d: "M4 9V4h5" }),
                Vue.h("path", { d: "M20 9V4h-5" }),
                Vue.h("path", { d: "M4 15v5h5" }),
                Vue.h("path", { d: "M20 15v5h-5" })
            ]));
            const app = Vue.createApp({
                setup() {
                    return () => Vue.h(MdEditorV3.MdEditor, {
                        ref: setInstance,
                        modelValue: content.value,
                        "onUpdate:modelValue": (value) => {
                            if (content.value === value) return;
                            content.value = value;
                            if (self.onChange) self.onChange(value);
                        },
                        theme: editorTheme.value,
                        previewTheme: "github",
                        codeTheme: "github",
                        language: "zh-CN",
                        toolbars,
                        defToolbars: [hrToolbar, fullscreenToolbar],
                        onSave: () => void saveNow(),
                        onUploadImg: (files, callback) => {
                            Promise.all((files || []).map((file) => new Promise((resolve) => {
                                if (!file || file.size > 200 * 1024) {
                                    resolve("");
                                    return;
                                }
                                const reader = new FileReader();
                                reader.onload = () => resolve(String(reader.result || ""));
                                reader.readAsDataURL(file);
                            }))).then((urls) => callback(urls.filter(Boolean)));
                        }
                    });
                }
            });
            app.mount(host);
            this.app = app;
            this.content = content;
            return true;
        },
        // 三视图：edit（仅编辑）/ split（分屏）/ preview（仅预览）
        applyViewMode(mode) {
            const view = ["edit", "split", "preview"].includes(mode) ? mode : "split";
            state.viewMode = view;
            // 视图态挂到容器上，样式表据此把工具栏左侧的排版按钮置灰
            el.memoMdContainer.dataset.viewMode = view;
            el.modeButtons.forEach((button) => {
                button.classList.toggle("is-active", button.dataset.memoMode === view);
            });
            const instance = this.instance;
            if (!instance) return;
            try {
                instance.togglePreview(view !== "edit");
                instance.togglePreviewOnly(view === "preview");
            } catch {
                /* 库未就绪时忽略，挂载完成后 openEditor 会再次应用 */
            }
            // 预览态编辑区只是被压成 0 宽、实例还在，焦点留在里面就会"看不见光标"继续吃键盘
            if (view === "preview") {
                el.memoMdContainer.querySelectorAll(".cm-content").forEach((node) => node.blur());
            }
            // 查找的目标栏跟着视图模式换（源码 ↔ 预览文字），开着就得重算
            if (docFind.open) scheduleFindRefresh(true);
        },
        setValue(value) {
            if (this.content) this.content.value = String(value ?? "");
        },
        // 预览防抖时长是模块级全局配置，只能通过库导出的 config() 深合并
        setRenderDelay(delay) {
            const config = this.lib?.config;
            if (typeof config !== "function") return false;
            config({ editorConfig: { renderDelay: delay } });
            return true;
        },
        // 整篇换正文（打开某篇、导入文件）：这一次让预览立刻重算，别把上一篇继续留在屏幕上；
        // 等这一轮调度跑完再恢复防抖，连续打字时不必每敲一个字重排整篇预览
        replaceContent(value) {
            if (!this.content) return;
            if (!this.setRenderDelay(0)) {
                this.setValue(value);
                return;
            }
            this.setValue(value);
            window.setTimeout(() => this.setRenderDelay(PREVIEW_RENDER_DELAY), 0);
        },
        getValue() {
            return this.content ? String(this.content.value ?? "") : "";
        },
        focus() {
            const node = el.memoMdContainer?.querySelector(".cm-content");
            if (node) node.focus();
        }
    };

    function openEditor(memoId, viewMode = "preview") {
        const memo = state.memos.find((item) => item.id === memoId);
        if (!memo) return;
        state.activeId = memo.id;
        state.dirty = false;
        el.memoTitle.value = memo.title || "";
        updateEditorMeta();
        setSaveState("saved", memo);
        // 从面板重新打开时回到窗口态；在编辑器里翻上下篇保持当前全屏态
        if (!el.editorLayer.classList.contains("is-open")) {
            state.editorFullscreen = false;
            state.editorRestoreMode = "";
            el.editorLayer.classList.remove("is-fullscreen");
        }
        // PDF 备忘录走只读查看器：不挂载编辑器，也不套用视图模式与正文字体字号
        const isPdf = isPdfMemo(memo);
        el.editorDialog.classList.toggle("is-pdf", isPdf);
        // 大文档先让正文退出排版，弹窗外壳与头部这一帧就能出现，
        // 免得几万节点的排版把整扇弹窗按在后面，看着像点了没反应
        const deferBody = !isPdf && (memo.content || "").length > DEFER_LAYOUT_BYTES;
        el.memoMdContainer.classList.toggle("is-deferred", deferBody);
        if (isPdf) {
            void showPdfViewer(memo);
        } else {
            if (!mdEditor.mountIfNeeded()) {
                showToast("Markdown 编辑器资源加载失败", "error");
                return;
            }
            mdEditor.replaceContent(memo.content || "");
            applyEditorFont();
            applyEditorFontSize();
            // 视图模式要在正文放开排版之前定下来：先按上一个模式排一遍再切过去，
            // 几万节点的预览就白排了两次
            mdEditor.applyViewMode(viewMode);
        }
        // 换了一篇：PDF 没有可搜的正文就关掉查找条，Markdown 则让命中跟着新正文重算
        if (isPdf) closeFind();
        else scheduleFindRefresh(true);
        syncEditorChrome();
        updateEditorNavState();
        el.editorLayer.classList.add("is-open");
        el.editorLayer.setAttribute("aria-hidden", "false");
        document.body.style.overflow = "hidden";
        if (isPdf) return;
        // 首次挂载那一下实例可能还没就绪，这里补一次；模式没变时这次调用不会触发重排
        window.setTimeout(() => mdEditor.applyViewMode(viewMode), 30);
        if (!deferBody) return;
        window.requestAnimationFrame(() => {
            el.memoMdContainer.classList.remove("is-deferred");
        });
    }

    async function closeEditor() {
        const memo = activeMemo();
        // PDF 备忘录没有正文，别让编辑器的空内容回写
        if (memo && !isPdfMemo(memo)) memo.content = mdEditor.getValue();
        closeFind();
        el.memoShortcutsPanel.classList.add("hidden");
        el.memoShortcutsPanel.setAttribute("aria-hidden", "true");
        el.editorLayer.classList.remove("is-open");
        el.editorLayer.setAttribute("aria-hidden", "true");
        el.memoMdContainer.classList.remove("is-deferred");
        document.body.style.overflow = "";
        // 弹窗先收起来，再等在途的保存落盘：一次网络往返不该挡在关闭前面。
        // 这里不能先把 activeId 清掉，saveNow 还要靠它取到这篇备忘录。
        await flushPendingSave();
        state.activeId = null;
        state.dirty = false;
        renderAll();
    }

    // ---------- PDF 备忘录的只读查看器 ----------

    // 只留最近打开的那一篇：blob 可能几十 MB，换篇就释放上一次的。
    // 读取接口带 private, max-age=3600，翻回来会命中浏览器缓存，不必回源
    const pdfCache = { id: 0, url: "", task: null };

    function releasePdfCache() {
        if (pdfCache.url) URL.revokeObjectURL(pdfCache.url);
        pdfCache.id = 0;
        pdfCache.url = "";
        pdfCache.task = null;
    }

    // iframe 没法带 Authorization，所以沿用待办附件的做法：带 Token 取回字节再转 objectURL。
    // 后端本来就回 Content-Type: application/pdf，直接复用这份 blob，
    // 几百 MB 的书不再额外拷一倍内存（只有类型对不上时才兜底重包一层）
    async function fetchPdfBlobUrl(memo) {
        const response = await Auth.apiFetch(`/memos/files/${memo.id}`);
        if (!response.ok) throw new Error("PDF 读取失败");
        const blob = await response.blob();
        return URL.createObjectURL(blob.type === "application/pdf" ? blob : new Blob([blob], { type: "application/pdf" }));
    }

    // 取回并缓存这篇的 objectURL；等字节的期间翻去了别篇，这份就没人要了，就地收回
    async function loadPdfBlobUrl(memo) {
        if (pdfCache.id === memo.id && pdfCache.url) return pdfCache.url;
        if (pdfCache.id === memo.id && pdfCache.task) return pdfCache.task;
        releasePdfCache();
        pdfCache.id = memo.id;
        const task = fetchPdfBlobUrl(memo);
        pdfCache.task = task;
        let url;
        try {
            url = await task;
        } catch (error) {
            if (pdfCache.task === task) pdfCache.task = null;
            throw error;
        }
        if (pdfCache.task !== task) {
            URL.revokeObjectURL(url);
            return "";
        }
        pdfCache.task = null;
        pdfCache.url = url;
        return url;
    }

    async function showPdfViewer(memo) {
        el.memoPdfFrame.src = "about:blank";
        if (!memo.fileUrl) {
            el.memoPdfHint.textContent = "这篇备忘录没有可显示的 PDF 文件";
            return;
        }
        el.memoPdfHint.textContent = "正在载入 PDF…";
        try {
            const url = await loadPdfBlobUrl(memo);
            // 取回字节期间可能已经翻到别篇或关掉了弹窗，别让过期结果盖上去
            if (!url) return;
            if (state.activeId !== memo.id || !el.editorLayer.classList.contains("is-open")) return;
            el.memoPdfFrame.src = url;
            el.memoPdfHint.textContent = "";
        } catch (error) {
            if (handleAuthError(error)) return;
            if (state.activeId !== memo.id) return;
            el.memoPdfHint.textContent = error.message || "PDF 载入失败";
        }
    }

    // ---------- 编辑器内的上下篇、全屏与正文字体字号 ----------

    // 上下篇的顺序：当前筛选与排序下的全量备忘录（不分组），
    // 这样无论从分区、列表还是左侧分组树打开，都能在同一个序列里前后翻
    function editorNavList() {
        return filteredMemos({ ignoreFolder: true });
    }

    function updateEditorNavState() {
        const list = editorNavList();
        const index = list.findIndex((item) => item.id === state.activeId);
        el.memoPrevBtn.disabled = index <= 0;
        el.memoNextBtn.disabled = index < 0 || index >= list.length - 1;
    }

    // 翻上下篇：先把当前这篇的改动落盘，再按当前视图模式打开相邻那篇
    async function stepEditorMemo(delta) {
        if (!el.editorLayer.classList.contains("is-open")) return;
        const list = editorNavList();
        const index = list.findIndex((item) => item.id === state.activeId);
        const target = index < 0 ? null : list[index + delta];
        if (!target) return;
        const current = activeMemo();
        if (current && !isPdfMemo(current)) current.content = mdEditor.getValue();
        await flushPendingSave();
        openEditor(target.id, state.viewMode);
    }

    function syncEditorChrome() {
        const full = state.editorFullscreen;
        // 按钮里是 svg 图标，只能改提示与状态类，不能写 textContent
        el.memoFullscreenBtn.title = full ? "退出全屏（Ctrl+Shift+F）" : "全屏预览（Ctrl+Shift+F）";
        el.memoFullscreenBtn.setAttribute("aria-label", full ? "退出全屏" : "全屏");
        el.memoFullscreenBtn.classList.toggle("is-active", full);
    }

    function toggleEditorFullscreen() {
        if (!el.editorLayer.classList.contains("is-open")) return;
        // PDF 查看器没有三视图，全屏只是把弹窗铺满，进出都不碰编辑器模式
        const isPdf = isPdfMemo(activeMemo());
        if (state.editorFullscreen) {
            const restore = state.editorRestoreMode || "split";
            state.editorFullscreen = false;
            state.editorRestoreMode = "";
            el.editorLayer.classList.remove("is-fullscreen");
            syncEditorChrome();
            if (!isPdf) mdEditor.applyViewMode(restore);
            return;
        }
        // 进全屏固定切到预览，退出时原样回到进来前那个模式
        state.editorRestoreMode = isPdf ? "" : state.viewMode;
        state.editorFullscreen = true;
        el.editorLayer.classList.add("is-fullscreen");
        syncEditorChrome();
        if (!isPdf) mdEditor.applyViewMode("preview");
    }

    function editorFontDef(value) {
        return EDITOR_FONTS.find((item) => item.value === value) || EDITOR_FONTS[0];
    }

    // 下拉选项由 EDITOR_FONTS 生成，标签与字族只维护一处；每个选项按自己的字族渲染，
    // 展开列表时就能直接看出差别（不渲染 option 字体的浏览器只退回默认显示）
    function renderEditorFontOptions() {
        el.memoFontSelect.replaceChildren(...EDITOR_FONTS.map((font) => {
            const option = new Option(font.label, font.value);
            if (font.stack) option.style.fontFamily = font.stack;
            return option;
        }));
    }

    // 字族写进弹窗根节点，编辑区、预览区和下拉框自身都能取到；
    // 选「系统默认」时摘掉 data-memo-font，样式表里的覆盖规则整体失效
    function applyEditorFont() {
        const font = editorFontDef(state.editorFont);
        if (font.stack) {
            el.editorDialog.dataset.memoFont = font.value;
            el.editorDialog.style.setProperty("--memo-editor-font", font.stack);
        } else {
            delete el.editorDialog.dataset.memoFont;
            el.editorDialog.style.removeProperty("--memo-editor-font");
        }
        el.memoFontSelect.value = font.value;
    }

    function setEditorFont(value) {
        if (value === state.editorFont || !EDITOR_FONTS.some((item) => item.value === value)) return;
        state.editorFont = value;
        applyEditorFont();
        try {
            localStorage.setItem(EDITOR_FONT_KEY, value);
        } catch {
            /* localStorage 不可用时只保留当前会话 */
        }
    }

    function restoreEditorFont() {
        try {
            const saved = localStorage.getItem(EDITOR_FONT_KEY);
            if (EDITOR_FONTS.some((item) => item.value === saved)) state.editorFont = saved;
        } catch {
            /* localStorage 不可用时用系统默认 */
        }
        applyEditorFont();
    }

    // 字号下拉：默认档 + 预设档位 + 一个只用于显示的「自定义」项
    function renderEditorFontSizeOptions() {
        el.memoFontSizeSelect.replaceChildren(
            new Option("默认", "default"),
            ...EDITOR_FONT_SIZE_PRESETS.map((size) => new Option(`${size}`, String(size))),
            new Option("自定义", "custom")
        );
    }

    // 空值表示「不覆盖」，其余数字一律夹到 12-40；填了非数字当作不覆盖
    function clampEditorFontSize(value) {
        if (value === "" || value === null || value === undefined) return 0;
        const size = Math.round(Number(value));
        if (!Number.isFinite(size)) return 0;
        return Math.min(EDITOR_FONT_SIZE_MAX, Math.max(EDITOR_FONT_SIZE_MIN, size));
    }

    // 字号同样写在弹窗根节点：0（默认）时摘掉 data-memo-font-size，
    // 样式表里那一组覆盖规则整体失效，正文回到库自带字号。
    // keepInput 用于敲键过程中：只让样式生效，不回写输入框，否则打到一半被夹紧值盖掉
    function applyEditorFontSize(keepInput = false) {
        const size = state.editorFontSize;
        if (size) {
            el.editorDialog.dataset.memoFontSize = String(size);
            el.editorDialog.style.setProperty("--memo-editor-font-size", `${size}px`);
        } else {
            delete el.editorDialog.dataset.memoFontSize;
            el.editorDialog.style.removeProperty("--memo-editor-font-size");
        }
        const shown = size || EDITOR_FONT_SIZE_DEFAULT;
        if (!keepInput) el.memoFontSizeInput.value = String(shown);
        el.memoFontSizeSelect.value = size && EDITOR_FONT_SIZE_PRESETS.includes(size) ? String(size) : size ? "custom" : "default";
    }

    function setEditorFontSize(value, keepInput = false) {
        if (value === "custom") return; // 「自定义」只是手填之后的显示位，不参与应用
        const size = value === "default" ? 0 : clampEditorFontSize(value);
        if (size === state.editorFontSize) {
            applyEditorFontSize(keepInput); // 越界被夹紧时，把输入框拉回真正生效的值
            return;
        }
        state.editorFontSize = size;
        applyEditorFontSize(keepInput);
        try {
            localStorage.setItem(EDITOR_FONT_SIZE_KEY, size ? String(size) : "");
        } catch {
            /* localStorage 不可用时只保留当前会话 */
        }
    }

    function restoreEditorFontSize() {
        try {
            const saved = clampEditorFontSize(localStorage.getItem(EDITOR_FONT_SIZE_KEY));
            if (saved) state.editorFontSize = saved;
        } catch {
            /* localStorage 不可用时用库默认字号 */
        }
        applyEditorFontSize();
    }

    // ---------- 文档内查找（Ctrl+F，照 VSCode 的查找框） ----------

    // 查找有两个目标。编辑与分屏态查的是正文源码：CodeMirror 只把可见行渲染成 DOM，
    // 所以命中与计数一律按整篇源码算，高亮只落在已经渲染出来的那些行上（库自带搜索也是这样）。
    // 纯预览态对不上源码 —— 渲染会吃掉标记符，"## 标题"在预览里只剩"标题" ——
    // 于是改成直接扫预览的文字节点，计数与跳转都以看到的文字为准。
    const docFind = {
        open: false,
        query: "",
        caseSensitive: false,
        wholeWord: false,
        regexp: false,
        items: [], // {start, end}：editor 目标是源码偏移，preview 目标是摊平后的文字偏移
        index: -1,
        invalid: false,
        flat: null, // preview 目标的摊平结果 {text, segs}
        raf: 0,
        timer: 0,
    };
    const FIND_MAX_MATCHES = 2000; // 命中上限：整篇计数够用即可，不让一次敲键扫到脱手
    const FIND_MAX_PAINT = 800; // 一次最多铺多少个 Range，虚拟化后实际远小于这个数
    const FIND_GROUP = "memo-find";
    const FIND_GROUP_ACTIVE = "memo-find-active";

    // 高亮走 CSS Highlight API：只叠一层绘制，不改正文 DOM，编辑器重渲染与虚拟滚动都不受影响
    function findPaintReady() {
        return typeof Highlight === "function" && !!(window.CSS && window.CSS.highlights);
    }

    // 库把 CodeMirror 实例通过 getEditorView() 暴露出来了，拿不到就退回按 DOM 找
    function editorView() {
        const instance = mdEditor.instance;
        if (!instance || typeof instance.getEditorView !== "function") return null;
        try {
            return instance.getEditorView() || null;
        } catch {
            return null;
        }
    }

    // 计数与跳转都以 CodeMirror 自己的文档为准，避免和 Vue 那侧的值差一拍
    function editorText() {
        const view = editorView();
        if (view) {
            try {
                return String(view.state.doc.toString());
            } catch {
                /* 正文刚被替换，取不到就退回组件里的值 */
            }
        }
        return mdEditor.getValue();
    }

    function findTarget() {
        if (state.viewMode === "preview" || !editorView()) return "preview";
        return "editor";
    }

    // 三个开关合成一个正则。非正则模式先转义字面量；全词用 Unicode 单词边界包住，
    // 中日韩也算词字符，所以开着全词搜"文件"不会命中"文件系统"，与 VSCode 一致
    function findMatcher() {
        if (!docFind.query) return null;
        let source = docFind.query;
        if (!docFind.regexp) {
            source = docFind.query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
            if (docFind.wholeWord) source = `(?<![\\p{L}\\p{N}_])${source}(?![\\p{L}\\p{N}_])`;
        }
        try {
            return { re: new RegExp(source, "gu" + (docFind.caseSensitive ? "" : "i")) };
        } catch {
            return { error: true };
        }
    }

    function findOffsets(text, re) {
        const items = [];
        if (!re || !text) return items;
        re.lastIndex = 0;
        let match;
        while ((match = re.exec(text)) !== null) {
            const length = match[0].length;
            if (!length) {
                re.lastIndex += 1; // 空匹配（比如 a*）会原地打转，手动让开一格
                continue;
            }
            items.push({ start: match.index, end: match.index + length });
            if (items.length >= FIND_MAX_MATCHES) break;
        }
        return items;
    }

    // 把一棵子树的可见文字摊平成一条字符串，同时记住每段落在哪个节点的哪个区间，
    // 按字符串找到的偏移就能还原成跨节点的 Range
    function flattenText(root) {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        const segs = [];
        let text = "";
        let node;
        while ((node = walker.nextNode())) {
            const value = node.nodeValue;
            if (!value) continue;
            segs.push({ node, start: text.length, end: text.length + value.length });
            text += value;
        }
        return { text, segs };
    }

    function textRange(flat, start, end) {
        let from = null;
        let to = null;
        for (const seg of flat.segs) {
            if (!from && start >= seg.start && start < seg.end) from = seg;
            if (end > seg.start && end <= seg.end) to = seg;
        }
        if (!from || !to) return null;
        try {
            const range = document.createRange();
            range.setStart(from.node, start - from.start);
            range.setEnd(to.node, end - to.start);
            return range;
        } catch {
            return null;
        }
    }

    function findRoots() {
        const box = el.memoMdContainer;
        return {
            editor: box.querySelector(".cm-content"),
            preview: box.querySelector(".md-editor-preview")
        };
    }

    // 只负责"画"：扫当前渲染出来的文字，与计数各算各的
    function scanDomRanges(root, re) {
        if (!root) return [];
        const flat = flattenText(root);
        const ranges = [];
        for (const item of findOffsets(flat.text, re)) {
            const range = textRange(flat, item.start, item.end);
            if (range) ranges.push(range);
            if (ranges.length >= FIND_MAX_PAINT) break;
        }
        return ranges;
    }

    function clearFindPaint() {
        if (!findPaintReady()) return;
        window.CSS.highlights.delete(FIND_GROUP);
        window.CSS.highlights.delete(FIND_GROUP_ACTIVE);
    }

    function setFindPaint(ranges, activeRange) {
        if (!findPaintReady()) return;
        const all = new Highlight();
        for (const range of ranges) all.add(range);
        window.CSS.highlights.set(FIND_GROUP, all);
        if (activeRange) {
            window.CSS.highlights.set(FIND_GROUP_ACTIVE, new Highlight(activeRange));
        } else {
            window.CSS.highlights.delete(FIND_GROUP_ACTIVE);
        }
    }

    function paintFind() {
        const matcher = docFind.open ? findMatcher() : null;
        if (!matcher || matcher.error || !docFind.items.length) {
            clearFindPaint();
            return;
        }
        const roots = findRoots();
        if (findTarget() === "preview") {
            // 命中表是编辑器态算出来的源码偏移，对不上预览 DOM，等下一次重建再说
            if (!docFind.flat) {
                clearFindPaint();
                return;
            }
            const ranges = [];
            let active = null;
            docFind.items.forEach((item, position) => {
                const range = textRange(docFind.flat, item.start, item.end);
                if (!range) return;
                if (position === docFind.index) active = range;
                if (ranges.length < FIND_MAX_PAINT) ranges.push(range);
            });
            setFindPaint(ranges, active);
            return;
        }
        // 编辑与分屏：当前项由 CodeMirror 的原生选区来强调，这里只铺其余命中
        const ranges = scanDomRanges(roots.editor, matcher.re);
        if (state.viewMode === "split") ranges.push(...scanDomRanges(roots.preview, matcher.re));
        setFindPaint(ranges, null);
    }

    function updateFindStatus() {
        el.memoFindBar.classList.toggle("is-invalid", docFind.invalid);
        el.memoFindCount.classList.toggle(
            "is-none",
            !docFind.invalid && !!docFind.query && !docFind.items.length
        );
        [
            [el.memoFindCaseBtn, docFind.caseSensitive],
            [el.memoFindWordBtn, docFind.wholeWord],
            [el.memoFindRegexBtn, docFind.regexp]
        ].forEach(([button, on]) => {
            button.classList.toggle("is-on", on);
            button.setAttribute("aria-pressed", on ? "true" : "false");
        });
        if (docFind.invalid) {
            el.memoFindCount.textContent = "正则无效";
            return;
        }
        if (!docFind.query) {
            el.memoFindCount.textContent = "";
            return;
        }
        if (!docFind.items.length) {
            el.memoFindCount.textContent = "无结果";
            return;
        }
        // 还没落到具体某一处（刚打开、刚换词）就只报总数，别写成 0 / N
        el.memoFindCount.textContent = docFind.index < 0
            ? `${docFind.items.length} 项`
            : `${docFind.index + 1} / ${docFind.items.length}`;
    }

    function rebuildFind() {
        const matcher = findMatcher();
        docFind.invalid = !!matcher && matcher.error === true;
        docFind.flat = null;
        docFind.items = [];
        if (!matcher || matcher.error) return;
        if (findTarget() === "editor") {
            docFind.items = findOffsets(editorText(), matcher.re);
            return;
        }
        const root = findRoots().preview;
        if (!root) return;
        docFind.flat = flattenText(root);
        docFind.items = findOffsets(docFind.flat.text, matcher.re);
    }

    // jump：换了关键词、换了匹配方式、换了目标栏都从第一处重新开始；
    // 否则只把越界的当前项夹回来，滚动重画不该跳走光标
    function refreshFind(jump) {
        rebuildFind();
        const total = docFind.items.length;
        if (jump) docFind.index = total ? 0 : -1;
        else if (docFind.index >= total) docFind.index = total - 1;
        if (jump && total) {
            jumpFind(docFind.index);
            return;
        }
        paintFind();
        updateFindStatus();
    }

    function jumpFind(index) {
        const total = docFind.items.length;
        if (!total) return;
        docFind.index = ((index % total) + total) % total;
        const item = docFind.items[docFind.index];
        if (findTarget() === "editor") {
            const view = editorView();
            // 选中与滚动都交给 CodeMirror：跨行、折叠、虚拟化归它管，偏移越界就这一次不跳
            if (view) {
                try {
                    view.dispatch({ selection: { anchor: item.start, head: item.end }, scrollIntoView: true });
                } catch {
                    /* 忽略：正文刚被改过，偏移可能已经越界 */
                }
            }
        } else if (docFind.flat) {
            const range = textRange(docFind.flat, item.start, item.end);
            if (range) {
                // 没有 Highlight API 的浏览器退一步，用原生选区充当当前项的强调
                if (!findPaintReady()) {
                    const selection = window.getSelection();
                    if (selection) {
                        selection.removeAllRanges();
                        selection.addRange(range);
                    }
                }
                const target = range.startContainer.parentElement;
                if (target) target.scrollIntoView({ block: "center" });
            }
        }
        paintFind();
        updateFindStatus();
    }

    function stepFind(delta) {
        if (!docFind.items.length) {
            refreshFind(true);
            return;
        }
        const total = docFind.items.length;
        jumpFind(docFind.index < 0 ? (delta > 0 ? 0 : total - 1) : docFind.index + delta);
    }

    // 查找条要压在正文上方那排工具栏之下。工具栏多高由库决定、还跟着字号变，
    // 所以每次打开现场量一次，量不到就贴着正文顶部
    function syncFindOffset() {
        const box = el.memoMdContainer.getBoundingClientRect();
        const toolbar = el.memoMdContainer.querySelector(".md-editor-toolbar-wrapper")
            || el.memoMdContainer.querySelector(".md-editor-toolbar");
        const top = toolbar ? Math.round(toolbar.getBoundingClientRect().bottom - box.top) + 8 : 10;
        el.memoFindBar.style.setProperty("--memo-find-top", `${top}px`);
    }

    function openFind() {
        if (!el.editorLayer.classList.contains("is-open") || isPdfMemo(activeMemo())) return;
        docFind.open = true;
        syncFindOffset();
        el.memoFindBar.classList.add("is-open");
        el.memoFindInput.focus();
        // 上次的词整段选中，再按一次 Ctrl+F 直接打字就能换词，与 VSCode 一样
        el.memoFindInput.select();
        refreshFind(!!docFind.query);
    }

    function closeFind() {
        docFind.open = false;
        window.clearTimeout(docFind.timer);
        docFind.timer = 0;
        el.memoFindBar.classList.remove("is-open");
        clearFindPaint();
        const selection = window.getSelection();
        // 预览态在正文里留下的选区收掉，免得关掉查找还挂着一段高亮
        if (selection && el.memoMdContainer.contains(selection.anchorNode)) selection.removeAllRanges();
        updateFindStatus();
    }

    function toggleFindFlag(key) {
        docFind[key] = !docFind[key];
        refreshFind(true);
    }

    // 正文改动、换篇、切视图都会让命中与 DOM 一起变，节流一次再重算
    function scheduleFindRefresh(jump) {
        if (!docFind.open) return;
        window.clearTimeout(docFind.timer);
        docFind.timer = window.setTimeout(() => {
            docFind.timer = 0;
            refreshFind(jump);
        }, 180);
    }

    // 编辑器只渲染可见行，滚动后要跟着重画；预览态整篇都在 DOM 里，滚动不影响命中
    function scheduleFindPaint() {
        if (!docFind.open || docFind.raf) return;
        docFind.raf = window.requestAnimationFrame(() => {
            docFind.raf = 0;
            if (docFind.open && findTarget() === "editor") paintFind();
        });
    }

    function bindFindEvents() {
        el.memoFindBtn.addEventListener("click", () => (docFind.open ? closeFind() : openFind()));
        el.memoFindCloseBtn.addEventListener("click", closeFind);
        el.memoFindPrevBtn.addEventListener("click", () => stepFind(-1));
        el.memoFindNextBtn.addEventListener("click", () => stepFind(1));
        el.memoFindCaseBtn.addEventListener("click", () => toggleFindFlag("caseSensitive"));
        el.memoFindWordBtn.addEventListener("click", () => toggleFindFlag("wholeWord"));
        el.memoFindRegexBtn.addEventListener("click", () => toggleFindFlag("regexp"));
        el.memoFindInput.addEventListener("input", () => {
            docFind.query = el.memoFindInput.value;
            refreshFind(true);
        });
        el.memoFindInput.addEventListener("keydown", (event) => {
            if (event.key === "Enter") {
                event.preventDefault();
                stepFind(event.shiftKey ? -1 : 1);
                return;
            }
            if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                closeFind();
            }
        });
        // 滚动不冒泡，用捕获在容器上把两栏的滚动一起接住
        el.memoMdContainer.addEventListener("scroll", () => scheduleFindPaint(), true);
    }

    // 切到指定视图：鼠标点按钮与键盘直切走同一条路
    function setViewMode(mode) {
        if (!VIEW_MODE_LABELS[mode] || isPdfMemo(activeMemo())) return; // PDF 只读，没有三视图
        if (state.viewMode === mode) return;
        mdEditor.applyViewMode(mode);
        // 全屏里手动换过模式，退出全屏就该停在这个模式，而不是回到进全屏之前
        if (state.editorFullscreen) state.editorRestoreMode = mode;
    }

    // Alt + V：编辑 → 分屏 → 预览 轮换
    function cycleViewMode() {
        setViewMode(VIEW_MODES[(VIEW_MODES.indexOf(state.viewMode) + 1) % VIEW_MODES.length]);
    }

    async function refreshFolders() {
        try {
            const json = await api("/memos/folders");
            state.folders = Array.isArray(json.folders) ? json.folders : [];
        } catch {
            /* 分组列表刷新失败时保留旧数据，不阻塞编辑 */
        }
    }

    async function saveNow() {
        if (state.saving) {
            state.pendingSave = true;
            return;
        }
        const memo = activeMemo();
        if (!memo || !state.dirty) return;
        window.clearTimeout(state.saveTimer);
        state.saveTimer = 0;
        state.saving = true;
        state.pendingSave = false;
        setSaveState("saving");
        try {
            const json = await api(`/memos/${memo.id}`, {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    title: memo.title.trim() || "未命名备忘录",
                    content: memo.content,
                    folder: folderOf(memo)
                })
            });
            const updated = json.memo || {};
            // 用户正在标题输入框中打字时不要回写，避免光标跳到末尾
            const titleFocused = document.activeElement === el.memoTitle;
            memo.title = updated.title ?? memo.title;
            memo.content = updated.content ?? memo.content;
            memo.folder = updated.folder ?? memo.folder;
            memo.updatedAt = updated.updatedAt || memo.updatedAt;
            memo.createdAt = updated.createdAt || memo.createdAt;
            // 关闭时不再阻塞等待，这篇可能已经被切走了；只在它仍是当前篇时回写弹窗
            if (state.activeId === memo.id) {
                if (!titleFocused) el.memoTitle.value = memo.title;
                updateEditorMeta();
                setSaveState("saved", memo);
                state.dirty = false;
            }
            // 分组列表只是侧栏的展示数据，不必让关闭时的等待多压一个来回
            void refreshFolders();
        } catch (error) {
            if (!handleAuthError(error)) {
                setSaveState("error");
                showToast(error.message || "保存备忘录失败", "error");
            }
        } finally {
            state.saving = false;
            if (state.pendingSave) {
                state.pendingSave = false;
                if (state.dirty) state.saveTimer = window.setTimeout(() => void saveNow(), 200);
            }
        }
    }

    // 关闭前等待在途保存完成，避免最后一次输入丢失
    async function flushPendingSave() {
        for (let i = 0; i < 30; i += 1) {
            if (state.dirty) await saveNow();
            if (!state.saving) return;
            await new Promise((resolve) => window.setTimeout(resolve, 120));
        }
    }

    function scheduleSave() {
        window.clearTimeout(state.saveTimer);
        state.saveTimer = window.setTimeout(() => void saveNow(), SAVE_DELAY);
    }

    function markDirty() {
        state.dirty = true;
        setSaveState("dirty");
        updateEditorMeta();
        scheduleSave();
    }

    // ---------- 新建备忘录：确认弹窗（参考 CreateBlog 的标题 + 发布按钮） ----------
    function openMemoCreateModal(presetFolder = "") {
        const map = folderMap();
        const options = [...map.values()]
            .map((folder) => ({ name: folder.name, label: folderPathLabel(folder.name) }))
            .sort((a, b) => a.label.localeCompare(b.label, "zh-CN"));
        el.memoCreateFolder.innerHTML = [
            `<option value="">未分组</option>`,
            ...options.map((item) => `<option value="${escapeHtml(item.name)}">${escapeHtml(item.label)}</option>`)
        ].join("");
        el.memoCreateFolder.value = presetFolder && map.has(presetFolder) ? presetFolder : "";
        el.memoCreateTitle.value = "";
        el.memoCreatePdfFile.value = "";
        setCreateKind("md");
        el.memoCreateError.textContent = "";
        el.memoCreateError.classList.add("hidden");
        el.memoCreateModal.classList.add("is-open");
        el.memoCreateModal.setAttribute("aria-hidden", "false");
        window.setTimeout(() => el.memoCreateTitle.focus(), 40);
    }

    function closeMemoCreateModal() {
        el.memoCreateModal.classList.remove("is-open");
        el.memoCreateModal.setAttribute("aria-hidden", "true");
    }

    // 新建弹窗的两种类型：Markdown 建空正文，PDF 走文件上传
    function setCreateKind(kind) {
        state.createKind = kind === "pdf" ? "pdf" : "md";
        el.memoCreateKindButtons.forEach((button) => {
            button.classList.toggle("is-active", button.dataset.memoCreateKind === state.createKind);
        });
        el.memoCreatePdfField.classList.toggle("hidden", state.createKind !== "pdf");
        // PDF 允许不填标题（后端取文件名），去掉 required 让表单能提交到我们的校验里
        el.memoCreateTitle.required = state.createKind !== "pdf";
    }

    async function submitPdfMemoCreate() {
        const showError = (message) => {
            el.memoCreateError.textContent = message;
            el.memoCreateError.classList.remove("hidden");
        };
        const file = el.memoCreatePdfFile.files?.[0];
        if (!file) {
            showError("请选择 PDF 文件");
            return;
        }
        if (file.type !== "application/pdf" && !/\.pdf$/i.test(file.name)) {
            showError("只支持 PDF 文件");
            return;
        }
        // 不设单文件大小上限：整本扫描版书籍动辄几百 MB，交给后端边收边写盘
        const title = el.memoCreateTitle.value.trim();
        const formData = new FormData();
        formData.append("file", file);
        if (title) formData.append("title", title);
        formData.append("folder", el.memoCreateFolder.value || "");
        el.memoCreateSubmitBtn.disabled = true;
        const original = el.memoCreateSubmitBtn.textContent;
        el.memoCreateSubmitBtn.textContent = "上传中…";
        try {
            const json = await api("/memos/files", { method: "POST", body: formData });
            const memo = json.memo;
            if (!memo) throw new Error("创建 PDF 备忘录失败");
            state.memos.unshift(memo);
            state.page = 1;
            closeMemoCreateModal();
            await refreshFolders();
            renderAll();
            openEditor(memo.id, "preview");
            showToast("已添加 PDF 备忘录");
        } catch (error) {
            if (!handleAuthError(error)) showError(error.message || "上传 PDF 失败");
        } finally {
            el.memoCreateSubmitBtn.disabled = false;
            el.memoCreateSubmitBtn.textContent = original;
        }
    }

    async function submitMemoCreate(event) {
        event.preventDefault();
        if (state.createKind === "pdf") {
            await submitPdfMemoCreate();
            return;
        }
        const title = el.memoCreateTitle.value.trim();
        if (!title) {
            el.memoCreateError.textContent = "请输入备忘录标题";
            el.memoCreateError.classList.remove("hidden");
            el.memoCreateTitle.focus();
            return;
        }
        const folder = el.memoCreateFolder.value || "";
        el.memoCreateSubmitBtn.disabled = true;
        const original = el.memoCreateSubmitBtn.textContent;
        el.memoCreateSubmitBtn.textContent = "创建中…";
        try {
            const json = await api("/memos", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ title, content: "", folder })
            });
            const memo = json.memo;
            if (!memo) throw new Error("创建备忘录失败");
            state.memos.unshift(memo);
            state.page = 1;
            closeMemoCreateModal();
            await refreshFolders();
            renderAll();
            openEditor(memo.id, "edit");
            window.setTimeout(() => mdEditor.focus(), 120);
            showToast("已创建备忘录");
        } catch (error) {
            if (!handleAuthError(error)) {
                el.memoCreateError.textContent = error.message || "创建备忘录失败";
                el.memoCreateError.classList.remove("hidden");
            }
        } finally {
            el.memoCreateSubmitBtn.disabled = false;
            el.memoCreateSubmitBtn.textContent = original;
        }
    }

    function askDeleteMemoById(memoId) {
        const memo = state.memos.find((item) => item.id === memoId);
        if (!memo) return;
        askConfirm({
            title: "删除备忘录",
            text: `确定删除「${displayTitle(memo)}」吗？删除后无法恢复。`,
            confirmText: "确定删除",
            onConfirm: async () => {
                await api(`/memos/${memo.id}`, { method: "DELETE" });
                window.clearTimeout(state.saveTimer);
                state.saveTimer = 0;
                state.memos = state.memos.filter((item) => item.id !== memo.id);
                // 删的正是当前缓存的那篇，objectURL 要立刻收回，否则几十 MB 的 blob 一直占着
                if (pdfCache.id === memo.id) releasePdfCache();
                if (state.activeId === memo.id) {
                    state.activeId = null;
                    state.dirty = false;
                    el.memoPdfFrame.src = "about:blank";
                    closeFind();
                    el.memoShortcutsPanel.classList.add("hidden");
                    el.editorLayer.classList.remove("is-open");
                    el.editorLayer.setAttribute("aria-hidden", "true");
                    document.body.style.overflow = "";
                }
                await refreshFolders();
                renderAll();
                showToast("已删除备忘录");
            }
        });
    }

    function askDeleteMemo() {
        const memo = activeMemo();
        if (memo) askDeleteMemoById(memo.id);
    }

    function exportMemo() {
        const memo = activeMemo();
        if (!memo) return;
        // PDF 备忘录的「导出」= 下载原件
        if (isPdfMemo(memo)) {
            void downloadPdfMemo(memo);
            return;
        }
        const safeTitle = displayTitle(memo).replace(/[\\/:*?"<>|]/g, "_");
        const blob = new Blob([memo.content || ""], { type: "text/markdown;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = `${safeTitle}.md`;
        document.body.appendChild(link);
        link.click();
        link.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    // 下载 PDF：查看器已经取回过就直接复用那份 blob（它的 URL 还挂在 iframe 上，不能收回），
    // 没取回过就单独拉一份，下完即弃
    async function downloadPdfMemo(memo) {
        const reuse = pdfCache.id === memo.id && pdfCache.url;
        try {
            const url = reuse ? pdfCache.url : await fetchPdfBlobUrl(memo);
            const link = document.createElement("a");
            link.href = url;
            link.download = memo.fileName || `${displayTitle(memo)}.pdf`;
            document.body.appendChild(link);
            link.click();
            link.remove();
            if (!reuse) window.setTimeout(() => URL.revokeObjectURL(url), 1000);
        } catch (error) {
            if (handleAuthError(error)) return;
            showToast(error.message || "PDF 下载失败", "error");
        }
    }

    // ---------- 分组弹窗 ----------
    function openFolderModal(mode, name = "", presetParent = "") {
        state.folderModalMode = mode === "rename" ? "rename" : "create";
        state.folderModalOldName = name;
        const map = folderMap();
        const current = name ? map.get(name) : null;
        const blocked = new Set();
        if (state.folderModalMode === "rename" && name) {
            blocked.add(name);
            for (const item of folderSubtree(name, map)) {
                if (item !== name) blocked.add(item);
            }
        }
        const parentValue = state.folderModalMode === "rename"
            ? current?.parent || ""
            : presetParent || "";
        const options = [...map.values()]
            .filter((folder) => !blocked.has(folder.name))
            .map((folder) => ({ name: folder.name, label: folderPathLabel(folder.name) }))
            .sort((a, b) => a.label.localeCompare(b.label, "zh-CN"));
        el.folderParentSelect.innerHTML = [
            `<option value="">根目录</option>`,
            ...options.map((item) => `<option value="${escapeHtml(item.name)}">${escapeHtml(item.label)}</option>`)
        ].join("");
        el.folderParentSelect.value = parentValue;
        el.folderModalTitle.textContent = state.folderModalMode === "rename" ? "重命名分组" : "新建分组";
        el.folderName.value = state.folderModalMode === "rename" ? name : "";
        el.folderError.textContent = "";
        el.folderError.classList.add("hidden");
        el.folderModal.classList.add("is-open");
        el.folderModal.setAttribute("aria-hidden", "false");
        window.setTimeout(() => {
            el.folderName.focus();
            el.folderName.select();
        }, 40);
    }

    function closeFolderModal() {
        el.folderModal.classList.remove("is-open");
        el.folderModal.setAttribute("aria-hidden", "true");
    }

    async function submitFolder(event) {
        event.preventDefault();
        const name = el.folderName.value.trim();
        const parent = el.folderParentSelect.value || "";
        if (!name) {
            el.folderError.textContent = "请输入分组名称";
            el.folderError.classList.remove("hidden");
            return;
        }
        el.saveFolderBtn.disabled = true;
        try {
            if (state.folderModalMode === "rename") {
                const json = await api("/memos/folders", {
                    method: "PATCH",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ name: state.folderModalOldName, newName: name, parent })
                });
                if (state.activeFolder === state.folderModalOldName) {
                    state.activeFolder = json.folder?.name || name;
                }
            } else {
                const json = await api("/memos/folders", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ name, parent })
                });
                state.activeFolder = json.folder?.name || name;
                state.page = 1;
            }
            closeFolderModal();
            await loadAll();
            showToast(state.folderModalMode === "rename" ? "分组已保存" : "分组已创建");
        } catch (error) {
            if (!handleAuthError(error)) {
                el.folderError.textContent = error.message || "保存分组失败";
                el.folderError.classList.remove("hidden");
            }
        } finally {
            el.saveFolderBtn.disabled = false;
        }
    }

    function askDeleteFolder(name) {
        const map = folderMap();
        const children = folderSubtree(name, map).length - 1;
        askConfirm({
            title: "删除分组",
            text: `删除分组「${name}」${children ? `及其 ${children} 个子分组` : ""}后，组内备忘录会移到「未分组」。`,
            confirmText: "确定删除",
            onConfirm: async () => {
                await api(`/memos/folders?name=${encodeURIComponent(name)}`, { method: "DELETE" });
                if (state.activeFolder === name) state.activeFolder = null;
                await loadAll();
                showToast("已删除分组");
            }
        });
    }

    // ---------- 新建分组：行内表单 + 加号菜单（复刻 todo） ----------
    async function createInlineFolder(event) {
        event.preventDefault();
        const form = event.target.closest("[data-folder-create]");
        if (!form) return;
        const input = form.querySelector(".folder-inline-input");
        const submit = form.querySelector('button[type="submit"]');
        const name = String(input?.value || "").trim();
        if (!name) {
            input?.focus();
            return;
        }
        const parent = form.dataset.folderCreate || "";
        if (submit) submit.disabled = true;
        try {
            const json = await api("/memos/folders", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ name, parent })
            });
            state.inlineFolderParent = null;
            if (parent) state.collapsedFolders.delete(parent);
            const created = json.folder?.name || name;
            state.activeFolder = created;
            state.page = 1;
            persistCollapsedSet(FOLDER_COLLAPSED_KEY, state.collapsedFolders);
            await loadAll();
            showToast("分组已创建");
        } catch (error) {
            if (!handleAuthError(error)) {
                showToast(error.message || "创建分组失败", "error");
                if (submit) submit.disabled = false;
                input?.focus();
            }
        }
    }

    function positionFolderAddMenu() {
        if (!el.folderAddMenu || el.folderAddMenu.classList.contains("hidden")) return;
        const trigger = state.folderAddMenuTrigger;
        if (!trigger) return;
        const rect = trigger.getBoundingClientRect();
        const width = el.folderAddMenu.offsetWidth;
        const height = el.folderAddMenu.offsetHeight;
        const margin = 8;
        const left = Math.min(Math.max(margin, rect.right - width), window.innerWidth - width - margin);
        let top = rect.bottom + 5;
        if (top + height > window.innerHeight - margin) top = Math.max(margin, rect.top - height - 5);
        el.folderAddMenu.style.left = `${left}px`;
        el.folderAddMenu.style.top = `${top}px`;
    }

    function closeFolderAddMenu() {
        if (!el.folderAddMenu) return;
        el.folderAddMenu.classList.add("hidden");
        state.folderAddMenuTrigger?.setAttribute("aria-expanded", "false");
        state.folderAddMenuTrigger = null;
        state.folderAddMenuName = null;
    }

    function openFolderAddMenu(name, trigger) {
        if (!el.folderAddMenu || !trigger) return;
        if (state.folderAddMenuName === String(name) && !el.folderAddMenu.classList.contains("hidden")) {
            closeFolderAddMenu();
            return;
        }
        closeFolderAddMenu();
        state.folderAddMenuName = String(name);
        state.folderAddMenuTrigger = trigger;
        trigger.setAttribute("aria-expanded", "true");
        el.folderAddMenu.classList.remove("hidden");
        positionFolderAddMenu();
        window.requestAnimationFrame(positionFolderAddMenu);
    }

    // ---------- 拖拽：分组改父级 / 备忘录归组（复刻 todo） ----------
    function clearDropHighlights() {
        document.querySelectorAll(".drag-over").forEach((node) => node.classList.remove("drag-over"));
    }

    function dropValueOf(target) {
        const raw = target?.dataset?.folderDrop ?? "";
        return raw === UNGROUPED ? "" : raw;
    }

    function dragoverTarget(event) {
        if (state.dragFolder) {
            const rootTarget = event.target.closest("[data-folder-root-drop]");
            if (rootTarget) return rootTarget;
            const folderTarget = event.target.closest("[data-folder-drop]");
            if (!folderTarget) return null;
            const value = folderTarget.dataset.folderDrop || "";
            if (!value || value === UNGROUPED) return null;
            if (value === state.dragFolder) return null;
            if (folderSubtree(state.dragFolder).includes(value)) return null;
            return folderTarget;
        }
        if (state.dragMemoId) {
            return event.target.closest("[data-folder-drop]");
        }
        return null;
    }

    function handleFolderDragOver(event) {
        if (!state.dragFolder && !state.dragMemoId) return;
        const target = dragoverTarget(event);
        if (!target) return;
        event.preventDefault();
        if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
        document.querySelectorAll(".drag-over").forEach((node) => {
            if (node !== target) node.classList.remove("drag-over");
        });
        target.classList.add("drag-over");
    }

    async function moveFolderToParent(name, parent) {
        const map = folderMap();
        if ((map.get(name)?.parent || "") === parent) {
            showToast("分组已在该位置", "warning");
            return;
        }
        await api("/memos/folders", {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ name, parent })
        });
        if (parent) state.collapsedFolders.delete(parent);
        persistCollapsedSet(FOLDER_COLLAPSED_KEY, state.collapsedFolders);
        await loadAll();
        showToast(parent ? `已移动到「${folderPathLabel(parent)}」` : "已移动到根目录");
    }

    async function moveMemoToFolder(memoId, folder) {
        const memo = state.memos.find((item) => item.id === memoId);
        if (!memo) return;
        if (folderOf(memo) === folder) {
            showToast("备忘录已在该分组", "warning");
            return;
        }
        const json = await api(`/memos/${memoId}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ folder })
        });
        if (json.memo) Object.assign(memo, json.memo);
        await refreshFolders();
        renderAll();
        showToast(folder ? `已移动到「${folderPathLabel(folder)}」` : "已移到未分组");
    }

    async function handleFolderDrop(event) {
        if (!state.dragFolder && !state.dragMemoId) return;
        const target = dragoverTarget(event);
        if (!target) return;
        event.preventDefault();
        const folderDrag = state.dragFolder;
        const memoDrag = state.dragMemoId;
        const rootDrop = target.hasAttribute("data-folder-root-drop");
        const folderValue = dropValueOf(target);
        clearDropHighlights();
        state.dragFolder = null;
        state.dragMemoId = null;
        document.querySelectorAll(".is-dragging").forEach((node) => node.classList.remove("is-dragging"));
        try {
            if (folderDrag) {
                await moveFolderToParent(folderDrag, rootDrop ? "" : folderValue);
            } else if (memoDrag) {
                await moveMemoToFolder(memoDrag, folderValue);
            }
        } catch (error) {
            if (!handleAuthError(error)) showToast(error.message || "移动失败", "error");
        }
    }

    // ---------- 列表/段落快捷键（CodeMirror 行级操作） ----------
    function getMdView() {
        const content = el.memoMdContainer?.querySelector(".cm-content");
        return content?.cmTile?.root?.view || null;
    }

    const LINE_PREFIX_PATTERNS = [
        { kind: "task", re: /^(\s*)[-*+]\s+\[[ xX]\]\s+/ },
        { kind: "ul", re: /^(\s*)[-*+]\s+/ },
        { kind: "ol", re: /^(\s*)\d+\.\s+/ },
        { kind: "quote", re: /^(\s*)>\s+/ },
        { kind: "heading", re: /^(\s*)#{1,6}\s+/ }
    ];

    function splitLinePrefix(text) {
        for (const item of LINE_PREFIX_PATTERNS) {
            const match = text.match(item.re);
            if (match) {
                return { kind: item.kind, indent: match[1], body: text.slice(match[0].length) };
            }
        }
        const indent = (text.match(/^\s*/) || [""])[0];
        return { kind: "", indent, body: text.slice(indent.length) };
    }

    // 切换当前行（或选中多行）的 Markdown 前缀：再按一次还原
    function applyLinePrefix(prefix) {
        const view = getMdView();
        if (!view) return false;
        const { state } = view;
        const lines = [];
        const seen = new Set();
        for (const range of state.selection.ranges) {
            const from = state.doc.lineAt(range.from).number;
            const to = state.doc.lineAt(range.to).number;
            for (let n = from; n <= to; n += 1) {
                if (seen.has(n)) continue;
                seen.add(n);
                lines.push(state.doc.line(n));
            }
        }
        if (!lines.length) return false;
        const allHave = lines.every((line) => line.text.trimStart().startsWith(prefix));
        const changes = [];
        for (const line of lines) {
            const info = splitLinePrefix(line.text);
            const next = allHave
                ? `${info.indent}${info.body}`
                : `${info.indent}${prefix}${info.body}`;
            if (next !== line.text) changes.push({ from: line.from, to: line.to, insert: next });
        }
        if (changes.length) view.dispatch({ changes });
        view.focus();
        return true;
    }

    // ---------- 拖入 .md / .pdf 文件或整个文件夹直接导入 ----------
    const MD_FILE_RE = /\.(md|markdown|txt)$/i;
    const PDF_FILE_RE = /\.pdf$/i;
    const IMPORT_MAX_FILES = 200;
    const IMPORT_MAX_DEPTH = 8;
    const IMPORT_MAX_FOLDERS = 60;
    const IMPORT_MAX_FILE_SIZE = 1024 * 1024;   // 后端单篇上限 50 万字符，先在前端按 1 MB 拦掉
    const IMPORT_SKIP_DIRS = new Set(["node_modules", "__pycache__", ".git", ".svn", ".vscode", ".idea"]);

    function isMarkdownFileDrag(event) {
        const types = event.dataTransfer?.types;
        return Boolean(types && Array.from(types).includes("Files"));
    }

    function fileDropFolderFor(event, container) {
        const row = event.target.closest("[data-folder-drop]");
        if (row) {
            const raw = row.dataset.folderDrop ?? "";
            return raw === UNGROUPED ? "" : raw;
        }
        if (container === el.folderTree) {
            return event.target.closest("[data-folder-root-drop]") ? "" : null;
        }
        // 看板空白处：导入到当前选中的分组
        return state.activeFolder && state.activeFolder !== UNGROUPED ? state.activeFolder : "";
    }

    function handleFileDragOver(event) {
        if (!isMarkdownFileDrag(event)) return false;
        const container = event.currentTarget;
        event.preventDefault();
        if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
        let target = event.target.closest("[data-folder-drop]");
        if (!target && container === el.folderTree) {
            target = event.target.closest("[data-folder-root-drop]");
        }
        document.querySelectorAll(".drag-over").forEach((node) => {
            if (node !== target) node.classList.remove("drag-over");
        });
        el.memoGrid.classList.toggle("file-drag-over", !target);
        if (target) target.classList.add("drag-over");
        return true;
    }

    function readFileText(file) {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result || ""));
            reader.onerror = () => reject(reader.error || new Error("读取文件失败"));
            reader.readAsText(file);
        });
    }

    function titleFromMarkdown(text, fallback) {
        const match = text.match(/^\s*#\s+(.+)$/m);
        const title = (match ? match[1] : fallback || "未命名备忘录").trim();
        return title.slice(0, 200) || "未命名备忘录";
    }

    // 拖入的是散文件时没有分组链，chain 为空数组；文件夹里的文件带上相对层级
    function flatFileItems(files) {
        return Array.from(files || []).map((file) => ({ file, chain: [] }));
    }

    // FileSystemEntry 与 handle 都必须在 drop 事件当次同步取出，异步之后再取就失效
    function grabDroppedPayload(event) {
        const files = Array.from(event.dataTransfer?.files || []);
        const payload = [];
        Array.from(event.dataTransfer?.items || []).forEach((item) => {
            if (item.kind !== "file") return;
            let entry = null;
            try {
                entry = typeof item.webkitGetAsEntry === "function" ? item.webkitGetAsEntry() : null;
            } catch {
                entry = null;
            }
            let handlePromise = null;
            try {
                handlePromise = typeof item.getAsFileSystemHandle === "function"
                    ? Promise.resolve(item.getAsFileSystemHandle()).catch(() => null)
                    : null;
            } catch {
                handlePromise = null;
            }
            if (entry || handlePromise) payload.push({ entry, handlePromise });
        });
        return { payload, files };
    }

    function entryToFile(entry) {
        if (entry.file) return Promise.resolve(entry.file);
        if (typeof entry.getFile !== "function") return Promise.reject(new Error("no getFile"));
        return new Promise((resolve, reject) => {
            entry.getFile((file) => resolve(file || null), (error) => reject(error || new Error("getFile 失败")));
        });
    }

    // readEntries 每批最多给 100 项，要一直读到返回空数组才算读完
    function readDirEntries(dirEntry) {
        if (Array.isArray(dirEntry.entries)) return Promise.resolve(dirEntry.entries);
        if (typeof dirEntry.createReader !== "function") return Promise.reject(new Error("no createReader"));
        return new Promise((resolve, reject) => {
            const reader = dirEntry.createReader();
            const all = [];
            const step = () => reader.readEntries(
                (batch) => {
                    if (!batch.length) {
                        resolve(all);
                        return;
                    }
                    all.push(...batch);
                    step();
                },
                (error) => reject(error || new Error("读取文件夹失败"))
            );
            step();
        });
    }

    function entryNode(entry) {
        const isDir = entry.isDirectory === true || (!entry.isFile && typeof entry.createReader === "function");
        return {
            kind: isDir ? "dir" : "file",
            name: String(entry.name || ""),
            file: () => entryToFile(entry),
            children: () => readDirEntries(entry).then((list) => list.map(entryNode))
        };
    }

    function handleNode(handle) {
        return {
            kind: handle.kind === "directory" ? "dir" : "file",
            name: String(handle.name || ""),
            file: () => handle.getFile(),
            children: async () => {
                const list = [];
                for await (const child of handle.values()) {
                    list.push(handleNode(child));
                }
                return list;
            }
        };
    }

    // 整棵树统一走一种 API：handle 的形状在每层都一致，entry 的子层常常缺方法，
    // 所以有 handle 就一律用 handle，entry 只作兜底
    async function nodeOf(item) {
        let handle = null;
        try {
            handle = item.handlePromise ? await item.handlePromise : null;
        } catch {
            handle = null;
        }
        if (handle) return handleNode(handle);
        return entryNode(item.entry || { name: "", isFile: true });
    }

    // 分组名会直接写进 memo_folders.name，先按后端规则收敛：去掉路径分隔符、压空格、限长度
    function importableFolderName(raw) {
        return String(raw || "")
            .replace(/[\\/]/g, "-")
            .replace(/[<>:"|?*]/g, "")
            .replace(/[\u0000-\u001f]/g, "")
            .replace(/\s+/g, " ")
            .trim()
            .slice(0, 60);
    }

    async function flattenNode(node, chain, budget, out) {
        if (!node) return;
        if (node.kind === "file") {
            try {
                const file = await node.file();
                if (file) out.push({ file, chain });
                return;
            } catch {
                budget.unreadable += 1;
                return;
            }
        }
        const name = importableFolderName(node.name);
        if (!name || IMPORT_SKIP_DIRS.has(name.toLowerCase())) return;
        if (chain.length >= IMPORT_MAX_DEPTH || budget.folders >= IMPORT_MAX_FOLDERS) {
            budget.skippedDirs += 1;
            return;
        }
        let children = null;
        try {
            children = await node.children();
        } catch {
            children = null;
        }
        if (!children) {
            // 子层读不出来要报出来，否则用户只看到「建了一级分组」，以为功能不支持嵌套
            budget.unreadable += 1;
            if (budget.unreadableNames.length < 4) budget.unreadableNames.push(name);
            return;
        }
        budget.folders += 1;
        for (const child of children) {
            await flattenNode(child, [...chain, name], budget, out);
        }
    }

    async function readDroppedItems(grabbed) {
        if (!grabbed.payload.length) return { items: flatFileItems(grabbed.files), skippedDirs: 0, unreadable: 0, unreadableNames: [] };
        const items = [];
        const budget = { folders: 0, skippedDirs: 0, unreadable: 0, unreadableNames: [] };
        for (const item of grabbed.payload) {
            await flattenNode(await nodeOf(item), [], budget, items);
        }
        return { items, skippedDirs: budget.skippedDirs, unreadable: budget.unreadable, unreadableNames: budget.unreadableNames };
    }

    function folderIndexFromState() {
        const index = new Map();
        state.folders.forEach((folder) => index.set(folder.name, { name: folder.name, parent: folder.parent || "" }));
        return index;
    }

    function syncFolderIndex(index) {
        state.folders.forEach((folder) => {
            if (!index.has(folder.name)) index.set(folder.name, { name: folder.name, parent: folder.parent || "" });
        });
    }

    // 一次导入共用一份分组索引：同父同名直接复用，不同父自动加序号，避免撞 409
    function createFolderImporter(rootFolder) {
        const index = folderIndexFromState();
        const cache = new Map();
        const created = new Set();

        async function ensure(parent, rawName) {
            const base = importableFolderName(rawName) || "导入分组";
            for (let seq = 0; seq <= 50; seq += 1) {
                const name = seq ? `${base} (${seq + 1})` : base;
                const hit = index.get(name);
                if (hit) {
                    if ((hit.parent || "") === (parent || "")) return name;
                    continue;
                }
                try {
                    const json = await api("/memos/folders", {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ name, parent: parent || "" })
                    });
                    const folder = json.folder || { name, parent: parent || "" };
                    index.set(folder.name, { name: folder.name, parent: folder.parent || parent || "" });
                    created.add(folder.name);
                    return folder.name;
                } catch (error) {
                    if (error.status !== 409) throw error;
                    // 别人已经建了同名分组，同步一次列表再换名重试
                    await refreshFolders();
                    syncFolderIndex(index);
                }
            }
            throw new Error(`分组「${base}」重名太多，请先整理分组`);
        }

        return {
            createdCount: () => created.size,
            async resolve(chain) {
                if (!chain.length) return rootFolder;
                const key = chain.join("\u0000");
                if (cache.has(key)) return cache.get(key);
                let parent = rootFolder || "";
                for (const raw of chain) {
                    parent = await ensure(parent, raw);
                }
                cache.set(key, parent);
                return parent;
            }
        };
    }

    // 批量导入时用一条常驻提示显示进度，结束再换成结果
    function startProgressToast(message) {
        if (!el.toastContainer) return null;
        const toast = document.createElement("div");
        toast.className = "toast warning";
        toast.innerHTML = `<span class="toast-icon">…</span><span>${escapeHtml(message)}</span>`;
        el.toastContainer.appendChild(toast);
        const text = toast.querySelector("span:last-child");
        const close = (nextMessage, type) => {
            toast.className = `toast ${type}`;
            toast.innerHTML = `<span class="toast-icon">${type === "error" ? "!" : "✓"}</span><span>${escapeHtml(nextMessage)}</span>`;
            window.setTimeout(() => {
                toast.classList.add("is-leaving");
                window.setTimeout(() => toast.remove(), 220);
            }, 2600);
        };
        return {
            update: (next) => {
                if (text) text.textContent = next;
            },
            finish: (next, type = "success") => close(next, type)
        };
    }

    // 拖进来的 Markdown：读正文，取首行标题建篇
    async function createDroppedMarkdown(file, folder) {
        const content = await readFileText(file);
        const base = file.name.replace(MD_FILE_RE, "");
        const title = titleFromMarkdown(content, base);
        const json = await api("/memos", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ title, content, folder })
        });
        return json.memo || null;
    }

    // 拖进来的 PDF：与新建弹窗同一条上传口，标题留给后端按文件名生成
    async function uploadDroppedPdf(file, folder) {
        const formData = new FormData();
        formData.append("file", file);
        formData.append("folder", folder || "");
        const json = await api("/memos/files", { method: "POST", body: formData });
        return json.memo || null;
    }

    // 一次拖入可能混着 Markdown 和 PDF，两类各走各的接口，进度与汇总合并成一条
    async function importDroppedItems(dropped, folder) {
        const items = dropped.items;
        const markdown = items.filter((item) => MD_FILE_RE.test(item.file.name));
        const pdfs = items.filter((item) => PDF_FILE_RE.test(item.file.name));
        if (!markdown.length && !pdfs.length) {
            showToast(items.length ? "拖入的内容里没有 .md / .markdown / .txt / .pdf 文件" : "只支持 .md / .markdown / .txt / .pdf 文件", "warning");
            return;
        }
        // 只有正文有 1 MB 上限（后端按 50 万字符换算来的），PDF 不设上限直接进批次
        const accepted = [
            ...markdown.filter((item) => item.file.size <= IMPORT_MAX_FILE_SIZE),
            ...pdfs
        ];
        const oversized = markdown.length + pdfs.length - accepted.length;
        if (!accepted.length) {
            showToast("这些文件都超过大小上限，已跳过", "warning");
            return;
        }
        const limited = accepted.slice(0, IMPORT_MAX_FILES);
        // 批量多、或者单个就是几百 MB 的 PDF，都要有个还在干的信号，不然看着像卡死
        const heavyBytes = limited.reduce((sum, item) => sum + (item.file?.size || 0), 0);
        const progress = limited.length > 8 || heavyBytes > 8 * 1024 * 1024
            ? startProgressToast(`正在导入 0 / ${limited.length} 篇…`)
            : null;
        const importer = createFolderImporter(folder);
        let imported = 0;
        let pdfImported = 0;
        let failed = 0;
        let stopped = false;
        for (const item of limited) {
            const isPdf = PDF_FILE_RE.test(item.file.name);
            try {
                const target = await importer.resolve(item.chain);
                const memo = isPdf ? await uploadDroppedPdf(item.file, target) : await createDroppedMarkdown(item.file, target);
                if (memo) {
                    state.memos.unshift(memo);
                    imported += 1;
                    if (isPdf) pdfImported += 1;
                }
            } catch (error) {
                if (handleAuthError(error)) {
                    stopped = true;
                    break;
                }
                failed += 1;
                showToast(`${item.file.name} 导入失败：${error.message}`, "error");
            }
            progress?.update(`正在导入 ${imported + failed} / ${limited.length} 篇…`);
        }
        const created = importer.createdCount();
        const unreadableNote = dropped.unreadable
            ? `，${dropped.unreadable} 个子文件夹读不出内容${dropped.unreadableNames.length ? `（${dropped.unreadableNames.join("、")}）` : ""}`
            : "";
        const pdfNote = pdfImported ? `（含 ${pdfImported} 个 PDF）` : "";
        const summary = `已导入 ${imported} 篇备忘录${pdfNote}${created ? `，新建 ${created} 个分组` : ""}${unreadableNote}${failed ? `，${failed} 篇失败` : ""}${folder ? `到「${folderPathLabel(folder)}」` : ""}`;
        if (progress) progress.finish(summary, imported ? "success" : "error");
        else showToast(summary, imported ? "success" : "error");
        if (stopped) return;
        if (oversized) {
            showToast(`已跳过 ${oversized} 个超过大小上限的文件`, "warning");
        }
        if (limited.length < accepted.length) {
            showToast(`一次最多导入 ${IMPORT_MAX_FILES} 篇，已跳过其余 ${accepted.length - limited.length} 个文件`, "warning");
        }
        state.page = 1;
        // 导入到的目标分组展开一下，否则新分组藏在收起的节点里看不见
        if (folder) state.collapsedFolders.delete(folder);
        persistCollapsedSet(FOLDER_COLLAPSED_KEY, state.collapsedFolders);
        await refreshFolders();
        renderAll();
    }

    async function handleFileDrop(event) {
        if (!isMarkdownFileDrag(event)) return false;
        event.preventDefault();
        const container = event.currentTarget;
        clearDropHighlights();
        el.memoGrid.classList.remove("file-drag-over");
        const folder = fileDropFolderFor(event, container);
        if (folder === null) {
            showToast("拖到分组那一行、看板分区或看板空白处再松手", "warning");
            return true;
        }
        try {
            const dropped = await readDroppedItems(grabDroppedPayload(event));
            if (!dropped.items.length) {
                showToast(dropped.unreadable
                    ? `读不出子文件夹的内容（${dropped.unreadableNames.slice(0, 3).join("、") || "全部"}），请改用 Chrome / Edge 拖入，或把 .md 文件逐个拖进来`
                    : "没有读到可导入的文件", "warning");
                return true;
            }
            await importDroppedItems(dropped, folder);
            if (dropped.skippedDirs) {
                showToast(`已跳过 ${dropped.skippedDirs} 个层级过深或超出 ${IMPORT_MAX_FOLDERS} 个分组的文件夹`, "warning");
            }
        } catch (error) {
            showToast(`读取拖入内容失败：${error.message}`, "error");
        }
        return true;
    }

    // ---------- 确认弹窗 ----------
    function askConfirm({ title, text, confirmText, onConfirm }) {
        state.confirmHandler = onConfirm;
        el.confirmModalTitle.textContent = title;
        el.confirmModalText.textContent = text;
        el.confirmActionBtn.textContent = confirmText || "确定删除";
        el.confirmModal.classList.add("is-open");
        el.confirmModal.setAttribute("aria-hidden", "false");
    }

    function closeConfirm() {
        el.confirmModal.classList.remove("is-open");
        el.confirmModal.setAttribute("aria-hidden", "true");
        state.confirmHandler = null;
    }

    async function runConfirm() {
        const handler = state.confirmHandler;
        if (!handler) return;
        el.confirmActionBtn.disabled = true;
        try {
            await handler();
        } catch (error) {
            if (!handleAuthError(error)) showToast(error.message || "操作失败", "error");
        } finally {
            el.confirmActionBtn.disabled = false;
            closeConfirm();
        }
    }

    // ---------- 导入 / 快捷键面板 ----------
    function importMemo() {
        // PDF 备忘录没有正文可以覆盖
        if (isPdfMemo(activeMemo())) return;
        const input = document.createElement("input");
        input.type = "file";
        input.accept = ".md,.markdown,.txt";
        input.onchange = () => {
            const file = input.files?.[0];
            if (!file) return;
            const reader = new FileReader();
            reader.onload = () => {
                const text = String(reader.result || "");
                const memo = activeMemo();
                mdEditor.replaceContent(text);
                if (memo) memo.content = text;
                if (!el.memoTitle.value.trim()) {
                    el.memoTitle.value = file.name.replace(/\.(md|markdown|txt)$/i, "");
                    if (memo) memo.title = el.memoTitle.value;
                }
                markDirty();
                showToast("已导入 Markdown");
            };
            reader.readAsText(file);
        };
        input.click();
    }

    function toggleShortcutsPanel(force) {
        const show = force === undefined
            ? el.memoShortcutsPanel.classList.contains("hidden")
            : force;
        el.memoShortcutsPanel.classList.toggle("hidden", !show);
        el.memoShortcutsPanel.setAttribute("aria-hidden", show ? "false" : "true");
    }

    // ---------- 侧栏折叠 / 移动端抽屉 ----------
    const FOLDER_COLLAPSE_KEY = "gitstatus_memo_folder_collapsed";
    const FILTER_COLLAPSE_KEY = "gitstatus_memo_filter_collapsed";

    function setFolderCollapsed(collapsed) {
        el.workspaceShell.classList.toggle("is-folder-collapsed", collapsed);
        el.folderPanel.classList.toggle("is-collapsed", collapsed);
        try {
            localStorage.setItem(FOLDER_COLLAPSE_KEY, collapsed ? "1" : "0");
        } catch {
            /* localStorage 不可用时只保留当前会话 */
        }
    }

    function setFilterCollapsed(collapsed) {
        el.workspaceShell.classList.toggle("is-filter-collapsed", collapsed);
        el.filterSidebar.classList.toggle("is-collapsed", collapsed);
        try {
            localStorage.setItem(FILTER_COLLAPSE_KEY, collapsed ? "1" : "0");
        } catch {
            /* localStorage 不可用时只保留当前会话 */
        }
    }

    function openMobilePanel(name) {
        el.folderPanel.classList.remove("is-mobile-open");
        el.filterSidebar.classList.remove("is-mobile-open");
        const panel = name === "folder" ? el.folderPanel : el.filterSidebar;
        panel.classList.add("is-mobile-open");
        el.panelBackdrop.classList.add("is-open");
        state.mobilePanel = name;
    }

    function closeMobilePanels() {
        el.folderPanel.classList.remove("is-mobile-open");
        el.filterSidebar.classList.remove("is-mobile-open");
        el.panelBackdrop.classList.remove("is-open");
        state.mobilePanel = "";
    }

    // ---------- 事件 ----------
    function bindWorkspaceEvents() {
        el.newMemoBtn.addEventListener("click", () => {
            const preset = state.activeFolder && state.activeFolder !== UNGROUPED ? state.activeFolder : "";
            openMemoCreateModal(preset);
        });

        el.layoutBtn.addEventListener("click", () => toggleLayoutMode());

        el.memoGrid.addEventListener("click", (event) => {
            const cardAction = event.target.closest("[data-card-action]");
            if (cardAction) {
                event.stopPropagation();
                const memoId = Number(cardAction.dataset.memoId);
                if (cardAction.dataset.cardAction === "edit") openEditor(memoId, "edit");
                else if (cardAction.dataset.cardAction === "delete") askDeleteMemoById(memoId);
                return;
            }
            const createBtn = event.target.closest("[data-new-memo]");
            if (createBtn) {
                openMemoCreateModal();
                return;
            }
            const folderBtn = event.target.closest("[data-folder-value]");
            if (folderBtn) {
                const value = folderBtn.dataset.folderValue || "";
                state.activeFolder = value || null;
                state.page = 1;
                closeMobilePanels();
                renderAll();
                return;
            }
            const navBtn = event.target.closest("[data-folder-nav]");
            if (navBtn) {
                const section = navBtn.closest(".folder-section");
                const sectionRoot = section?.dataset.sectionKey || "";
                const target = navBtn.dataset.folderNav || "";
                if (!sectionRoot || !target) return;
                state.sectionDrill.set(sectionRoot, target);
                renderBoard();
                return;
            }
            const crumbBtn = event.target.closest("[data-section-crumb]");
            if (crumbBtn) {
                const section = crumbBtn.closest(".folder-section");
                const sectionRoot = section?.dataset.sectionKey || "";
                const target = crumbBtn.dataset.sectionCrumb || "";
                if (!sectionRoot) return;
                const rootName = sectionRoot === UNGROUPED ? "" : sectionRoot;
                if (!rootName || target === rootName) state.sectionDrill.delete(sectionRoot);
                else state.sectionDrill.set(sectionRoot, target);
                renderBoard();
                return;
            }
            const newMemoBtn = event.target.closest("[data-folder-new-memo]");
            if (newMemoBtn) {
                openMemoCreateModal(newMemoBtn.dataset.folderNewMemo || "");
                return;
            }
            const editBtn = event.target.closest("[data-folder-edit]");
            if (editBtn) {
                openFolderModal("rename", editBtn.dataset.folderEdit || "");
                return;
            }
            const deleteBtn = event.target.closest("[data-folder-delete]");
            if (deleteBtn) {
                askDeleteFolder(deleteBtn.dataset.folderDelete || "");
                return;
            }
            const header = event.target.closest(".folder-section-header");
            if (header) {
                const section = header.closest(".folder-section");
                if (!section || !section.hasAttribute("data-collapsible")) return;
                const key = section.dataset.sectionKey || "";
                if (!key) return;
                if (state.collapsedSections.has(key)) state.collapsedSections.delete(key);
                else state.collapsedSections.add(key);
                persistCollapsedSet(SECTION_COLLAPSED_KEY, state.collapsedSections);
                renderBoard();
                return;
            }
            const card = event.target.closest("[data-memo-id]");
            if (card) openEditor(Number(card.dataset.memoId));
        });
        el.memoGrid.addEventListener("keydown", (event) => {
            if (event.key !== "Enter" && event.key !== " ") return;
            if (event.target.closest("[data-card-action]")) return;
            const header = event.target.closest(".folder-section-header");
            if (header) {
                event.preventDefault();
                const section = header.closest(".folder-section");
                if (!section || !section.hasAttribute("data-collapsible")) return;
                const key = section.dataset.sectionKey || "";
                if (!key) return;
                if (state.collapsedSections.has(key)) state.collapsedSections.delete(key);
                else state.collapsedSections.add(key);
                persistCollapsedSet(SECTION_COLLAPSED_KEY, state.collapsedSections);
                renderBoard();
                return;
            }
            const card = event.target.closest("[data-memo-id]");
            if (!card) return;
            event.preventDefault();
            openEditor(Number(card.dataset.memoId));
        });

        el.pageSizeSelect.addEventListener("change", () => {
            state.pageSize = Number(el.pageSizeSelect.value) || PAGE_SIZE_DEFAULT;
            state.page = 1;
            renderBoard();
        });
        el.pagination.addEventListener("click", (event) => {
            const button = event.target.closest("[data-page]");
            if (!button || button.disabled) return;
            state.page = Math.max(1, Number(button.dataset.page) || 1);
            renderBoard();
        });

        el.folderTree.addEventListener("click", (event) => {
            const memoBtn = event.target.closest("[data-memo-id]");
            if (memoBtn) {
                openEditor(Number(memoBtn.dataset.memoId));
                return;
            }
            const expandBtn = event.target.closest("[data-folder-expand]");
            if (expandBtn) {
                const name = expandBtn.dataset.folderExpand || "";
                if (!name) return;
                if (state.collapsedFolders.has(name)) state.collapsedFolders.delete(name);
                else state.collapsedFolders.add(name);
                persistCollapsedSet(FOLDER_COLLAPSED_KEY, state.collapsedFolders);
                renderFolders();
                return;
            }
            const addBtn = event.target.closest("[data-folder-add]");
            if (addBtn) {
                event.preventDefault();
                openFolderAddMenu(addBtn.dataset.folderAdd || "", addBtn);
                return;
            }
            if (event.target.closest("[data-folder-cancel]")) {
                state.inlineFolderParent = null;
                renderFolders();
                return;
            }
            const editBtn = event.target.closest("[data-folder-edit]");
            if (editBtn) {
                openFolderModal("rename", editBtn.dataset.folderEdit || "");
                return;
            }
            const deleteBtn = event.target.closest("[data-folder-delete]");
            if (deleteBtn) {
                askDeleteFolder(deleteBtn.dataset.folderDelete || "");
                return;
            }
            const main = event.target.closest("[data-folder-value]");
            if (!main) return;
            const value = main.dataset.folderValue || "";
            state.inlineFolderParent = null;
            state.activeFolder = value || null;
            state.page = 1;
            closeMobilePanels();
            renderAll();
        });
        el.folderTree.addEventListener("submit", (event) => void createInlineFolder(event));
        el.newFolderBtn.addEventListener("click", () => {
            closeFolderAddMenu();
            state.inlineFolderParent = "";
            renderFolders();
            focusInlineFolderInput();
        });

        // 分组内 + 菜单：新建备忘录 / 新建子分组
        el.folderAddMenu.addEventListener("click", (event) => {
            const actionButton = event.target.closest("[data-folder-add-action]");
            if (!actionButton) return;
            const name = state.folderAddMenuName;
            const action = actionButton.dataset.folderAddAction;
            closeFolderAddMenu();
            if (name === null) return;
            if (action === "memo") {
                openMemoCreateModal(name);
                return;
            }
            if (action === "folder") {
                state.collapsedFolders.delete(name);
                persistCollapsedSet(FOLDER_COLLAPSED_KEY, state.collapsedFolders);
                state.inlineFolderParent = name;
                renderFolders();
                focusInlineFolderInput();
            }
        });
        document.addEventListener("mousedown", (event) => {
            if (!state.folderAddMenuName) return;
            if (el.folderAddMenu.contains(event.target)) return;
            if (event.target.closest("[data-folder-add]")) return;
            closeFolderAddMenu();
        });
        window.addEventListener("scroll", () => {
            if (state.folderAddMenuName) closeFolderAddMenu();
        }, true);
        window.addEventListener("resize", () => {
            if (state.folderAddMenuName) closeFolderAddMenu();
        });

        // 拖拽：树内分组 / 备忘录，中间面板备忘录卡片
        el.folderTree.addEventListener("dragstart", (event) => {
            const projectButton = event.target.closest("[data-folder-todo-id], .folder-project-btn[data-memo-id]");
            if (projectButton) {
                const id = Number(projectButton.dataset.memoId);
                const memo = state.memos.find((item) => item.id === id);
                if (!memo) return;
                state.dragMemoId = id;
                state.dragFolder = null;
                projectButton.classList.add("is-dragging");
                if (event.dataTransfer) {
                    event.dataTransfer.effectAllowed = "move";
                    event.dataTransfer.setData("text/plain", String(id));
                }
                return;
            }
            const folderButton = event.target.closest('.folder-select-btn[draggable="true"]');
            if (!folderButton) return;
            const name = folderButton.dataset.folderValue || "";
            if (!name || name === UNGROUPED) return;
            state.dragFolder = name;
            state.dragMemoId = null;
            folderButton.closest(".folder-tree-row")?.classList.add("is-dragging");
            if (event.dataTransfer) {
                event.dataTransfer.effectAllowed = "move";
                event.dataTransfer.setData("text/plain", name);
            }
        });
        el.folderTree.addEventListener("dragend", () => {
            el.folderTree.querySelectorAll(".is-dragging").forEach((node) => node.classList.remove("is-dragging"));
            state.dragFolder = null;
            state.dragMemoId = null;
            clearDropHighlights();
        });
        el.memoGrid.addEventListener("dragstart", (event) => {
            const card = event.target.closest(".memo-card[data-memo-id], .memo-row[data-memo-id]");
            if (!card) return;
            state.dragMemoId = Number(card.dataset.memoId);
            state.dragFolder = null;
            card.classList.add("is-dragging");
            if (event.dataTransfer) {
                event.dataTransfer.effectAllowed = "move";
                event.dataTransfer.setData("text/plain", String(state.dragMemoId));
            }
        });
        el.memoGrid.addEventListener("dragend", (event) => {
            event.target.closest(".memo-card, .memo-row")?.classList.remove("is-dragging");
            state.dragMemoId = null;
            state.dragFolder = null;
            clearDropHighlights();
        });
        [el.memoGrid, el.folderTree].forEach((container) => {
            container.addEventListener("dragover", (event) => {
                if (handleFileDragOver(event)) return;
                handleFolderDragOver(event);
            });
            container.addEventListener("drop", (event) => {
                if (isMarkdownFileDrag(event)) {
                    void handleFileDrop(event);
                    return;
                }
                void handleFolderDrop(event);
            });
            container.addEventListener("dragleave", (event) => {
                if (event.target === container || !container.contains(event.relatedTarget)) {
                    el.memoGrid.classList.remove("file-drag-over");
                }
                const target = event.target.closest("[data-folder-drop], [data-folder-root-drop]");
                if (target && !target.contains(event.relatedTarget)) target.classList.remove("drag-over");
            });
        });
        // 拖到页面其他区域时不触发浏览器直接打开 md 文件
        document.addEventListener("dragover", (event) => {
            if (isMarkdownFileDrag(event)) event.preventDefault();
        });
        document.addEventListener("drop", (event) => {
            if (isMarkdownFileDrag(event)) event.preventDefault();
        });

        el.folderCollapseBtn.addEventListener("click", () => setFolderCollapsed(true));
        el.folderExpandRail.addEventListener("click", () => setFolderCollapsed(false));
        el.filterCollapseBtn.addEventListener("click", () => setFilterCollapsed(true));
        el.filterExpandRail.addEventListener("click", () => setFilterCollapsed(false));

        el.mobileFolderOpenBtn.addEventListener("click", () => openMobilePanel("folder"));
        el.mobileFilterOpenBtn.addEventListener("click", () => openMobilePanel("filter"));
        el.panelBackdrop.addEventListener("click", closeMobilePanels);

        el.calendarPrevBtn.addEventListener("click", () => {
            state.calendarCursor = new Date(state.calendarCursor.getFullYear(), state.calendarCursor.getMonth() - 1, 1);
            renderCalendar();
        });
        el.calendarNextBtn.addEventListener("click", () => {
            state.calendarCursor = new Date(state.calendarCursor.getFullYear(), state.calendarCursor.getMonth() + 1, 1);
            renderCalendar();
        });
        el.calendarGrid.addEventListener("click", (event) => {
            const day = event.target.closest("[data-calendar-day]");
            if (!day) return;
            const key = day.dataset.calendarDay || "";
            state.selectedDate = state.selectedDate === key ? "" : key;
            const parts = key.split("-").map(Number);
            if (parts.length === 3) {
                state.calendarCursor = new Date(parts[0], parts[1] - 1, 1);
            }
            state.page = 1;
            renderAll();
        });

        el.memoSearchInput.addEventListener("input", () => {
            state.keyword = el.memoSearchInput.value;
            state.page = 1;
            el.memoSearchClearBtn.classList.toggle("hidden", !state.keyword);
            renderBoard();
        });
        el.memoSearchClearBtn.addEventListener("click", () => {
            el.memoSearchInput.value = "";
            state.keyword = "";
            el.memoSearchClearBtn.classList.add("hidden");
            state.page = 1;
            renderBoard();
            el.memoSearchInput.focus();
        });
        el.memoFolderFilter.addEventListener("change", () => {
            state.activeFolder = el.memoFolderFilter.value || null;
            state.page = 1;
            renderAll();
        });
        el.memoTimeFilter.addEventListener("change", () => {
            state.timeRange = el.memoTimeFilter.value;
            state.page = 1;
            renderBoard();
        });
        el.memoSortSelect.addEventListener("change", () => {
            state.sortKey = el.memoSortSelect.value;
            state.page = 1;
            renderBoard();
        });
        el.resetFiltersBtn.addEventListener("click", () => {
            state.activeFolder = null;
            state.selectedDate = "";
            state.keyword = "";
            state.timeRange = "all";
            state.sortKey = "updated-desc";
            state.page = 1;
            el.memoSearchInput.value = "";
            el.memoSearchClearBtn.classList.add("hidden");
            el.memoTimeFilter.value = "all";
            el.memoSortSelect.value = "updated-desc";
            state.calendarCursor = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
            renderAll();
        });
    }

    function bindEditorEvents() {
        mdEditor.onChange = (value) => {
            const memo = activeMemo();
            if (!memo) return;
            memo.content = value;
            markDirty();
            // 正文一改，命中与预览 DOM 都过期了，等打字停下来再重算
            scheduleFindRefresh(true);
        };
        el.memoTitle.addEventListener("input", () => {
            const memo = activeMemo();
            if (!memo) return;
            memo.title = el.memoTitle.value;
            markDirty();
        });
        el.modeButtons.forEach((button) => {
            const mode = button.dataset.memoMode;
            // 悬停提示引键位表生成，改了键位不会漏改提示
            button.title = `${VIEW_MODE_LABELS[mode] || "视图"}（${VIEW_MODE_HINT[mode] || "Alt+V 轮换"}）`;
            button.addEventListener("click", () => setViewMode(mode));
        });
        el.memoPrevBtn.addEventListener("click", () => void stepEditorMemo(-1));
        el.memoNextBtn.addEventListener("click", () => void stepEditorMemo(1));
        el.memoFontSelect.addEventListener("change", () => setEditorFont(el.memoFontSelect.value));
        el.memoFontSizeSelect.addEventListener("change", () => setEditorFontSize(el.memoFontSizeSelect.value));
        // 手填字号：敲键时实时生效但不回写，提交（失焦 / 回车 / 点箭头）时再对齐到真正生效的值
        el.memoFontSizeInput.addEventListener("input", () => setEditorFontSize(el.memoFontSizeInput.value, true));
        el.memoFontSizeInput.addEventListener("change", () => setEditorFontSize(el.memoFontSizeInput.value));
        el.memoFontSizeInput.addEventListener("keydown", (event) => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            el.memoFontSizeInput.blur();
        });
        el.memoFullscreenBtn.addEventListener("click", () => toggleEditorFullscreen());
        el.memoImportBtn.addEventListener("click", importMemo);
        el.memoExportBtn.addEventListener("click", exportMemo);
        el.memoDeleteBtn.addEventListener("click", () => {
            void flushPendingSave().then(() => askDeleteMemo());
        });
        el.memoShortcutsBtn.addEventListener("click", () => toggleShortcutsPanel());
        el.closeMemoShortcutsBtn.addEventListener("click", () => toggleShortcutsPanel(false));
        el.memoShortcutsPanel.addEventListener("click", (event) => {
            if (event.target === el.memoShortcutsPanel) toggleShortcutsPanel(false);
        });
        el.closeMemoEditorBtn.addEventListener("click", () => void closeEditor());
        // 空白处（遮罩）点击不再关闭编辑器，避免改到一半误点丢失；退出用右上角关闭或 Esc
        // 预览态只读：库的 previewOnly 只把编辑区压成 0 宽，工具栏按钮照样会往正文里插标记，
        // 所以捕获阶段拦掉右侧开关（预览/目录）之外的所有按钮，键盘触发的 click 同样拦得住
        el.memoMdContainer.addEventListener("click", (event) => {
            if (state.viewMode !== "preview") return;
            const item = event.target.closest(".md-editor-toolbar-item");
            if (!item || item.closest(".md-editor-toolbar-right")) return;
            event.preventDefault();
            event.stopPropagation();
        }, true);
    }

    function bindModalEvents() {
        el.memoCreateForm.addEventListener("submit", (event) => void submitMemoCreate(event));
        el.closeMemoCreateBtn.addEventListener("click", closeMemoCreateModal);
        el.cancelMemoCreateBtn.addEventListener("click", closeMemoCreateModal);
        el.memoCreateModal.addEventListener("click", (event) => {
            if (event.target === el.memoCreateModal) closeMemoCreateModal();
        });
        el.memoCreateKindButtons.forEach((button) => {
            button.addEventListener("click", () => setCreateKind(button.dataset.memoCreateKind));
        });
        // 选完文件把文件名填进标题（标题已填过就不动），同时清掉上一次的报错
        el.memoCreatePdfFile.addEventListener("change", () => {
            el.memoCreateError.classList.add("hidden");
            const file = el.memoCreatePdfFile.files?.[0];
            if (file && !el.memoCreateTitle.value.trim()) {
                el.memoCreateTitle.value = file.name.replace(/\.pdf$/i, "");
            }
        });

        el.folderForm.addEventListener("submit", submitFolder);
        el.closeFolderModalBtn.addEventListener("click", closeFolderModal);
        el.cancelFolderBtn.addEventListener("click", closeFolderModal);
        el.folderModal.addEventListener("click", (event) => {
            if (event.target === el.folderModal) closeFolderModal();
        });

        el.confirmActionBtn.addEventListener("click", () => void runConfirm());
        el.cancelConfirmBtn.addEventListener("click", closeConfirm);
        el.closeConfirmModalBtn.addEventListener("click", closeConfirm);
        el.confirmModal.addEventListener("click", (event) => {
            if (event.target === el.confirmModal) closeConfirm();
        });

        el.loginForm.addEventListener("submit", async (event) => {
            event.preventDefault();
            clearLoginError();
            el.loginSubmitBtn.disabled = true;
            try {
                await Auth.login(el.loginUsername.value.trim(), el.loginPassword.value);
                window.location.reload();
            } catch (error) {
                showLoginError(humanizeAuthMessage(error.message) || "登录失败");
            } finally {
                el.loginSubmitBtn.disabled = false;
            }
        });

        document.addEventListener("keydown", (event) => {
            if (event.key === "Escape") {
                // 查找条开着时 Esc 只收查找条，不该顺手把整个编辑器关掉
                if (docFind.open) {
                    closeFind();
                    return;
                }
                if (!el.memoShortcutsPanel.classList.contains("hidden")) {
                    toggleShortcutsPanel(false);
                    return;
                }
                if (el.memoCreateModal.classList.contains("is-open")) {
                    closeMemoCreateModal();
                    return;
                }
                if (state.folderAddMenuName) {
                    closeFolderAddMenu();
                    return;
                }
                if (state.inlineFolderParent !== null) {
                    state.inlineFolderParent = null;
                    renderFolders();
                    return;
                }
                if (el.confirmModal.classList.contains("is-open")) {
                    closeConfirm();
                    return;
                }
                if (el.folderModal.classList.contains("is-open")) {
                    closeFolderModal();
                    return;
                }
                if (el.editorLayer.classList.contains("is-open")) {
                    // 全屏态下 Esc 先复原，再按一次才关编辑器
                    if (state.editorFullscreen) {
                        toggleEditorFullscreen();
                        return;
                    }
                    void closeEditor();
                    return;
                }
                closeMobilePanels();
                return;
            }
            if (event.defaultPrevented || !el.editorLayer.classList.contains("is-open")) return;
            const ctrl = event.ctrlKey || event.metaKey;
            // 视图键都不带 Ctrl，以避开浏览器与库的既有绑定：
            // Alt + V 轮换，Alt + E / S / P 直接切到某一视图（与按钮悬停提示同一组键）
            if (event.altKey && !ctrl && !event.shiftKey) {
                const altView = event.key.toLowerCase();
                if (altView === "v") {
                    event.preventDefault();
                    cycleViewMode();
                    return;
                }
                if (VIEW_MODE_KEYS[altView]) {
                    event.preventDefault();
                    setViewMode(VIEW_MODE_KEYS[altView]);
                    return;
                }
            }
            // 查找条开着时 Alt+C/W/R 换匹配方式，与 VSCode 一致；焦点在哪都能按
            if (docFind.open && event.altKey && !ctrl && !event.shiftKey) {
                const altFlags = { c: "caseSensitive", w: "wholeWord", r: "regexp" };
                const flag = altFlags[event.key.toLowerCase()];
                if (flag) {
                    event.preventDefault();
                    toggleFindFlag(flag);
                }
                return;
            }
            // F3 / Shift+F3 在命中之间前后走：不带 Ctrl，得排在下面的 Ctrl 闸门之前，
            // 否则这条永远走不到（原先就挂在闸门后面，是个哑键）
            if (event.key === "F3") {
                event.preventDefault();
                if (!docFind.open) openFind();
                else stepFind(event.shiftKey ? -1 : 1);
                return;
            }
            if (!ctrl) return;
            const key = event.key.toLowerCase();
            if (key === "s") {
                event.preventDefault();
                void saveNow();
                return;
            }
            if (key === "/") {
                event.preventDefault();
                toggleShortcutsPanel();
                return;
            }
            if (key === "o" && event.shiftKey) {
                event.preventDefault();
                importMemo();
                return;
            }
            if (key === "f" && event.shiftKey) {
                event.preventDefault();
                toggleEditorFullscreen();
                return;
            }
            // Ctrl+F 由这一页接管：在弹窗里查当前这篇，不再走浏览器的整页查找
            if (key === "f" && !event.shiftKey && !event.altKey) {
                event.preventDefault();
                if (docFind.open) closeFind();
                else openFind();
                return;
            }
            // 仅当焦点在 Markdown 编辑器内时，启用库未内置的列表 / 引用快捷键
            if (!el.memoMdContainer.contains(document.activeElement) || event.altKey || !event.shiftKey) return;
            const code = event.code || "";
            if (code === "Digit9" || key === "9" || key === "(") {
                event.preventDefault();
                applyLinePrefix("- [ ] ");
            } else if (code === "KeyQ" || key === "q") {
                event.preventDefault();
                applyLinePrefix("> ");
            }
        });

        window.addEventListener("beforeunload", () => {
            if (state.saveTimer) window.clearTimeout(state.saveTimer);
        });
    }

    function restoreCollapseState() {
        state.collapsedFolders = readCollapsedSet(FOLDER_COLLAPSED_KEY);
        state.collapsedSections = readCollapsedSet(SECTION_COLLAPSED_KEY);
        try {
            setFolderCollapsed(localStorage.getItem(FOLDER_COLLAPSE_KEY) === "1");
            setFilterCollapsed(localStorage.getItem(FILTER_COLLAPSE_KEY) === "1");
        } catch {
            /* localStorage 不可用时保持默认展开 */
        }
    }

    async function init() {
        bindUserMenu();
        bindWorkspaceEvents();
        bindEditorEvents();
        bindFindEvents();
        bindModalEvents();
        restoreCollapseState();
        restoreLayoutMode();
        renderEditorFontOptions();
        restoreEditorFont();
        renderEditorFontSizeOptions();
        restoreEditorFontSize();

        const user = await Auth.loadCurrentUser();
        state.user = user;
        renderUserUi();
        if (!user) {
            showAuthPanel();
            return;
        }
        if (!Auth.hasRole(user.role, "readwrite")) {
            showAccessPanel();
            return;
        }
        showPage();
        await loadAll();
    }

    void init();
})();
