import express from "express";
import type Database from "better-sqlite3";

/**
 * 备忘录模块：单表存储 Markdown 文本，按更新时间倒序返回。
 * 读取对所有登录账号开放，写操作要求读写及以上角色（沿用 todo / projects 的约定）。
 */

type MemoRow = {
    id: number;
    title: string;
    content: string;
    folder: string;
    created_by: number | null;
    created_at: string;
    updated_at: string;
};

type MemoDto = {
    id: number;
    title: string;
    content: string;
    folder: string;
    createdBy: number | null;
    createdAt: string;
    updatedAt: string;
};

type AuthedRequest = express.Request & {
    user?: { userId: number; username: string; role: string };
};

type MemoFolderRow = {
    name: string;
    parent: string;
    sort_order: number;
    created_at: string;
    updated_at: string;
};

export type MemoFeatureOptions = {
    db: Database.Database;
    apiPrefix: string;
    authMiddleware: express.RequestHandler;
    requireWrite: express.RequestHandler;
    logInfo: (message: string) => void;
    logError: (message: string, error?: unknown) => void;
};

class MemoError extends Error {
    status: number;

    constructor(status: number, message: string) {
        super(message);
        this.status = status;
    }
}

const MEMO_CONTENT_LIMIT = 500_000;

const formatDateTime = (date = new Date()): string => {
    const pad = (value: number) => String(value).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
};

const parseTitle = (input: unknown, fallback = ""): string => {
    const title = String(input ?? "").replace(/\s+/g, " ").trim();
    if (title.length > 200) throw new MemoError(400, "标题不能超过 200 个字符");
    return title || fallback;
};

const parseContent = (input: unknown): string => {
    const content = String(input ?? "").replace(/\r\n/g, "\n");
    if (content.length > MEMO_CONTENT_LIMIT) {
        throw new MemoError(400, "内容过长，单篇备忘录不能超过 50 万字符");
    }
    return content;
};

const parseFolder = (input: unknown): string => {
    const folder = String(input ?? "").trim().replace(/\s+/g, " ");
    if (folder.length > 80) throw new MemoError(400, "分组名称不能超过 80 个字符");
    return folder;
};

const parseFolderName = (input: unknown): string => {
    const folder = parseFolder(input);
    if (!folder) throw new MemoError(400, "请输入分组名称");
    return folder;
};

export const registerMemoFeature = (
    app: express.Express,
    options: MemoFeatureOptions
): void => {
    const { db, apiPrefix, authMiddleware, requireWrite, logInfo, logError } = options;

    db.exec(`
        CREATE TABLE IF NOT EXISTS memos (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            title TEXT NOT NULL,
            content TEXT NOT NULL DEFAULT '',
            folder TEXT NOT NULL DEFAULT '',
            created_by INTEGER,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_memos_updated_at ON memos(updated_at);

        CREATE TABLE IF NOT EXISTS memo_folders (
            name TEXT PRIMARY KEY,
            parent TEXT NOT NULL DEFAULT '',
            sort_order INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
    `);

    // 兼容旧库：分组层级是后加字段
    const folderColumns = db.prepare("PRAGMA table_info(memo_folders)").all() as Array<{ name: string }>;
    if (!folderColumns.some((column) => column.name === "parent")) {
        db.exec("ALTER TABLE memo_folders ADD COLUMN parent TEXT NOT NULL DEFAULT ''");
    }

    const memoRouter = express.Router();
    memoRouter.use(authMiddleware);
    memoRouter.use((req, res, next) => {
        if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") {
            next();
            return;
        }
        requireWrite(req, res, next);
    });

    const listMemosStmt = db.prepare(
        "SELECT * FROM memos ORDER BY updated_at DESC, id DESC"
    );
    const getMemoStmt = db.prepare("SELECT * FROM memos WHERE id = ?");
    const insertMemoStmt = db.prepare(
        `INSERT INTO memos (title, content, folder, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`
    );
    const updateMemoStmt = db.prepare(
        "UPDATE memos SET title = ?, content = ?, folder = ?, updated_at = ? WHERE id = ?"
    );
    const deleteMemoStmt = db.prepare("DELETE FROM memos WHERE id = ?");
    const listFoldersStmt = db.prepare(
        "SELECT * FROM memo_folders ORDER BY sort_order, name COLLATE NOCASE, name"
    );
    const getFolderStmt = db.prepare("SELECT * FROM memo_folders WHERE name = ?");
    const insertFolderStmt = db.prepare(
        "INSERT OR IGNORE INTO memo_folders (name, parent, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?)"
    );
    const nextFolderOrderStmt = db.prepare(
        "SELECT COALESCE(MAX(sort_order), 0) + 10 AS next_order FROM memo_folders"
    );
    const renameFolderStmt = db.prepare(
        "UPDATE memo_folders SET name = ?, updated_at = ? WHERE name = ?"
    );
    const updateFolderParentStmt = db.prepare(
        "UPDATE memo_folders SET parent = ?, updated_at = ? WHERE name = ?"
    );
    const updateChildrenParentStmt = db.prepare(
        "UPDATE memo_folders SET parent = ?, updated_at = ? WHERE parent = ?"
    );
    const deleteFolderStmt = db.prepare("DELETE FROM memo_folders WHERE name = ?");
    const moveFolderMemosStmt = db.prepare(
        "UPDATE memos SET folder = ?, updated_at = ? WHERE folder = ?"
    );

    const toDto = (row: MemoRow): MemoDto => ({
        id: row.id,
        title: row.title,
        content: row.content,
        folder: row.folder || "",
        createdBy: row.created_by ?? null,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
    });

    const toFolderDto = (row: MemoFolderRow) => ({
        name: row.name,
        parent: row.parent || "",
        sortOrder: Number(row.sort_order) || 0,
    });

    const nextFolderSortOrder = (): number => {
        const row = nextFolderOrderStmt.get() as { next_order?: number } | undefined;
        return Number(row?.next_order) || 10;
    };

    const ensureFolder = (name: string, parent = ""): void => {
        if (!name) return;
        const now = formatDateTime();
        insertFolderStmt.run(name, parent, nextFolderSortOrder(), now, now);
    };

    // 取分组及其全部后代（用于级联删除、防循环移动）
    const collectFolderSubtree = (name: string): string[] => {
        const rows = listFoldersStmt.all() as MemoFolderRow[];
        const childrenMap = new Map<string, string[]>();
        for (const row of rows) {
            const parent = row.parent || "";
            if (!childrenMap.has(parent)) childrenMap.set(parent, []);
            childrenMap.get(parent)!.push(row.name);
        }
        const result: string[] = [];
        const queue = [name];
        const seen = new Set<string>();
        while (queue.length) {
            const current = queue.shift()!;
            if (seen.has(current)) continue;
            seen.add(current);
            result.push(current);
            for (const child of childrenMap.get(current) || []) queue.push(child);
        }
        return result;
    };

    const isFolderDescendant = (candidate: string, ancestor: string): boolean => {
        let current = (getFolderStmt.get(candidate) as MemoFolderRow | undefined)?.parent || "";
        const seen = new Set<string>();
        while (current) {
            if (current === ancestor) return true;
            if (seen.has(current)) return false;
            seen.add(current);
            current = (getFolderStmt.get(current) as MemoFolderRow | undefined)?.parent || "";
        }
        return false;
    };

    const parseFolderParent = (input: unknown): string => {
        const parent = parseFolder(input);
        if (parent && !getFolderStmt.get(parent)) {
            throw new MemoError(400, "上级分组不存在");
        }
        return parent;
    };

    // 旧数据只有 memos.folder 字符串，补一份分组记录
    const legacyFolders = db
        .prepare("SELECT DISTINCT folder FROM memos WHERE TRIM(folder) <> ''")
        .all() as Array<{ folder: string }>;
    for (const row of legacyFolders) ensureFolder(row.folder);

    const renameMemoFolder = db.transaction(
        (oldName: string, name: string, parent: string): void => {
            const now = formatDateTime();
            renameFolderStmt.run(name, now, oldName);
            updateFolderParentStmt.run(parent, now, name);
            updateChildrenParentStmt.run(name, now, oldName);
            moveFolderMemosStmt.run(name, now, oldName);
        }
    );

    const moveMemoFolder = db.transaction((name: string, parent: string): void => {
        updateFolderParentStmt.run(parent, formatDateTime(), name);
    });

    const removeMemoFolder = db.transaction((name: string): void => {
        const names = collectFolderSubtree(name);
        const now = formatDateTime();
        for (const folderName of names) {
            deleteFolderStmt.run(folderName);
            moveFolderMemosStmt.run("", now, folderName);
        }
    });

    const fail = (res: express.Response, error: unknown): void => {
        if (error instanceof MemoError) {
            res.status(error.status).json({ res: false, message: error.message });
            return;
        }
        logError("[memos] request failed", error);
        res.status(500).json({ res: false, message: "备忘录操作失败，请查看服务端日志" });
    };

    memoRouter.get("/", (_req, res) => {
        const rows = listMemosStmt.all() as MemoRow[];
        res.json({ res: true, memos: rows.map(toDto) });
    });

    // ---------- 分组 ----------
    memoRouter.get("/folders", (_req, res) => {
        const rows = listFoldersStmt.all() as MemoFolderRow[];
        res.json({ res: true, folders: rows.map(toFolderDto) });
    });

    memoRouter.post("/folders", (req, res) => {
        try {
            const name = parseFolderName(req.body?.name);
            const parent = parseFolderParent(req.body?.parent);
            if (getFolderStmt.get(name)) throw new MemoError(409, "已存在同名分组");
            const now = formatDateTime();
            insertFolderStmt.run(name, parent, nextFolderSortOrder(), now, now);
            const row = getFolderStmt.get(name) as MemoFolderRow;
            logInfo(`[memos] created folder ${name}${parent ? ` under ${parent}` : ""}`);
            res.status(201).json({ res: true, folder: toFolderDto(row) });
        } catch (error) {
            fail(res, error);
        }
    });

    memoRouter.patch("/folders", (req, res) => {
        try {
            const oldName = parseFolderName(req.body?.name);
            const folder = getFolderStmt.get(oldName) as MemoFolderRow | undefined;
            if (!folder) throw new MemoError(404, "分组不存在");
            const name = req.body?.newName === undefined ? oldName : parseFolderName(req.body.newName);
            const currentParent = folder.parent || "";
            const parent = req.body?.parent === undefined ? currentParent : parseFolderParent(req.body.parent);
            if (parent && (parent === oldName || isFolderDescendant(parent, oldName))) {
                throw new MemoError(400, "不能把分组移动到自身或其子分组下");
            }
            if (name !== oldName) {
                if (getFolderStmt.get(name)) throw new MemoError(409, "已存在同名分组");
                renameMemoFolder(oldName, name, parent);
                logInfo(`[memos] renamed folder ${oldName} -> ${name}`);
            } else if (parent !== currentParent) {
                moveMemoFolder(name, parent);
                logInfo(`[memos] moved folder ${name} -> ${parent || "root"}`);
            }
            const row = getFolderStmt.get(name) as MemoFolderRow;
            res.json({ res: true, folder: toFolderDto(row) });
        } catch (error) {
            fail(res, error);
        }
    });

    memoRouter.delete("/folders", (req, res) => {
        try {
            const name = parseFolderName(req.query?.name);
            if (!getFolderStmt.get(name)) throw new MemoError(404, "分组不存在");
            removeMemoFolder(name);
            logInfo(`[memos] removed folder ${name}`);
            res.json({ res: true });
        } catch (error) {
            fail(res, error);
        }
    });

    memoRouter.post("/", (req, res) => {
        try {
            const request = req as AuthedRequest;
            const title = parseTitle(req.body?.title, "未命名备忘录");
            const content = parseContent(req.body?.content);
            const folder = parseFolder(req.body?.folder);
            const now = formatDateTime();
            const info = insertMemoStmt.run(
                title,
                content,
                folder,
                request.user?.userId ?? null,
                now,
                now
            );
            const row = getMemoStmt.get(Number(info.lastInsertRowid)) as MemoRow;
            ensureFolder(folder);
            logInfo(`[memos] created ${row.id} by ${request.user?.username || "unknown"}`);
            res.status(201).json({ res: true, memo: toDto(row) });
        } catch (error) {
            fail(res, error);
        }
    });

    memoRouter.patch("/:id", (req, res) => {
        try {
            const id = Number(req.params.id);
            if (!Number.isInteger(id) || id <= 0) throw new MemoError(400, "无效的备忘录 ID");
            const row = getMemoStmt.get(id) as MemoRow | undefined;
            if (!row) throw new MemoError(404, "备忘录不存在");
            const title =
                req.body?.title === undefined
                    ? row.title
                    : parseTitle(req.body.title, "未命名备忘录");
            const content =
                req.body?.content === undefined ? row.content : parseContent(req.body.content);
            const folder = req.body?.folder === undefined ? row.folder : parseFolder(req.body.folder);
            updateMemoStmt.run(title, content, folder, formatDateTime(), id);
            ensureFolder(folder);
            const updated = getMemoStmt.get(id) as MemoRow;
            res.json({ res: true, memo: toDto(updated) });
        } catch (error) {
            fail(res, error);
        }
    });

    memoRouter.delete("/:id", (req, res) => {
        try {
            const id = Number(req.params.id);
            if (!Number.isInteger(id) || id <= 0) throw new MemoError(400, "无效的备忘录 ID");
            const info = deleteMemoStmt.run(id);
            if (!info.changes) throw new MemoError(404, "备忘录不存在");
            logInfo(`[memos] deleted ${id}`);
            res.json({ res: true });
        } catch (error) {
            fail(res, error);
        }
    });

    app.use(`${apiPrefix}/memos`, memoRouter);
};
