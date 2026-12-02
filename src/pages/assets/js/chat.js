/* ============================================================
   AI 助手页
   - 会话与消息来自 /gitstatus/api/chat
   - 发送消息用 fetch 读 SSE：delta / tool_call / tool_result / done / error
   - 停止按钮直接 abort 请求，服务端会保留已生成内容
   ============================================================ */
(function () {
    "use strict";

    const Auth = window.GitStatusAuth;

    const dom = {
        navAccountLink: document.getElementById("navAccountLink"),
        chatUser: document.getElementById("chatUser"),
        chatFoot: document.getElementById("chatFoot"),
        chatNotice: document.getElementById("chatNotice"),
        chatEmpty: document.getElementById("chatEmpty"),
        sessionList: document.getElementById("sessionList"),
        messages: document.getElementById("messages"),
        newSessionBtn: document.getElementById("newSessionBtn"),
        composer: document.getElementById("composer"),
        input: document.getElementById("input"),
        sendBtn: document.getElementById("sendBtn"),
        stopBtn: document.getElementById("stopBtn"),
        attachBtn: document.getElementById("attachBtn"),
        attachInput: document.getElementById("attachInput"),
        attachList: document.getElementById("attachList"),
        dropMask: document.getElementById("dropMask"),
        llmSettingsBtn: document.getElementById("llmSettingsBtn"),
        toolsBtn: document.getElementById("toolsBtn"),
        toolModal: document.getElementById("toolModal"),
        toolCloseBtn: document.getElementById("toolCloseBtn"),
        toolStatus: document.getElementById("toolStatus"),
        toolPicker: document.getElementById("toolPicker"),
        toolFeedback: document.getElementById("toolFeedback"),
        toolAllBtn: document.getElementById("toolAllBtn"),
        toolNoneBtn: document.getElementById("toolNoneBtn"),
        toolSaveBtn: document.getElementById("toolSaveBtn"),
        statsBtn: document.getElementById("statsBtn"),
        statsModal: document.getElementById("statsModal"),
        statsCloseBtn: document.getElementById("statsCloseBtn"),
        statsBody: document.getElementById("statsBody"),
        llmModal: document.getElementById("llmModal"),
        llmCloseBtn: document.getElementById("llmCloseBtn"),
        llmStatus: document.getElementById("llmStatus"),
        llmForm: document.getElementById("llmForm"),
        llmBaseUrl: document.getElementById("llmBaseUrl"),
        llmModel: document.getElementById("llmModel"),
        llmApiKey: document.getElementById("llmApiKey"),
        llmKeyHint: document.getElementById("llmKeyHint"),
        llmTemperature: document.getElementById("llmTemperature"),
        llmMaxRounds: document.getElementById("llmMaxRounds"),
        llmFeedback: document.getElementById("llmFeedback"),
        llmTestBtn: document.getElementById("llmTestBtn"),
        llmSaveBtn: document.getElementById("llmSaveBtn"),
        llmClearBtn: document.getElementById("llmClearBtn"),
    };

    const ROLE_LABEL = { admin: "管理员", readwrite: "读写", readonly: "只读" };

    // 与后端 chat/attachments 的限制保持一致
    const ATTACH_MAX_FILES = 5;
    const ATTACH_MAX_BYTES = 32 * 1024 * 1024;
    const BLOCKED_FILE_RE = /\.(exe|msi|bat|cmd|com|scr|pif|ps1|vbs|vbe|js|jse|wsf|wsh|sh|jar|reg|lnk)$/i;

    const FILE_ICON = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline></svg>';
    const IMAGE_ICON = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"></rect><circle cx="8.5" cy="8.5" r="1.5"></circle><polyline points="21 15 16 10 5 21"></polyline></svg>';

    const state = {
        user: null,
        configured: false,
        tools: null,
        llm: null,
        sessions: [],
        activeId: null,
        streaming: false,
        controller: null,
        noticeTimer: 0,
        /** 待发送的附件，status=ready 时才有服务端 id */
        attachments: [],
        /** 正在上传的数量，大于 0 时不允许发送 */
        uploading: 0,
        /** 当前会话的 token 统计，来自 /chat/sessions/:id/stats */
        stats: null,
        /** 设置面板里的工具清单（含开启状态） */
        toolCatalog: [],
    };

    const node = (tag, className, text) => {
        const element = document.createElement(tag);
        if (className) element.className = className;
        if (text !== undefined) element.textContent = text;
        return element;
    };

    /** 顶部提示条，自动消失；错误态换配色 */
    function showNotice(message, type) {
        window.clearTimeout(state.noticeTimer);
        dom.chatNotice.textContent = message;
        dom.chatNotice.classList.toggle("is-error", type === "error");
        dom.chatNotice.classList.remove("hidden");
        state.noticeTimer = window.setTimeout(() => {
            dom.chatNotice.classList.add("hidden");
        }, 6000);
    }

    function hideNotice() {
        window.clearTimeout(state.noticeTimer);
        dom.chatNotice.classList.add("hidden");
    }

    function scrollToBottom(force) {
        const box = dom.messages;
        const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 140;
        if (force || nearBottom) box.scrollTop = box.scrollHeight;
    }

    function formatJson(raw) {
        const text = String(raw || "").trim();
        if (!text) return "（无参数）";
        try {
            return JSON.stringify(JSON.parse(text), null, 2);
        } catch {
            return text;
        }
    }

    function updateComposerState() {
        const disabled = !state.user || !state.configured || state.streaming;
        dom.input.disabled = disabled;
        dom.attachBtn.disabled = disabled;
        // 上传未完成时不能发送：附件还没拿到服务端编号，模型无法引用
        dom.sendBtn.disabled = disabled || state.uploading > 0;
        dom.sendBtn.classList.toggle("hidden", state.streaming);
        dom.stopBtn.classList.toggle("hidden", !state.streaming);
        dom.input.placeholder = !state.user
            ? "请先登录后再使用助手"
            : !state.configured
                ? "后端尚未配置 LLM，请先补齐 config/config.json 的 llm 段"
                : "输入问题，Enter 发送，Shift + Enter 换行；文件可直接拖进来";
    }

    // ---------- 附件 ----------

    function formatSize(bytes) {
        const value = Number(bytes) || 0;
        if (value < 1024) return `${value} B`;
        if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
        return `${(value / 1024 / 1024).toFixed(1)} MB`;
    }

    /** 历史消息里的附件快照：只读，不能移除 */
    function buildAttachmentChip(item) {
        const chip = node("span", "chat-chip");
        const bound = Number(item.boundTodoId) || 0;
        if (bound) chip.classList.add("is-bound");
        const icon = node("span", "chat-chip-icon");
        icon.innerHTML = item.kind === "image" ? IMAGE_ICON : FILE_ICON;
        const name = node("span", "chat-chip-name", item.name || "附件");
        name.title = item.name || "";
        chip.append(
            icon,
            name,
            node("span", "chat-chip-size", bound ? `已加入 #${bound}` : formatSize(item.size)),
        );
        return chip;
    }

    /** 输入区里待发送的附件：带上传状态与移除按钮 */
    function renderAttachments() {
        dom.attachList.replaceChildren();
        dom.attachList.classList.toggle("hidden", state.attachments.length === 0);
        for (const item of state.attachments) {
            const chip = node("span", "chat-chip");
            chip.classList.toggle("is-uploading", item.status === "uploading");
            chip.classList.toggle("is-error", item.status === "error");
            const icon = node("span", "chat-chip-icon");
            icon.innerHTML = item.kind === "image" ? IMAGE_ICON : FILE_ICON;
            const name = node("span", "chat-chip-name", item.name);
            name.title = item.status === "error" ? item.error || item.name : item.name;
            chip.append(icon, name);
            if (item.status === "uploading") {
                chip.append(node("span", "chat-chip-size", "上传中…"));
            } else if (item.status === "error") {
                chip.append(node("span", "chat-chip-size", "失败"));
            } else {
                chip.append(node("span", "chat-chip-size", formatSize(item.size)));
            }
            const remove = node("button", "chat-chip-remove", "×");
            remove.type = "button";
            remove.title = "移除附件";
            remove.addEventListener("click", () => void removeAttachment(item));
            chip.append(remove);
            dom.attachList.appendChild(chip);
        }
    }

    async function removeAttachment(item) {
        state.attachments = state.attachments.filter((entry) => entry.key !== item.key);
        renderAttachments();
        updateComposerState();
        if (item.status !== "ready" || !item.id) return;
        try {
            await Auth.apiFetch(`/chat/attachments/${item.id}`, { method: "DELETE" });
        } catch {
            /* 已经绑定或已被清理，不影响界面 */
        }
    }

    /** 选文件 / 拖文件 / 粘贴图片都走这里：一次请求上传，服务端按顺序返回编号 */
    async function addFiles(fileList) {
        if (!state.user) {
            showNotice("请先登录后再添加附件", "error");
            return;
        }
        const incoming = Array.from(fileList || []);
        if (incoming.length === 0) return;

        const room = ATTACH_MAX_FILES - state.attachments.length;
        if (room <= 0) {
            showNotice(`一次最多 ${ATTACH_MAX_FILES} 个附件`, "error");
            return;
        }
        if (incoming.length > room) {
            showNotice(`一次最多 ${ATTACH_MAX_FILES} 个附件，多余的已忽略`, "error");
        }

        const accepted = [];
        for (const file of incoming.slice(0, room)) {
            if (file.size > ATTACH_MAX_BYTES) {
                showNotice(`${file.name} 超过 32 MB`, "error");
                continue;
            }
            if (BLOCKED_FILE_RE.test(file.name)) {
                showNotice(`${file.name} 是不允许上传的文件类型`, "error");
                continue;
            }
            accepted.push(file);
        }
        if (accepted.length === 0) return;

        const entries = accepted.map((file) => ({
            key: `a${Date.now()}-${Math.random().toString(16).slice(2)}`,
            name: file.name,
            size: file.size,
            kind: String(file.type || "").startsWith("image/") ? "image" : "file",
            status: "uploading",
            error: "",
            id: 0,
        }));
        state.attachments.push(...entries);
        state.uploading += entries.length;
        renderAttachments();
        updateComposerState();

        try {
            const form = new FormData();
            accepted.forEach((file) => form.append("files", file, file.name));
            if (state.activeId) form.append("sessionId", state.activeId);
            const response = await Auth.apiFetch("/chat/attachments", { method: "POST", body: form });
            const json = await Auth.parseJson(response);
            if (!response.ok || !json.res) throw new Error(json.message || "上传失败");
            const created = Array.isArray(json.attachments) ? json.attachments : [];
            entries.forEach((entry, index) => {
                const live = state.attachments.find((item) => item.key === entry.key);
                if (!live) return;
                const saved = created[index];
                if (!saved) {
                    live.status = "error";
                    live.error = "服务端没有返回附件信息";
                    return;
                }
                live.id = Number(saved.id) || 0;
                live.size = Number(saved.size) || live.size;
                live.kind = saved.kind || live.kind;
                live.status = live.id ? "ready" : "error";
            });
        } catch (error) {
            entries.forEach((entry) => {
                const live = state.attachments.find((item) => item.key === entry.key);
                if (live) {
                    live.status = "error";
                    live.error = error.message || "上传失败";
                }
            });
            if (error.status !== 401) showNotice(error.message || "附件上传失败", "error");
        } finally {
            state.uploading = Math.max(0, state.uploading - entries.length);
            renderAttachments();
            updateComposerState();
        }
    }

    /** 拖拽时只有带文件的拖动才接管，避免抢掉文本拖选 */
    function dragHasFiles(event) {
        const types = event.dataTransfer && event.dataTransfer.types;
        return Boolean(types && Array.from(types).includes("Files"));
    }

    // ---------- Markdown ----------

    // 模型输出属于不可信内容：先按 GFM 解析，再统一消毒。
    // 否则工具结果里的待办标题带了 <script> 之类会被直接注入页面。
    let purifyHooked = false;

    function ensurePurifyHook() {
        if (purifyHooked || !window.DOMPurify) return;
        purifyHooked = true;
        window.DOMPurify.addHook("afterSanitizeAttributes", (node) => {
            if (!node.tagName) return;
            if (node.tagName === "A" && node.getAttribute("href")) {
                // 外链新窗口打开，并切断 opener
                node.setAttribute("target", "_blank");
                node.setAttribute("rel", "noopener noreferrer");
            }
            if (node.tagName === "IMG") {
                node.setAttribute("loading", "lazy");
                node.setAttribute("referrerpolicy", "no-referrer");
            }
        });
    }

    /** 渲染 markdown；依赖没加载时返回 null，由调用方退回纯文本 */
    function renderMarkdown(text) {
        const source = String(text || "");
        if (!source.trim()) return "";
        if (!window.marked || !window.DOMPurify) return null;
        ensurePurifyHook();
        try {
            const html = window.marked.parse(source, { gfm: true, breaks: true });
            return window.DOMPurify.sanitize(html, {
                FORBID_TAGS: ["style", "form", "input", "button"],
                FORBID_ATTR: ["style", "onerror", "onload"],
            });
        } catch {
            return null;
        }
    }

    /** 写进气泡；渲染失败时退回纯文本，至少不丢内容 */
    function paintMarkdown(bubble, text) {
        const html = renderMarkdown(text);
        if (html === null) bubble.textContent = text;
        else bubble.innerHTML = html;
    }

    // ---------- 渲染 ----------

    function renderSessions() {
        dom.sessionList.replaceChildren();
        if (state.sessions.length === 0) {
            dom.sessionList.appendChild(node("div", "chat-sidebar-foot", "还没有历史会话"));
            return;
        }
        for (const session of state.sessions) {
            const item = node("div", "chat-session");
            item.classList.toggle("is-active", session.id === state.activeId);
            const title = node("span", "chat-session-title", session.title || "新对话");
            title.title = session.title || "新对话";
            const remove = node("button", "chat-session-del", "×");
            remove.type = "button";
            remove.title = "删除该会话";
            remove.addEventListener("click", (event) => {
                event.stopPropagation();
                void deleteSession(session.id);
            });
            item.append(title, remove);
            item.addEventListener("click", () => void selectSession(session.id));
            dom.sessionList.appendChild(item);
        }
    }

    function updateEmptyState() {
        const hasMessages = dom.messages.childElementCount > 0;
        dom.chatEmpty.classList.toggle("hidden", hasMessages || !state.activeId);
    }

    /** 工具调用卡片；pending 时结果区显示占位 */
    function buildToolCard(call) {
        const details = node("details", "tool-card is-pending");
        const summary = document.createElement("summary");
        const dot = node("span", "tool-dot");
        const label = node("span", "tool-label", call.title || call.name);
        const name = node("span", "tool-name", call.name || "");
        const status = node("span", "tool-state", call.isError === true ? "失败" : call.content ? "完成" : "执行中…");
        summary.append(dot, label, name, status);

        const body = node("div", "tool-body");
        const argsSection = node("div", "tool-section");
        argsSection.append(node("span", "", "参数"));
        const argsPre = document.createElement("pre");
        argsPre.textContent = formatJson(call.arguments);
        argsSection.append(argsPre);

        const resultSection = node("div", "tool-section");
        resultSection.append(node("span", "", "结果"));
        const resultPre = document.createElement("pre");
        resultPre.textContent = call.content || "执行中…";
        resultSection.append(resultPre);

        body.append(argsSection, resultSection);

        if (call.isError === true) {
            details.classList.remove("is-pending");
            details.classList.add("is-error");
        } else if (call.content) {
            details.classList.remove("is-pending");
            details.classList.add("is-ok");
        }

        details.append(summary, body);
        return { details, status, resultPre, resultSection };
    }

    /**
     * 项目启停的人工确认卡片。
     *
     * 服务端在执行启停工具前会推一条 confirm_request 并挂起等待；
     * 这里把「允许 / 拒绝」送回确认接口，工具才能继续往下走。
     */
    function buildConfirmCard(data, sessionId) {
        const card = node("div", "confirm-card is-pending");
        const head = node("div", "confirm-head");
        const countdown = node("span", "confirm-countdown", "");
        head.append(node("span", "confirm-title", String(data.title || "请求执行操作")), countdown);

        const detail = document.createElement("pre");
        detail.className = "confirm-detail";
        detail.textContent = String(data.detail || "");

        const actions = node("div", "confirm-actions");
        const denyBtn = node("button", "btn btn-muted", "拒绝");
        const allowBtn = node("button", "btn btn-primary", "允许执行");
        denyBtn.type = "button";
        allowBtn.type = "button";
        actions.append(denyBtn, allowBtn);
        card.append(head, detail, actions);

        const timeoutMs = Math.max(5000, Number(data.timeoutMs) || 60000);
        const deadline = Date.now() + timeoutMs;
        let settled = false;
        let timer = 0;

        const finish = (state, label) => {
            if (settled) return;
            settled = true;
            if (timer) window.clearInterval(timer);
            card.classList.remove("is-pending");
            card.classList.add(`is-${state}`);
            countdown.textContent = label;
            actions.remove();
        };
        const expire = () => finish("expired", "已失效");

        const respond = async (approved) => {
            denyBtn.disabled = true;
            allowBtn.disabled = true;
            countdown.textContent = "提交中…";
            try {
                const response = await Auth.apiFetch(
                    `/chat/sessions/${encodeURIComponent(sessionId)}/confirm`,
                    {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ confirmId: data.confirmId, approved }),
                    },
                );
                if (!response.ok) {
                    const json = await Auth.parseJson(response);
                    throw new Error(json.message || `确认失败（${response.status}）`);
                }
                finish(approved ? "approved" : "denied", approved ? "已允许" : "已拒绝");
            } catch (error) {
                // 服务端可能已超时或连接已断，不能再让用户重复点
                finish("expired", "已失效");
                showNotice(error.message || "确认失败", "error");
            }
        };

        allowBtn.addEventListener("click", () => void respond(true));
        denyBtn.addEventListener("click", () => void respond(false));

        timer = window.setInterval(() => {
            const left = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
            if (left <= 0) {
                finish("expired", "已超时");
                return;
            }
            countdown.textContent = `${left}s`;
        }, 1000);
        countdown.textContent = `${Math.ceil(timeoutMs / 1000)}s`;

        return { node: card, expire };
    }

    function buildUserMessage(content, attachments) {
        const wrap = node("div", "msg is-user");
        wrap.append(node("span", "msg-role", "我"));
        const list = Array.isArray(attachments) ? attachments : [];
        const text = content || (list.length > 0 ? `（附件：${list.map((item) => item.name).join("、")}）` : "");
        wrap.appendChild(node("div", "msg-bubble", text));
        if (list.length > 0) {
            const box = node("div", "msg-attachments");
            for (const item of list) box.appendChild(buildAttachmentChip(item));
            wrap.appendChild(box);
        }
        return wrap;
    }

    function buildAssistantMessage(message) {
        const wrap = node("div", "msg is-assistant");
        wrap.append(node("span", "msg-role", "助手"));

        const tools = node("div", "msg-tools");
        const toolCalls = Array.isArray(message.toolCalls) ? message.toolCalls : [];
        for (const call of toolCalls) {
            tools.appendChild(buildToolCard(call).details);
        }
        if (toolCalls.length > 0) wrap.appendChild(tools);

        const bubble = node("div", "msg-bubble md");
        paintMarkdown(bubble, message.content || "");
        wrap.appendChild(bubble);

        if (message.interrupted) {
            wrap.appendChild(node("div", "msg-interrupted", "该回复被中断，内容可能不完整"));
        }
        // 每轮消耗：刷新后与流式结束时走同一份数据
        if (message.usage) {
            wrap.appendChild(node("div", "msg-usage", usageSummary(message.usage, message.cacheHitRate)));
        }
        return wrap;
    }

    function renderMessages(messages) {
        dom.messages.replaceChildren();
        for (const message of messages) {
            dom.messages.appendChild(
                message.role === "user"
                    ? buildUserMessage(message.content, message.attachments)
                    : buildAssistantMessage(message),
            );
        }
        updateEmptyState();
        scrollToBottom(true);
    }

    // ---------- 数据 ----------

    const SOURCE_LABEL = {
        saved: "页面保存",
        env: "环境变量",
        config: "config/config.json",
        none: "未配置",
    };

    function updateChatFoot() {
        if (!dom.chatFoot || !state.tools) return;
        const model = state.llm?.model || "未配置";
        dom.chatFoot.replaceChildren();
        dom.chatFoot.appendChild(
            node("span", "chat-foot-line", `模型 ${model} · 可用工具 ${state.tools.visible}/${state.tools.total}`),
        );

        // 第二行是可点击的用量摘要，点开看逐轮明细
        const totals = state.stats && state.stats.totals;
        // 会话统计还没加载时 state.stats 为 null，这里不能直接取属性
        const latest = state.stats ? state.stats.latest : null;
        // 底部取「最近一轮」：会话累计会被首轮全 miss 永久拉低，看起来总像没命中
        const footRate = latest && latest.rate !== null
            ? latest.rate
            : (state.stats ? state.stats.cacheHitRate : null);
        const usageLine = node("button", "chat-foot-usage");
        usageLine.type = "button";
        if (totals && totals.requests > 0) {
            usageLine.textContent = `${usageSummary(totals, footRate)} · ${totals.requests} 次请求`;
            usageLine.title = "命中率取最近一轮；点击查看累计与逐轮明细";
            usageLine.addEventListener("click", () => openStatsModal());
        } else {
            usageLine.textContent = "本会话暂无消耗";
            usageLine.classList.add("is-empty");
            usageLine.disabled = true;
        }
        dom.chatFoot.appendChild(usageLine);
    }

    // ---------- Token 统计 ----------

    // 快速切会话时旧请求可能晚回，用序号丢弃过期结果
    let statsRequestId = 0;

    /** 1234 → 1.2k；小数量直接显示整数 */
    function formatTokens(value) {
        const count = Number(value) || 0;
        if (count < 1000) return String(count);
        if (count < 1000000) return `${(count / 1000).toFixed(count < 10000 ? 1 : 0)}k`;
        return `${(count / 1000000).toFixed(2)}M`;
    }

    /** 命中率显示；null 表示 provider 没报缓存字段 */
    function formatRate(rate) {
        return typeof rate === "number" && Number.isFinite(rate) ? `${Math.round(rate * 100)}%` : "—";
    }

    /** ↑prompt ↓output · 命中 x% */
    function usageSummary(usage, hitRate) {
        if (!usage) return "";
        const prompt = (usage.inputTokens || 0) + (usage.cacheReadTokens || 0) + (usage.cacheWriteTokens || 0);
        return `↑${formatTokens(prompt)} ↓${formatTokens(usage.outputTokens)} · 命中 ${formatRate(hitRate)}`;
    }

    async function loadStats() {
        const requestId = ++statsRequestId;
        if (!state.activeId) {
            state.stats = null;
            updateChatFoot();
            return;
        }
        try {
            const response = await Auth.apiFetch(`/chat/sessions/${encodeURIComponent(state.activeId)}/stats`);
            const json = await Auth.parseJson(response);
            if (!response.ok || !json.res) throw new Error(json.message || "读取用量失败");
            if (requestId !== statsRequestId) return;
            state.stats = json.stats || null;
        } catch (error) {
            if (requestId !== statsRequestId) return;
            if (error.status !== 401) state.stats = null;
        }
        updateChatFoot();
        if (dom.statsModal && !dom.statsModal.classList.contains("hidden")) renderStats();
    }

    function renderStats() {
        if (!dom.statsBody) return;
        dom.statsBody.replaceChildren();
        const stats = state.stats;
        const totals = stats && stats.totals;
        if (!totals || totals.requests === 0) {
            dom.statsBody.appendChild(
                node("div", "stats-empty", "本会话还没有用量记录。发一条消息后这里会显示 token 与缓存命中。"),
            );
            return;
        }

        const cell = (label, value) => {
            const box = node("div", "stats-cell");
            box.append(node("span", "", label), node("strong", "", value));
            return box;
        };
        const summary = node("div", "stats-summary");
        summary.append(
            cell("上下文 token", formatTokens(totals.contextTokens)),
            cell("输出 token", formatTokens(totals.outputTokens)),
            cell(
                "命中（最近一轮）",
                formatRate(stats.latest && stats.latest.rate !== null ? stats.latest.rate : null),
            ),
            cell("命中（累计）", formatRate(stats.cacheHitRate)),
            cell("请求次数", `${totals.requests} 次`),
            cell("最近请求", stats.latest ? String(stats.latest.at || "").slice(11, 16) : "—"),
        );
        dom.statsBody.appendChild(summary);

        const turns = Array.isArray(stats.turns) ? stats.turns.slice().reverse() : [];
        if (turns.length > 0) {
            const scroll = node("div", "stats-scroll");
            const table = document.createElement("table");
            table.className = "stats-table";
            const thead = document.createElement("thead");
            const headRow = document.createElement("tr");
            for (const label of ["时间", "上下文", "输出", "命中"]) {
                headRow.appendChild(node("th", "", label));
            }
            thead.appendChild(headRow);
            const tbody = document.createElement("tbody");
            for (const turn of turns) {
                const row = document.createElement("tr");
                row.append(
                    node("td", "", String(turn.createdAt || "").slice(0, 16)),
                    node("td", "", formatTokens(turn.contextTokens)),
                    node("td", "", formatTokens(turn.outputTokens)),
                    node("td", "", formatRate(turn.cacheHitRate)),
                );
                tbody.appendChild(row);
            }
            table.append(thead, tbody);
            scroll.appendChild(table);
            dom.statsBody.appendChild(scroll);
        }

        dom.statsBody.appendChild(
            node(
                "p",
                "stats-hint",
                "命中率 = 缓存命中 / (未命中 + 命中 + 写入)，分母不含输出。数据来自 provider 返回的 usage；"
                    + "未上报缓存字段时显示「—」。逐轮显示按助手消息归并，一次工具循环里的多次请求已合并。",
            ),
        );
    }

    function openStatsModal() {
        if (!dom.statsModal) return;
        renderStats();
        dom.statsModal.classList.remove("hidden");
        void loadStats();
    }

    function closeStatsModal() {
        if (dom.statsModal) dom.statsModal.classList.add("hidden");
    }

    /** 把配置状态渲染进设置面板；接口只给掩码，页面拿不到明文 */
    function renderLlm(status) {
        state.llm = status || null;
        state.configured = Boolean(status && status.configured);
        if (!status) return;

        const label = SOURCE_LABEL[status.source] || status.source;
        const parts = [`当前来源：${label}`];
        if (status.apiKeyMasked) parts.push(`密钥 ${status.apiKeyMasked}`);
        if (status.model) parts.push(`模型 ${status.model}`);
        dom.llmStatus.textContent = parts.join(" · ");

        dom.llmBaseUrl.value = status.baseUrl || "";
        dom.llmModel.value = status.model || "";
        dom.llmTemperature.value = String(status.temperature ?? 0.3);
        dom.llmMaxRounds.value = String(status.maxToolRounds ?? 6);
        dom.llmApiKey.value = "";
        dom.llmKeyHint.textContent = status.source === "saved"
            ? "已保存密钥，留空表示不修改。"
            : status.configured
                ? `当前值来自${label}，保存后会覆盖它。`
                : "首次配置必须填写 API Key。";
    }

    function setLlmFeedback(text, type) {
        dom.llmFeedback.textContent = text;
        dom.llmFeedback.classList.remove("hidden", "is-ok", "is-error");
        dom.llmFeedback.classList.add(type === "error" ? "is-error" : "is-ok");
    }

    function openLlmModal() {
        dom.llmModal.classList.remove("hidden");
        dom.llmFeedback.classList.add("hidden");
        void refreshLlm();
    }

    function closeLlmModal() {
        dom.llmModal.classList.add("hidden");
    }

    // ---------- 助手工具选择 ----------

    function toolGroupOf(name) {
        if (name.startsWith("gitstatus_memo")) return "备忘录";
        if (/^gitstatus_project_(start|stop|restart)$/.test(name)) return "项目启停";
        if (name.startsWith("gitstatus_todo") || name.startsWith("gitstatus_category") || name.startsWith("gitstatus_tag")) return "待办";
        if (name.startsWith("gitstatus_project") || name.startsWith("gitstatus_port")) return "项目";
        return "账号与时间";
    }

    function setToolFeedback(text, type) {
        dom.toolFeedback.textContent = text;
        dom.toolFeedback.classList.remove("hidden", "is-ok", "is-error");
        dom.toolFeedback.classList.add(type === "error" ? "is-error" : "is-ok");
    }

    // 折叠只影响浏览体验，不参与保存；分类名稳定，所以按名字记在本地
    const COLLAPSED_GROUPS_KEY = "gitstatus_chat_tool_groups_collapsed";

    let collapsedGroups = (() => {
        try {
            const raw = JSON.parse(localStorage.getItem(COLLAPSED_GROUPS_KEY) || "[]");
            return new Set(Array.isArray(raw) ? raw.map(String) : []);
        } catch {
            return new Set();
        }
    })();

    function persistCollapsedGroups() {
        try {
            localStorage.setItem(COLLAPSED_GROUPS_KEY, JSON.stringify([...collapsedGroups]));
        } catch {
            /* 禁用本地存储时只是不记住折叠状态 */
        }
    }

    function groupInputs(group) {
        return [...group.querySelectorAll("input[data-tool-name]")];
    }

    /** 组头计数与全选框随勾选变化，0 与全开用不同配色区分 */
    function updateGroupCount(group) {
        const inputs = groupInputs(group);
        const enabled = inputs.filter((input) => input.checked).length;
        const badge = group.querySelector(".tool-group-count");
        if (badge) badge.textContent = `${enabled}/${inputs.length}`;
        const check = group.querySelector(".tool-group-check");
        if (check) {
            check.checked = inputs.length > 0 && enabled === inputs.length;
            check.indeterminate = enabled > 0 && enabled < inputs.length;
        }
        group.classList.toggle("is-all", enabled === inputs.length);
        group.classList.toggle("is-none", enabled === 0);
    }

    function refreshGroupCounts() {
        dom.toolPicker.querySelectorAll(".tool-group").forEach(updateGroupCount);
    }

    function setGroupChecks(group, checked) {
        groupInputs(group).forEach((input) => {
            input.checked = checked;
        });
        updateGroupCount(group);
    }

    function setGroupCollapsed(group, label, collapsed) {
        if (collapsed) collapsedGroups.add(label);
        else collapsedGroups.delete(label);
        persistCollapsedGroups();
        group.classList.toggle("is-collapsed", collapsed);
        const toggle = group.querySelector(".tool-group-toggle");
        if (toggle) toggle.setAttribute("aria-expanded", String(!collapsed));
    }

    function openToolModal() {
        dom.toolModal.classList.remove("hidden");
        dom.toolFeedback.classList.add("hidden");
        void refreshTools();
    }

    function closeToolModal() {
        dom.toolModal.classList.add("hidden");
    }

    function renderTools(tools) {
        state.toolCatalog = Array.isArray(tools) ? tools : [];
        dom.toolPicker.replaceChildren();
        if (state.toolCatalog.length === 0) {
            dom.toolPicker.appendChild(node("div", "tool-empty", "当前角色没有可用工具。"));
            return;
        }
        const groups = new Map();
        for (const tool of state.toolCatalog) {
            const label = toolGroupOf(tool.name);
            if (!groups.has(label)) groups.set(label, []);
            groups.get(label).push(tool);
        }
        const order = ["待办", "备忘录", "项目", "项目启停", "账号与时间"];
        const labels = [...groups.keys()].sort((a, b) => {
            const indexA = order.indexOf(a);
            const indexB = order.indexOf(b);
            return (indexA < 0 ? 99 : indexA) - (indexB < 0 ? 99 : indexB);
        });
        for (const label of labels) {
            const collapsed = collapsedGroups.has(label);
            const group = node("div", "tool-group");
            if (collapsed) group.classList.add("is-collapsed");

            // 组头：本组全选框（一个框管全选/全不选）+ 折叠开关 + 分类名 + 启用计数
            const title = node("h4", "tool-group-title");
            const check = document.createElement("input");
            check.type = "checkbox";
            check.className = "tool-group-check";
            check.setAttribute("aria-label", `${label}：全部工具`);
            check.addEventListener("change", () => setGroupChecks(group, check.checked));
            const toggle = node("button", "tool-group-toggle");
            toggle.type = "button";
            toggle.appendChild(node("span", "tool-group-caret", "▾"));
            toggle.appendChild(node("span", "tool-group-name", label));
            toggle.setAttribute("aria-expanded", String(!collapsed));
            toggle.setAttribute("aria-label", label);
            toggle.addEventListener("click", () => setGroupCollapsed(group, label, !collapsedGroups.has(label)));
            title.append(check, toggle, node("span", "tool-group-count"));
            group.appendChild(title);

            const body = node("div", "tool-group-body");
            const inner = node("div", "tool-group-inner");
            for (const tool of groups.get(label)) {
                const row = node("label", "tool-row");
                const input = document.createElement("input");
                input.type = "checkbox";
                input.checked = tool.enabled !== false;
                input.dataset.toolName = tool.name;
                input.addEventListener("change", () => {
                    const owner = input.closest(".tool-group");
                    if (owner) updateGroupCount(owner);
                });
                const main = node("div", "tool-row-main");
                const rowTitle = node("div", "tool-row-title");
                rowTitle.appendChild(document.createTextNode(tool.title || tool.name));
                rowTitle.appendChild(node("span", "tool-row-role", tool.readOnly ? "只读" : "可写"));
                main.appendChild(rowTitle);
                if (tool.description) main.appendChild(node("div", "tool-row-desc", tool.description));
                row.append(input, main);
                inner.appendChild(row);
            }
            body.appendChild(inner);
            group.appendChild(body);
            dom.toolPicker.appendChild(group);
            updateGroupCount(group);
        }
    }

    async function refreshTools() {
        try {
            const response = await Auth.apiFetch("/chat/tools");
            const json = await Auth.parseJson(response);
            if (!response.ok || !json.res) throw new Error(json.message || "读取工具列表失败");
            renderTools(json.tools);
        } catch (error) {
            if (error.status === 401) return;
            dom.toolStatus.textContent = error.message || "读取工具列表失败";
        }
    }

    function setAllToolChecks(checked) {
        dom.toolPicker.querySelectorAll("input[data-tool-name]").forEach((input) => {
            input.checked = checked;
        });
        refreshGroupCounts();
    }

    async function saveTools() {
        const disabled = [...dom.toolPicker.querySelectorAll("input[data-tool-name]")]
            .filter((input) => !input.checked)
            .map((input) => input.dataset.toolName);
        dom.toolSaveBtn.disabled = true;
        try {
            const response = await Auth.apiFetch("/chat/tools", {
                method: "PUT",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ disabled }),
            });
            const json = await Auth.parseJson(response);
            if (!response.ok || !json.res) throw new Error(json.message || "保存失败");
            renderTools(json.tools);
            const enabledCount = state.toolCatalog.filter((tool) => tool.enabled !== false).length;
            setToolFeedback(`已保存：启用 ${enabledCount}/${state.toolCatalog.length} 个工具，下一次对话生效。`, "ok");
            // 同步底部「可用工具」计数
            try {
                const configRes = await Auth.apiFetch("/chat/config");
                const configJson = await Auth.parseJson(configRes);
                if (configRes.ok && configJson.res) {
                    state.tools = configJson.tools || null;
                    updateChatFoot();
                }
            } catch {
                /* 计数刷新失败不影响保存结果 */
            }
        } catch (error) {
            if (error.status === 401) return;
            setToolFeedback(error.message || "保存失败", "error");
        } finally {
            dom.toolSaveBtn.disabled = false;
        }
    }

    async function refreshLlm() {
        try {
            const response = await Auth.apiFetch("/chat/llm");
            const json = await Auth.parseJson(response);
            if (!response.ok || !json.res) throw new Error(json.message || "读取配置失败");
            renderLlm(json.llm);
            updateComposerState();
        } catch (error) {
            if (error.status === 401) return;
            dom.llmStatus.textContent = error.message || "读取配置失败";
        }
    }

    async function saveLlm(event) {
        event.preventDefault();
        dom.llmSaveBtn.disabled = true;
        try {
            const temperatureText = dom.llmTemperature.value.trim();
            const roundsText = dom.llmMaxRounds.value.trim();
            const response = await Auth.apiFetch("/chat/llm", {
                method: "PUT",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    baseUrl: dom.llmBaseUrl.value.trim(),
                    model: dom.llmModel.value.trim(),
                    apiKey: dom.llmApiKey.value.trim(),
                    ...(temperatureText ? { temperature: Number(temperatureText) } : {}),
                    ...(roundsText ? { maxToolRounds: Number(roundsText) } : {}),
                }),
            });
            const json = await Auth.parseJson(response);
            if (!response.ok || !json.res) throw new Error(json.message || "保存失败");
            renderLlm(json.llm);
            updateComposerState();
            updateChatFoot();
            setLlmFeedback("配置已保存，下一次对话立即生效。", "ok");
            hideNotice();
        } catch (error) {
            if (error.status === 401) return;
            setLlmFeedback(error.message || "保存失败", "error");
        } finally {
            dom.llmSaveBtn.disabled = false;
        }
    }

    /** 测试用当前表单值，方便先测再存 */
    async function testLlm() {
        dom.llmTestBtn.disabled = true;
        setLlmFeedback("正在测试连接…", "ok");
        try {
            const response = await Auth.apiFetch("/chat/llm/test", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    baseUrl: dom.llmBaseUrl.value.trim(),
                    model: dom.llmModel.value.trim(),
                    apiKey: dom.llmApiKey.value.trim(),
                }),
            });
            const json = await Auth.parseJson(response);
            if (!response.ok || !json.res) throw new Error(json.message || "测试失败");
            setLlmFeedback(json.message || (json.ok ? "连接正常" : "测试失败"), json.ok ? "ok" : "error");
        } catch (error) {
            if (error.status === 401) return;
            setLlmFeedback(error.message || "测试失败", "error");
        } finally {
            dom.llmTestBtn.disabled = false;
        }
    }

    async function clearLlm() {
        if (!window.confirm("清除页面保存的模型配置？会回退到环境变量或 config/config.json。")) return;
        try {
            const response = await Auth.apiFetch("/chat/llm", { method: "DELETE" });
            const json = await Auth.parseJson(response);
            if (!response.ok || !json.res) throw new Error(json.message || "清除失败");
            renderLlm(json.llm);
            updateComposerState();
            updateChatFoot();
            setLlmFeedback("已清除，当前使用回退配置。", "ok");
        } catch (error) {
            if (error.status === 401) return;
            setLlmFeedback(error.message || "清除失败", "error");
        }
    }

    async function loadConfig() {
        try {
            const [configRes, llmRes] = await Promise.all([
                Auth.apiFetch("/chat/config"),
                Auth.apiFetch("/chat/llm"),
            ]);
            const config = await Auth.parseJson(configRes);
            const llm = await Auth.parseJson(llmRes);
            if (!configRes.ok || !config.res) throw new Error(config.message || "读取助手配置失败");

            state.tools = config.tools || null;
            // renderLlm 会同步 state.configured
            renderLlm(llm && llm.res ? llm.llm : null);
            updateChatFoot();
            updateComposerState();

            if (!state.configured) {
                const canEdit = Boolean(state.user && state.user.role === "admin");
                showNotice(
                    canEdit
                        ? "助手还没接入模型：点右上角齿轮，填写 baseUrl、API Key 与模型名即可。"
                        : "助手还没接入模型：请联系管理员在「AI 助手」页的设置里配置。",
                    "error",
                );
            } else {
                hideNotice();
            }
        } catch (error) {
            if (error.status === 401) return;
            showNotice(error.message || "读取助手配置失败", "error");
        }
    }

    async function loadSessions() {
        try {
            const response = await Auth.apiFetch("/chat/sessions");
            const json = await Auth.parseJson(response);
            if (!response.ok || !json.res) throw new Error(json.message || "加载会话失败");
            state.sessions = Array.isArray(json.sessions) ? json.sessions : [];
            renderSessions();
        } catch (error) {
            if (error.status === 401) return;
            showNotice(error.message || "加载会话失败", "error");
        }
    }

    async function createSession() {
        try {
            const response = await Auth.apiFetch("/chat/sessions", { method: "POST" });
            const json = await Auth.parseJson(response);
            if (!response.ok || !json.res) throw new Error(json.message || "新建会话失败");
            state.sessions.unshift(json.session);
            state.activeId = json.session.id;
            renderSessions();
            renderMessages([]);
            dom.input.focus();
            state.stats = null;
            updateChatFoot();
            return json.session.id;
        } catch (error) {
            if (error.status === 401) return null;
            showNotice(error.message || "新建会话失败", "error");
            return null;
        }
    }

    async function deleteSession(id) {
        if (!window.confirm("删除这个会话及其全部消息？")) return;
        try {
            const response = await Auth.apiFetch(`/chat/sessions/${encodeURIComponent(id)}`, {
                method: "DELETE",
            });
            const json = await Auth.parseJson(response);
            if (!response.ok || !json.res) throw new Error(json.message || "删除失败");
            state.sessions = state.sessions.filter((item) => item.id !== id);
            if (state.activeId === id) {
                state.activeId = null;
                state.stats = null;
                renderMessages([]);
                dom.chatEmpty.classList.add("hidden");
                updateChatFoot();
            }
            renderSessions();
        } catch (error) {
            if (error.status === 401) return;
            showNotice(error.message || "删除会话失败", "error");
        }
    }

    async function selectSession(id) {
        if (state.streaming) {
            showNotice("正在生成回复，先点「停止」再切换会话", "error");
            return;
        }
        state.activeId = id;
        renderSessions();
        try {
            const response = await Auth.apiFetch(`/chat/sessions/${encodeURIComponent(id)}/messages`);
            const json = await Auth.parseJson(response);
            if (!response.ok || !json.res) throw new Error(json.message || "加载消息失败");
            renderMessages(Array.isArray(json.messages) ? json.messages : []);
        } catch (error) {
            if (error.status === 401) return;
            showNotice(error.message || "加载消息失败", "error");
        }
        await loadStats();
    }

    // ---------- SSE ----------

    /** 逐行解析 SSE，按 event 名回调；注释行（心跳）直接忽略 */
    async function consumeSse(response, onEvent) {
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let eventName = "";
        let dataLines = [];

        const flush = () => {
            if (dataLines.length > 0) {
                const raw = dataLines.join("\n");
                let data = null;
                try {
                    data = JSON.parse(raw);
                } catch {
                    data = null;
                }
                if (data !== null) onEvent(eventName || "message", data);
            }
            dataLines = [];
            eventName = "";
        };

        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            let index = buffer.indexOf("\n");
            while (index >= 0) {
                const line = buffer.slice(0, index).replace(/\r$/, "");
                buffer = buffer.slice(index + 1);
                if (line === "") {
                    flush();
                } else if (line.startsWith(":")) {
                    // 心跳
                } else if (line.startsWith("event:")) {
                    eventName = line.slice(6).trim();
                } else if (line.startsWith("data:")) {
                    dataLines.push(line.slice(5).trim());
                }
                index = buffer.indexOf("\n");
            }
        }
        flush();
    }

    // ---------- 发送 ----------

    /** 表单提交入口：文字与附件至少要有一个 */
    function submitComposer() {
        if (state.streaming || state.uploading > 0) return;
        const text = dom.input.value.trim();
        const ready = state.attachments.filter((item) => item.status === "ready" && item.id > 0);
        if (!text && ready.length === 0) return;
        dom.input.value = "";
        dom.input.style.height = "auto";
        void sendMessage(text, ready);
    }

    async function sendMessage(text, attachments) {
        if (!state.user) {
            showNotice("请先登录后再使用助手", "error");
            return;
        }
        if (!state.configured) {
            showNotice("后端尚未配置 LLM，无法发送", "error");
            return;
        }
        const files = Array.isArray(attachments) ? attachments : [];
        const attachmentIds = files
            .map((item) => Number(item.id))
            .filter((id) => Number.isInteger(id) && id > 0);
        if (!state.activeId) {
            const id = await createSession();
            if (!id) return;
        }

        hideNotice();
        const sessionId = state.activeId;
        dom.chatEmpty.classList.add("hidden");
        dom.messages.appendChild(buildUserMessage(text, files));
        scrollToBottom(true);

        // 流式占位：先建好气泡和工具容器，后面原地更新
        const wrap = node("div", "msg is-assistant");
        wrap.append(node("span", "msg-role", "助手"));
        const tools = node("div", "msg-tools");
        wrap.appendChild(tools);
        const bubble = node("div", "msg-bubble md is-pending");
        wrap.appendChild(bubble);
        dom.messages.appendChild(wrap);
        scrollToBottom(true);

        const pending = new Map();
        // 本轮仍然挂着等待的确认卡片；流结束时统一置为失效
        const confirmCards = [];
        let textBuffer = "";
        let finished = false;
        let paintedAt = 0;
        let paintTimer = 0;

        // 流式增量最多 60ms 重绘一次：每个 delta 都整体解析 markdown，长回复会明显卡顿
        const paintBubble = (force) => {
            const now = Date.now();
            if (!force && now - paintedAt < 60) {
                if (!paintTimer) {
                    paintTimer = window.setTimeout(() => {
                        paintTimer = 0;
                        paintBubble(true);
                    }, 60);
                }
                return;
            }
            paintedAt = now;
            paintMarkdown(bubble, textBuffer);
        };

        state.streaming = true;
        state.controller = new AbortController();
        updateComposerState();

        try {
            const response = await Auth.apiFetch(
                `/chat/sessions/${encodeURIComponent(sessionId)}/messages`,
                {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ content: text, attachmentIds }),
                    signal: state.controller.signal,
                },
            );
            if (!response.ok) {
                const json = await Auth.parseJson(response);
                throw new Error(json.message || `请求失败（${response.status}）`);
            }

            // 服务端已接收：把已发送的附件从输入区移除（可能还有其他上传中的）
            if (files.length > 0) {
                const sentKeys = new Set(files.map((item) => item.key));
                state.attachments = state.attachments.filter((item) => !sentKeys.has(item.key));
                renderAttachments();
                updateComposerState();
            }

            await consumeSse(response, (event, data) => {
                if (event === "delta") {
                    textBuffer += String(data.text || "");
                    paintBubble(false);
                    scrollToBottom(false);
                    return;
                }
                if (event === "tool_call") {
                    const card = buildToolCard({
                        name: data.name,
                        title: data.title,
                        arguments: data.arguments,
                    });
                    tools.appendChild(card.details);
                    pending.set(data.id, card);
                    scrollToBottom(false);
                    return;
                }
                if (event === "tool_result") {
                    const card = pending.get(data.id);
                    if (!card) return;
                    card.details.classList.remove("is-pending");
                    card.details.classList.add(data.isError ? "is-error" : "is-ok");
                    card.status.textContent = data.isError ? "失败" : "完成";
                    card.resultPre.textContent = String(data.content || "");
                    card.details.open = Boolean(data.isError);
                    scrollToBottom(false);
                    return;
                }
                if (event === "confirm_request") {
                    const confirm = buildConfirmCard(data, sessionId);
                    confirmCards.push(confirm);
                    tools.appendChild(confirm.node);
                    scrollToBottom(false);
                    return;
                }
                if (event === "done") {
                    finished = true;
                    bubble.classList.remove("is-pending");
                    // 用服务端落库的数据重绘，保证展示与历史一致
                    wrap.replaceWith(
                        buildAssistantMessage({
                            content: data.content || "",
                            toolCalls: data.toolCalls || [],
                            interrupted: data.interrupted === true,
                            usage: data.usage || null,
                            cacheHitRate: data.cacheHitRate ?? null,
                        }),
                    );
                    scrollToBottom(false);
                    void loadSessions();
                    void loadStats();
                    return;
                }
                if (event === "error") {
                    finished = true;
                    bubble.classList.remove("is-pending");
                    if (textBuffer) paintBubble(true);
                    else bubble.textContent = "";
                    showNotice(String(data.message || "生成失败"), "error");
                    if (!textBuffer && tools.childElementCount === 0) {
                        wrap.remove();
                    }
                }
            });

            if (!finished) {
                bubble.classList.remove("is-pending");
                if (textBuffer) {
                    paintBubble(true);
                } else {
                    bubble.textContent = "（没有收到回复）";
                }
            }
        } catch (error) {
            bubble.classList.remove("is-pending");
            if (error.name === "AbortError") {
                // 主动停止：服务端已把已生成内容落库，刷新一次会话内容
                paintMarkdown(bubble, textBuffer);
                if (textBuffer) {
                    wrap.appendChild(node("div", "msg-interrupted", "已停止生成"));
                }
                await selectSession(sessionId);
            } else if (error.status === 401) {
                window.location.href = "/pages/index.html";
            } else {
                showNotice(error.message || "发送失败", "error");
                if (!textBuffer) wrap.remove();
            }
        } finally {
            if (paintTimer) {
                window.clearTimeout(paintTimer);
                paintTimer = 0;
            }
            // 流结束（含中断）后还没点的确认一律失效，避免留下能点但服务端已不等的卡片
            for (const confirm of confirmCards) confirm.expire();
            state.streaming = false;
            state.controller = null;
            updateComposerState();
        }
    }

    // ---------- 事件与初始化 ----------

    function bindEvents() {
        dom.newSessionBtn.addEventListener("click", () => void createSession());

        dom.llmSettingsBtn.addEventListener("click", () => openLlmModal());
        dom.toolsBtn.addEventListener("click", () => openToolModal());
        dom.toolCloseBtn.addEventListener("click", () => closeToolModal());
        dom.toolModal.addEventListener("click", (event) => {
            if (event.target === dom.toolModal) closeToolModal();
        });
        dom.toolAllBtn.addEventListener("click", () => setAllToolChecks(true));
        dom.toolNoneBtn.addEventListener("click", () => setAllToolChecks(false));
        dom.toolSaveBtn.addEventListener("click", () => void saveTools());
        dom.statsBtn.addEventListener("click", () => openStatsModal());
        dom.statsCloseBtn.addEventListener("click", () => closeStatsModal());
        dom.statsModal.addEventListener("click", (event) => {
            if (event.target === dom.statsModal) closeStatsModal();
        });
        dom.llmCloseBtn.addEventListener("click", () => closeLlmModal());
        dom.llmForm.addEventListener("submit", (event) => void saveLlm(event));
        dom.llmTestBtn.addEventListener("click", () => void testLlm());
        dom.llmClearBtn.addEventListener("click", () => void clearLlm());
        dom.llmModal.addEventListener("click", (event) => {
            if (event.target === dom.llmModal) closeLlmModal();
        });
        document.addEventListener("keydown", (event) => {
            if (event.key === "Escape") {
                closeLlmModal();
                closeToolModal();
                closeStatsModal();
            }
        });

        dom.composer.addEventListener("submit", (event) => {
            event.preventDefault();
            submitComposer();
        });

        // 附件：点选、拖入窗口、粘贴图片都进同一个上传入口
        dom.attachBtn.addEventListener("click", () => dom.attachInput.click());
        dom.attachInput.addEventListener("change", () => {
            if (dom.attachInput.files) void addFiles(dom.attachInput.files);
            dom.attachInput.value = "";
        });
        dom.input.addEventListener("paste", (event) => {
            const files = event.clipboardData && event.clipboardData.files;
            if (files && files.length > 0) {
                event.preventDefault();
                void addFiles(files);
            }
        });

        const dropZone = dom.messages.closest(".chat-main") || document.body;
        let dragDepth = 0;
        dropZone.addEventListener("dragenter", (event) => {
            if (!dragHasFiles(event)) return;
            event.preventDefault();
            dragDepth += 1;
            dom.dropMask.classList.remove("hidden");
        });
        dropZone.addEventListener("dragover", (event) => {
            if (!dragHasFiles(event)) return;
            event.preventDefault();
            if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
        });
        dropZone.addEventListener("dragleave", () => {
            dragDepth = Math.max(0, dragDepth - 1);
            if (dragDepth === 0) dom.dropMask.classList.add("hidden");
        });
        dropZone.addEventListener("drop", (event) => {
            if (!dragHasFiles(event)) return;
            event.preventDefault();
            dragDepth = 0;
            dom.dropMask.classList.add("hidden");
            const files = event.dataTransfer && event.dataTransfer.files;
            if (files && files.length > 0) void addFiles(files);
        });
        // 拖到窗口外面松手时清掉遮罩
        window.addEventListener("dragend", () => {
            dragDepth = 0;
            dom.dropMask.classList.add("hidden");
        });
        // 阻止浏览器默认行为：否则拖到页面空白处会直接打开文件、丢掉当前会话
        window.addEventListener("dragover", (event) => {
            if (dragHasFiles(event)) event.preventDefault();
        });
        window.addEventListener("drop", (event) => {
            if (dragHasFiles(event)) event.preventDefault();
        });

        dom.stopBtn.addEventListener("click", () => {
            if (state.controller) state.controller.abort();
        });

        dom.input.addEventListener("input", () => {
            dom.input.style.height = "auto";
            dom.input.style.height = `${Math.min(dom.input.scrollHeight, 160)}px`;
        });

        dom.input.addEventListener("keydown", (event) => {
            // 中文输入法选词时的 Enter 不能当发送
            if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
                event.preventDefault();
                dom.composer.requestSubmit();
            }
        });

        dom.chatEmpty.addEventListener("click", (event) => {
            const item = event.target.closest("li[data-prompt]");
            if (!item) return;
            dom.input.value = item.dataset.prompt || "";
            dom.input.focus();
        });
    }

    async function init() {
        bindEvents();
        updateComposerState();

        const user = await Auth.loadCurrentUser();
        state.user = user;
        dom.chatUser.textContent = user
            ? `${user.username} · ${ROLE_LABEL[user.role] || user.role}`
            : "未登录";
        dom.navAccountLink.classList.toggle("hidden", !user);
        // 模型配置是全局资源，只有管理员能看到设置入口；工具选择每个账号独立，登录即可
        dom.llmSettingsBtn.classList.toggle("hidden", !user || user.role !== "admin");
        dom.toolsBtn.classList.toggle("hidden", !user);
        dom.statsBtn.classList.toggle("hidden", !user);
        dom.chatFoot.textContent = user ? "正在读取助手配置…" : "—";

        if (!user) {
            dom.chatEmpty.classList.remove("hidden");
            dom.chatEmpty.replaceChildren();
            dom.chatEmpty.append(
                node("strong", "", "请先登录"),
                node("span", "", "AI 助手会以你的账号身份调用接口，需要先登录才能使用。"),
            );
            const link = node("a", "btn btn-primary", "前往登录");
            link.href = "/pages/index.html";
            link.style.marginTop = "12px";
            link.style.display = "inline-block";
            dom.chatEmpty.appendChild(link);
            updateComposerState();
            return;
        }

        await loadConfig();
        await loadSessions();
        updateComposerState();

        // 默认选中最近一个会话；没有就保持空态
        if (state.sessions.length > 0) {
            await selectSession(state.sessions[0].id);
        }
        dom.input.focus();
    }

    init();
})();
