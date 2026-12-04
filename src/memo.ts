import crypto from "crypto";
import express from "express";
import fs from "fs";
import multer from "multer";
import path from "path";
import type Database from "better-sqlite3";

/**
 * 备忘录模块：单表存储 Markdown 文本，按更新时间倒序返回。
 * 读取对所有登录账号开放，写操作要求读写及以上角色（沿用 todo / projects 的约定）。
 * kind = 'pdf' 的备忘录没有正文，PDF 原件落盘，打开时只读预览（浏览器自带查看器）。
 */

/** PDF 原件的落盘目录，与待办附件同一套约定：只存 uuid 命名的文件，路径不出后端 */
const memoFilesDir = path.resolve("./src/output/memo-files");
/** 不做单文件大小上限（整本扫描版书籍动辄几百 MB），只给孤儿文件留一小时宽限期 */
const ORPHAN_PDF_GRACE_MS = 60 * 60 * 1000;

type MemoKind = "md" | "pdf";

type MemoRow = {
    id: number;
    title: string;
    content: string;
    folder: string;
    kind: MemoKind;
    file_name: string;
    file_stored: string;
    file_size: number;
    created_by: number | null;
    created_at: string;
    updated_at: string;
};

type MemoDto = {
    id: number;
    title: string;
    content: string;
    folder: string;
    kind: MemoKind;
    fileName: string;
    fileSize: number;
    fileUrl: string;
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
            kind TEXT NOT NULL DEFAULT 'md',
            file_name TEXT NOT NULL DEFAULT '',
            file_stored TEXT NOT NULL DEFAULT '',
            file_size INTEGER NOT NULL DEFAULT 0,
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

    // 兼容旧库：PDF 备忘录是后加的能力，缺哪列补哪列，老数据一律按 Markdown 处理
    const memoColumns = db.prepare("PRAGMA table_info(memos)").all() as Array<{ name: string }>;
    const addMemoColumn = (name: string, definition: string): void => {
        if (!memoColumns.some((column) => column.name === name)) {
            db.exec(`ALTER TABLE memos ADD COLUMN ${definition}`);
        }
    };
    addMemoColumn("kind", "kind TEXT NOT NULL DEFAULT 'md'");
    addMemoColumn("file_name", "file_name TEXT NOT NULL DEFAULT ''");
    addMemoColumn("file_stored", "file_stored TEXT NOT NULL DEFAULT ''");
    addMemoColumn("file_size", "file_size INTEGER NOT NULL DEFAULT 0");

    if (!fs.existsSync(memoFilesDir)) fs.mkdirSync(memoFilesDir, { recursive: true });

    // 没有大小上限、又改成边收边写盘，中断的上传会在目录里留下没人认领的半截文件；
    // 启动时按库里的引用清一遍。带一小时宽限期，避开正在写入或正在恢复中的文件
    const sweepOrphanPdfs = (): void => {
        const referenced = new Set(
            (
                db.prepare("SELECT file_stored FROM memos WHERE file_stored <> ''").all() as Array<{
                    file_stored: string;
                }>
            ).map((row) => path.basename(row.file_stored))
        );
        const deadline = Date.now() - ORPHAN_PDF_GRACE_MS;
        for (const name of fs.readdirSync(memoFilesDir)) {
            if (referenced.has(name) || !name.toLowerCase().endsWith(".pdf")) continue;
            try {
                if (fs.statSync(path.join(memoFilesDir, name)).mtimeMs > deadline) continue;
                fs.rmSync(path.join(memoFilesDir, name), { force: true });
                logInfo(`[memos] removed orphan pdf ${name}`);
            } catch (error) {
                logError(`[memos] failed to inspect orphan pdf ${name}`, error);
            }
        }
    };
    sweepOrphanPdfs();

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
        `INSERT INTO memos (title, content, folder, kind, file_name, file_stored, file_size, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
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

    const toDto = (row: MemoRow): MemoDto => {
        const kind: MemoKind = row.kind === "pdf" ? "pdf" : "md";
        return {
            id: row.id,
            title: row.title,
            content: row.content,
            folder: row.folder || "",
            kind,
            fileName: row.file_name || "",
            fileSize: Number(row.file_size) || 0,
            // PDF 原件走带鉴权的读取接口，前端取回 blob 再交给浏览器查看器
            fileUrl: kind === "pdf" && row.file_stored ? `${apiPrefix}/memos/files/${row.id}` : "",
            createdBy: row.created_by ?? null,
            createdAt: row.created_at,
            updatedAt: row.updated_at,
        };
    };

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

    // PDF 上传：只认 PDF，避免这个入口被当成通用文件仓库。
    // 不设大小上限，所以用 diskStorage 边收边写盘——几百 MB 的扫描版书走内存中转
    // 会整份压在进程里，多设备同时传就更吃不下。文件名在这里就定成 uuid，后续只认领
    const pdfUpload = multer({
        storage: multer.diskStorage({
            destination: (_req, _file, cb) => cb(null, memoFilesDir),
            filename: (_req, _file, cb) => cb(null, `${crypto.randomUUID()}.pdf`)
        }),
        limits: { files: 1 },
        fileFilter: (_req, file, cb) => {
            const name = String(file.originalname || "").toLowerCase();
            if (file.mimetype === "application/pdf" || name.endsWith(".pdf")) {
                cb(null, true);
                return;
            }
            cb(new MemoError(400, "只支持 PDF 文件"));
        }
    }).single("file");

    const runPdfUpload = (req: express.Request, res: express.Response): Promise<void> =>
        new Promise((resolve, reject) => {
            pdfUpload(req, res, (error: unknown) => {
                if (error) reject(error);
                else resolve();
            });
        });

    /** 只取 basename，库里存的本来就是 uuid 文件名，顺带堵死路径拼接 */
    const memoFilePath = (storedName: string): string => path.join(memoFilesDir, path.basename(storedName));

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

    // ---------- PDF 备忘录：上传与只读预览 ----------
    memoRouter.post("/files", async (req, res) => {
        let storedName = "";
        let inserted = false;
        try {
            const request = req as AuthedRequest;
            await runPdfUpload(req, res);
            const file = req.file;
            if (!file) throw new MemoError(400, "请选择 PDF 文件");
            // 边收边写盘，文件已经在目录里了；先认领名字，后面任何一步失败都要清掉
            storedName = file.filename;
            const originalName = String(file.originalname || "未命名 PDF")
                .replace(/\s+/g, " ")
                .trim()
                .slice(0, 255);
            // 标题留空时用去掉扩展名的文件名，和 Markdown 备忘录取正文首行当标题的思路一致
            const title = parseTitle(req.body?.title, originalName.replace(/\.pdf$/i, "") || "未命名备忘录");
            const folder = parseFolder(req.body?.folder);
            const now = formatDateTime();
            const info = insertMemoStmt.run(
                title,
                "",
                folder,
                "pdf",
                originalName,
                storedName,
                file.size,
                request.user?.userId ?? null,
                now,
                now
            );
            inserted = true;
            const row = getMemoStmt.get(Number(info.lastInsertRowid)) as MemoRow;
            ensureFolder(folder);
            logInfo(
                `[memos] created pdf memo ${row.id} (${originalName}, ${file.size} bytes) by ${request.user?.username || "unknown"}`
            );
            res.status(201).json({ res: true, memo: toDto(row) });
        } catch (error) {
            // multer 在流被写坏之前就已经把 uuid 文件名挂到 req.file 上了，
            // 半截文件也在这儿一并收掉，不必等下次启动的孤儿清理
            const partial = req.file?.filename;
            if (!storedName && partial) storedName = partial;
            // 建行失败就清掉刚落盘的文件；已经建行的话保留，交给删除接口清理
            if (storedName && !inserted) {
                try {
                    fs.rmSync(memoFilePath(storedName), { force: true });
                } catch {
                    logError(`[memos] failed to remove orphan pdf ${storedName}`);
                }
            }
            fail(res, error);
        }
    });

    // 只回 kind='pdf' 且确实有文件的记录，文件名取自库里的 uuid，不接受外部拼接
    memoRouter.get("/files/:id", (req, res) => {
        try {
            const id = Number(req.params.id);
            if (!Number.isInteger(id) || id <= 0) throw new MemoError(400, "无效的备忘录 ID");
            const row = getMemoStmt.get(id) as MemoRow | undefined;
            if (!row || row.kind !== "pdf" || !row.file_stored) throw new MemoError(404, "PDF 不存在");
            const fullPath = memoFilePath(row.file_stored);
            let fileSize = 0;
            try {
                fileSize = fs.statSync(fullPath).size;
            } catch {
                throw new MemoError(404, "PDF 文件已丢失，请重新上传");
            }
            res.setHeader("X-Content-Type-Options", "nosniff");
            res.setHeader("Cache-Control", "private, max-age=3600");
            res.setHeader("Content-Type", "application/pdf");
            // 给上长度，浏览器自带查看器才能显示加载进度
            res.setHeader("Content-Length", String(fileSize));
            // inline 让浏览器自带的查看器直接渲染，中文文件名走 RFC 5987 编码
            res.setHeader(
                "Content-Disposition",
                `inline; filename*=UTF-8''${encodeURIComponent(row.file_name || `${row.id}.pdf`)}`
            );
            const stream = fs.createReadStream(fullPath);
            stream.on("error", () => {
                logError(`[memos] failed to stream pdf of memo ${id}`);
                res.destroy();
            });
            stream.pipe(res);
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
                "md",
                "",
                "",
                0,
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
            // PDF 备忘录没有正文：忽略传入的 content，这类记录只允许改标题与分组
            const content =
                row.kind === "pdf" || req.body?.content === undefined
                    ? row.content
                    : parseContent(req.body.content);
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
            const row = getMemoStmt.get(id) as MemoRow | undefined;
            if (!row) throw new MemoError(404, "备忘录不存在");
            deleteMemoStmt.run(id);
            // 行没了 PDF 原件就是孤儿文件，顺手清理；删文件失败只记日志，不回滚删除
            if (row.kind === "pdf" && row.file_stored) {
                try {
                    fs.rmSync(memoFilePath(row.file_stored), { force: true });
                } catch {
                    logError(`[memos] failed to remove pdf file of memo ${id}`);
                }
            }
            logInfo(`[memos] deleted ${id}`);
            res.json({ res: true });
        } catch (error) {
            fail(res, error);
        }
    });

    app.use(`${apiPrefix}/memos`, memoRouter);
};
