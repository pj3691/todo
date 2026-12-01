/* ============================================================
   GitStatus 备忘录页（todo 式工作台）
   依赖 auth-client.js；Markdown 编辑/预览直接使用 md-editor-v3（vendor 打包）
   ============================================================ */
(function () {
    "use strict";

    const Auth = window.GitStatusAuth;
    const SAVE_DELAY = 800;
    const PAGE_SIZE_DEFAULT = 24;
    const UNGROUPED = "__ungrouped__";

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
        memoFolderSelect: document.getElementById("memoFolderSelect"),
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
        modeButtons: Array.from(document.querySelectorAll("[data-memo-mode]")),
        memoCreateModal: document.getElementById("memoCreateModal"),
        memoCreateForm: document.getElementById("memoCreateForm"),
        memoCreateTitle: document.getElementById("memoCreateTitle"),
        memoCreateFolder: document.getElementById("memoCreateFolder"),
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

    function folderOf(memo) {
        return String(memo.folder || "").trim();
    }

    // ---------- 分组层级 ----------
    const FOLDER_COLLAPSED_KEY = "gitstatus_memo_collapsed_folders";
    const SECTION_COLLAPSED_KEY = "gitstatus_memo_collapsed_sections";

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

    function renderFolderSelects() {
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

        const memo = activeMemo();
        const editorNames = new Set(options.map((item) => item.name));
        if (memo && folderOf(memo)) editorNames.add(folderOf(memo));
        el.memoFolderSelect.innerHTML = [
            `<option value="">未分组</option>`,
            ...[...editorNames]
                .map((name) => ({ name, label: folderPathLabel(name) }))
                .sort((a, b) => a.label.localeCompare(b.label, "zh-CN"))
                .map((item) => `<option value="${escapeHtml(item.name)}">${escapeHtml(item.label)}</option>`)
        ].join("");
        el.memoFolderSelect.value = memo ? folderOf(memo) : "";
    }

    // ---------- 中间面板（复刻 todo：全部=分区；选中分组=单分区+分组卡片钻取） ----------
    function boardTitleText() {
        if (state.activeFolder === UNGROUPED) return "未分组";
        if (state.activeFolder) return folderPathLabel(state.activeFolder);
        return "全部备忘录";
    }

    function memoCardHtml(memo) {
        const folder = folderOf(memo);
        const folderLabel = folder ? folderPathLabel(folder) : "未分组";
        return `<article class="memo-card" data-memo-id="${memo.id}" draggable="true" tabindex="0" role="button" aria-label="打开备忘录 ${escapeHtml(displayTitle(memo))}">
            <div class="memo-card-top">
                <span class="memo-card-folder${folder ? "" : " is-empty"}" title="${escapeHtml(folderLabel)}">${escapeHtml(folderLabel)}</span>
                <span class="memo-card-meta-right">
                    <span class="memo-card-time">${escapeHtml(formatListTime(memo.updatedAt))}</span>
                    <span class="memo-card-menu">
                        <button class="icon-btn" type="button" data-card-action="edit" data-memo-id="${memo.id}" title="编辑" aria-label="编辑 ${escapeHtml(displayTitle(memo))}">${SVG_EDIT}</button>
                        <button class="icon-btn delete" type="button" data-card-action="delete" data-memo-id="${memo.id}" title="删除" aria-label="删除 ${escapeHtml(displayTitle(memo))}">${SVG_TRASH}</button>
                    </span>
                </span>
            </div>
            <h3>${escapeHtml(displayTitle(memo))}</h3>
            <p class="memo-card-snippet">${escapeHtml(snippetOf(memo))}</p>
            <div class="memo-card-foot">
                <span>${wordCountOf(memo)} 字</span>
                <span>点击打开</span>
            </div>
        </article>`;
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
        renderFolderSelects();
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
        el.memoMeta.innerHTML = `
            <span>创建于 ${escapeHtml(memo.createdAt || "—")}</span>
            <span>更新于 ${escapeHtml(memo.updatedAt || "—")}</span>
            <span>${wordCountOf(memo)} 字</span>
        `;
    }

    // ---------- md-editor-v3 挂载（库自带分屏预览、工具栏与快捷键） ----------
    const mdEditor = {
        app: null,
        content: null,
        instance: null,
        onChange: null,
        mountIfNeeded() {
            if (this.app) return true;
            const bundle = window.GitStatusMdEditor;
            const host = el.memoMdContainer;
            if (!bundle || !bundle.Vue || !bundle.MdEditorV3 || !host) return false;
            const { Vue, MdEditorV3 } = bundle;
            const content = Vue.ref("");
            const self = this;
            const setInstance = (instance) => {
                self.instance = instance;
            };
            const toolbars = [
                "bold", "underline", "italic", "strikeThrough", "-",
                "title", "sub", "sup", "quote", "unorderedList", "orderedList", "task", "-",
                "codeRow", "code", "link", "image", "table", 0, "-",
                "revoke", "next", "=", "preview", "catalog"
            ];
            // 自定义「分割线」按钮（与之前工具栏保持一致）
            const hrToolbar = Vue.h(MdEditorV3.NormalToolbar, {
                title: "分割线",
                onClick: () => {
                    const instance = mdEditor.instance;
                    if (instance) instance.insert(() => ({ targetValue: "\n---\n" }));
                }
            }, () => Vue.h("span", { style: "font-size:15px;line-height:1;display:inline-flex;align-items:center;transform:translateY(-1px);" }, "—"));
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
                        theme: "light",
                        previewTheme: "github",
                        codeTheme: "github",
                        language: "zh-CN",
                        toolbars,
                        defToolbars: [hrToolbar],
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
        },
        setValue(value) {
            if (this.content) this.content.value = String(value ?? "");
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
        if (!mdEditor.mountIfNeeded()) {
            showToast("Markdown 编辑器资源加载失败", "error");
            return;
        }
        mdEditor.setValue(memo.content || "");
        renderFolderSelects();
        updateEditorMeta();
        setSaveState("saved", memo);
        el.editorLayer.classList.add("is-open");
        el.editorLayer.setAttribute("aria-hidden", "false");
        document.body.style.overflow = "hidden";
        // 等组件完成本次渲染后再套用视图模式
        window.setTimeout(() => mdEditor.applyViewMode(viewMode), 30);
    }

    async function closeEditor() {
        const memo = activeMemo();
        if (memo) memo.content = mdEditor.getValue();
        await flushPendingSave();
        el.memoShortcutsPanel.classList.add("hidden");
        el.memoShortcutsPanel.setAttribute("aria-hidden", "true");
        el.editorLayer.classList.remove("is-open");
        el.editorLayer.setAttribute("aria-hidden", "true");
        document.body.style.overflow = "";
        state.activeId = null;
        state.dirty = false;
        renderFolderSelects();
        renderAll();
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
            if (!titleFocused) el.memoTitle.value = memo.title;
            updateEditorMeta();
            setSaveState("saved", memo);
            state.dirty = false;
            await refreshFolders();
            renderFolderSelects();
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

    async function submitMemoCreate(event) {
        event.preventDefault();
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
                if (state.activeId === memo.id) {
                    state.activeId = null;
                    state.dirty = false;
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

    // ---------- 拖入 .md 文件直接导入 ----------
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

    async function importMarkdownFiles(files, folder) {
        const accepted = files.filter((file) => /\.(md|markdown|txt)$/i.test(file.name));
        if (!accepted.length) {
            showToast("只支持 .md / .markdown / .txt 文件", "warning");
            return;
        }
        let imported = 0;
        for (const file of accepted) {
            try {
                const content = await readFileText(file);
                const base = file.name.replace(/\.(md|markdown|txt)$/i, "");
                const title = titleFromMarkdown(content, base);
                const json = await api("/memos", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ title, content, folder })
                });
                if (json.memo) {
                    state.memos.unshift(json.memo);
                    imported += 1;
                }
            } catch (error) {
                if (!handleAuthError(error)) {
                    showToast(`${file.name} 导入失败：${error.message}`, "error");
                }
            }
        }
        if (!imported) return;
        state.page = 1;
        await refreshFolders();
        renderAll();
        showToast(`已导入 ${imported} 篇备忘录${folder ? `到「${folderPathLabel(folder)}」` : ""}`);
    }

    async function handleFileDrop(event) {
        if (!isMarkdownFileDrag(event)) return false;
        event.preventDefault();
        const container = event.currentTarget;
        clearDropHighlights();
        el.memoGrid.classList.remove("file-drag-over");
        const folder = fileDropFolderFor(event, container);
        if (folder === null) return true;
        const files = Array.from(event.dataTransfer?.files || []);
        await importMarkdownFiles(files, folder);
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
                mdEditor.setValue(text);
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
            const card = event.target.closest(".memo-card[data-memo-id]");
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
            event.target.closest(".memo-card")?.classList.remove("is-dragging");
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
        };
        el.memoTitle.addEventListener("input", () => {
            const memo = activeMemo();
            if (!memo) return;
            memo.title = el.memoTitle.value;
            markDirty();
        });
        el.memoFolderSelect.addEventListener("change", () => {
            const memo = activeMemo();
            if (!memo) return;
            memo.folder = el.memoFolderSelect.value;
            markDirty();
        });
        el.modeButtons.forEach((button) => {
            button.addEventListener("click", () => {
                if (button.dataset.memoMode === state.viewMode) return;
                mdEditor.applyViewMode(button.dataset.memoMode);
            });
        });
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
        el.editorLayer.addEventListener("click", (event) => {
            if (event.target === el.editorLayer) void closeEditor();
        });
    }

    function bindModalEvents() {
        el.memoCreateForm.addEventListener("submit", (event) => void submitMemoCreate(event));
        el.closeMemoCreateBtn.addEventListener("click", closeMemoCreateModal);
        el.cancelMemoCreateBtn.addEventListener("click", closeMemoCreateModal);
        el.memoCreateModal.addEventListener("click", (event) => {
            if (event.target === el.memoCreateModal) closeMemoCreateModal();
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
                    void closeEditor();
                    return;
                }
                closeMobilePanels();
                return;
            }
            const ctrl = event.ctrlKey || event.metaKey;
            if (!ctrl || event.defaultPrevented || !el.editorLayer.classList.contains("is-open")) return;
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
        bindModalEvents();
        restoreCollapseState();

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
