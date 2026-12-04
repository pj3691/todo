/**
 * 整机数据迁移。
 *
 * 迁移包内容（不含静态资源与日志）：
 * - database/gitstatus.db     VACUUM INTO 生成的一致性快照
 * - files/todo-images/**      待办图片与附件
 * - files/chat-uploads/**     对话附件暂存目录
 * - files/pet-assets/**       桌宠角色素材
 * - files/memo-files/**       备忘录的 PDF 原件
 * - files/llm-credentials.json 页面保存的模型配置
 * - config/config.json        站点配置（JWT 密钥、代理开关等）
 * - manifest.json             清单与业务数据统计
 *
 * 导入流程：解包到临时目录 → 校验清单与数据库 → 自动备份现有数据 →
 * 事务内用 ATTACH 整库替换 → 恢复文件目录。任何一步失败都不会动现有数据。
 */
import crypto from "crypto";
import fs from "fs";
import path from "path";
import express from "express";
import multer from "multer";
import AdmZip from "adm-zip";
import Database from "better-sqlite3";

export type MigrateFeatureOptions = {
  db: Database.Database;
  apiPrefix: string;
  authMiddleware: express.RequestHandler;
  requireAdmin: express.RequestHandler;
  /** 运行时数据目录：src/output */
  outputDir: string;
  /** 配置文件：config/config.json */
  configPath: string;
  logInfo: (message: string) => void;
  logError: (message: string, error?: unknown) => void;
};

/** 需要随迁移包一起搬运的运行时目录与文件 */
const DATA_DIRS = ["todo-images", "chat-uploads", "pet-assets", "memo-files"];
const DATA_FILES = ["llm-credentials.json"];
/** 统计用表与中文名 */
const COUNT_TABLES: Array<[string, string]> = [
  ["users", "用户"],
  ["todos", "待办"],
  ["memos", "备忘录"],
  ["repositories", "Git 仓库"],
  ["blog_posts", "博客"],
  ["projects", "项目"],
  ["chat_sessions", "AI 会话"],
];

const MIGRATION_APP = "gitstatus";
const MIGRATION_KIND = "migration";
const MIGRATION_VERSION = 1;
const BACKUP_KEEP = 2;

const pad = (value: number): string => String(value).padStart(2, "0");

const stamp = (date = new Date()): string =>
  `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;

const formatBytes = (bytes: number): string => {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
};

const dirSize = (dir: string): number => {
  if (!fs.existsSync(dir)) return 0;
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) total += dirSize(full);
    else if (entry.isFile()) total += fs.statSync(full).size;
  }
  return total;
};

const copyDir = (source: string, target: string): void => {
  fs.rmSync(target, { recursive: true, force: true });
  if (!fs.existsSync(source)) {
    fs.mkdirSync(target, { recursive: true });
    return;
  }
  fs.cpSync(source, target, { recursive: true });
};

/** SQLite 字符串字面量转义，VACUUM INTO / ATTACH 只能拼字符串 */
const sqlString = (value: string): string => `'${value.replace(/'/g, "''")}'`;

/** 表名等标识符统一用双引号包裹 */
const sqlIdent = (value: string): string => `"${value.replace(/"/g, '""')}"`;

class MigrateError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "MigrateError";
    this.status = status;
  }
}

const dbTables = (db: Database.Database): string[] =>
  (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as Array<{ name: string }>)
    .map((row) => row.name);

const tableColumns = (db: Database.Database, table: string): string[] =>
  (db.prepare(`PRAGMA table_info(${sqlIdent(table)})`).all() as Array<{ name: string }>)
    .map((row) => row.name);

const countOf = (db: Database.Database, table: string): number | null => {
  try {
    const row = db.prepare(`SELECT COUNT(*) AS total FROM ${sqlIdent(table)}`).get() as { total?: number };
    return Number(row?.total) || 0;
  } catch {
    return null;
  }
};

const countsOf = (db: Database.Database): Record<string, number | null> => {
  const result: Record<string, number | null> = {};
  for (const [table] of COUNT_TABLES) result[table] = countOf(db, table);
  return result;
};

const isSafeEntryName = (name: string): boolean => {
  const normalized = name.replace(/\\/g, "/");
  if (!normalized || normalized.startsWith("/")) return false;
  if (/^[A-Za-z]:/.test(normalized)) return false;
  return !normalized.split("/").includes("..");
};

type Manifest = {
  app?: string;
  kind?: string;
  version?: number;
  exportedAt?: string;
  counts?: Record<string, number | null>;
  groups?: string[];
  files?: string[];
  config?: boolean;
};

export const registerMigrateFeature = (
  app: express.Express,
  options: MigrateFeatureOptions
): void => {
  const { db, apiPrefix, authMiddleware, requireAdmin, outputDir, configPath, logInfo, logError } = options;

  const tmpRoot = path.join(outputDir, "migration-tmp");
  const backupRoot = path.join(outputDir, "migration-backups");
  fs.mkdirSync(tmpRoot, { recursive: true });

  const dbPath = path.join(outputDir, "gitstatus.db");

  const snapshotDatabase = (targetFile: string): void => {
    fs.mkdirSync(path.dirname(targetFile), { recursive: true });
    if (fs.existsSync(targetFile)) fs.rmSync(targetFile, { force: true });
    db.exec(`VACUUM INTO ${sqlString(targetFile)}`);
  };

  const cleanupDir = (dir: string): void => {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* 临时目录清理失败不影响主流程 */
    }
  };

  /** 备份当前数据：数据库快照 + 文件目录 + 配置；只保留最近几次 */
  const backupCurrentData = (): string => {
    const dir = path.join(backupRoot, stamp());
    fs.mkdirSync(dir, { recursive: true });
    snapshotDatabase(path.join(dir, "gitstatus.db"));
    for (const name of DATA_DIRS) {
      copyDir(path.join(outputDir, name), path.join(dir, "files", name));
    }
    for (const name of DATA_FILES) {
      const source = path.join(outputDir, name);
      if (fs.existsSync(source)) fs.copyFileSync(source, path.join(dir, "files", name));
    }
    if (fs.existsSync(configPath)) {
      fs.mkdirSync(path.join(dir, "config"), { recursive: true });
      fs.copyFileSync(configPath, path.join(dir, "config", "config.json"));
    }
    // 只保留最近 BACKUP_KEEP 份
    const backups = fs
      .readdirSync(backupRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort()
      .reverse();
    for (const name of backups.slice(BACKUP_KEEP)) {
      cleanupDir(path.join(backupRoot, name));
    }
    return dir;
  };

  const router = express.Router();
  router.use(authMiddleware);
  router.use(requireAdmin);

  /** 迁移概况：业务数据条数与磁盘占用 */
  router.get("/info", (_req, res) => {
    try {
      const dirs = DATA_DIRS.map((name) => {
        const dir = path.join(outputDir, name);
        return { name, exists: fs.existsSync(dir), bytes: dirSize(dir) };
      });
      const files = DATA_FILES.map((name) => {
        const file = path.join(outputDir, name);
        return { name, exists: fs.existsSync(file), bytes: fs.existsSync(file) ? fs.statSync(file).size : 0 };
      });
      const dbBytes = fs.existsSync(dbPath) ? fs.statSync(dbPath).size : 0;
      const totalBytes = dbBytes + dirs.reduce((sum, item) => sum + item.bytes, 0)
        + files.reduce((sum, item) => sum + item.bytes, 0);
      res.json({
        res: true,
        counts: countsOf(db),
        countsLabels: Object.fromEntries(COUNT_TABLES),
        database: { bytes: dbBytes },
        dirs,
        files,
        config: { exists: fs.existsSync(configPath) },
        totalBytes,
        backups: fs.existsSync(backupRoot)
          ? fs.readdirSync(backupRoot, { withFileTypes: true })
              .filter((entry) => entry.isDirectory())
              .map((entry) => entry.name)
              .sort()
              .reverse()
              .slice(0, BACKUP_KEEP)
          : [],
      });
    } catch (error) {
      logError("[migrate] info failed", error);
      res.status(500).json({ res: false, message: "读取迁移概况失败" });
    }
  });

  /** 导出迁移包：数据库快照 + 文件目录 + 配置，一次性下载 */
  router.get("/export", (_req, res) => {
    const workDir = path.join(tmpRoot, `export-${crypto.randomUUID()}`);
    let finished = false;
    const finish = (): void => {
      if (finished) return;
      finished = true;
      cleanupDir(workDir);
    };
    try {
      fs.mkdirSync(workDir, { recursive: true });
      const snapshot = path.join(workDir, "gitstatus.db");
      snapshotDatabase(snapshot);

      const zip = new AdmZip();
      const groups: string[] = [];
      for (const name of DATA_DIRS) {
        const dir = path.join(outputDir, name);
        groups.push(name);
        if (fs.existsSync(dir)) zip.addLocalFolder(dir, `files/${name}`);
        // 空目录也要能在目标机器上恢复出来
        zip.addFile(`files/${name}/.keep`, Buffer.alloc(0));
      }
      const files: string[] = [];
      for (const name of DATA_FILES) {
        const file = path.join(outputDir, name);
        if (!fs.existsSync(file)) continue;
        zip.addLocalFile(file, "files");
        files.push(name);
      }
      const includeConfig = fs.existsSync(configPath);
      if (includeConfig) zip.addLocalFile(configPath, "config");

      const manifest: Manifest = {
        app: MIGRATION_APP,
        kind: MIGRATION_KIND,
        version: MIGRATION_VERSION,
        exportedAt: new Date().toISOString(),
        counts: countsOf(db),
        groups,
        files,
        config: includeConfig,
      };
      zip.addFile("manifest.json", Buffer.from(JSON.stringify(manifest, null, 2), "utf-8"));
      zip.addLocalFile(snapshot, "database");

      const zipPath = path.join(workDir, "migration.zip");
      zip.writeZip(zipPath);
      const filename = `gitstatus-migration-${stamp()}.zip`;
      logInfo(`[migrate] export ${filename} (${formatBytes(fs.statSync(zipPath).size)})`);
      res.download(zipPath, filename, (error) => {
        if (error) logError("[migrate] export download failed", error);
        finish();
      });
    } catch (error) {
      finish();
      logError("[migrate] export failed", error);
      if (!res.headersSent) res.status(500).json({ res: false, message: "导出迁移包失败" });
    }
  });

  const upload = multer({
    storage: multer.diskStorage({
      destination: (_req, _file, cb) => {
        fs.mkdirSync(tmpRoot, { recursive: true });
        cb(null, tmpRoot);
      },
      filename: (_req, _file, cb) => cb(null, `import-${Date.now()}-${crypto.randomUUID()}.zip`),
    }),
    limits: { fileSize: 1024 * 1024 * 1024 },
  });

  /** 导入迁移包：校验 → 备份 → 事务整库替换 → 恢复文件 */
  router.post("/import", upload.single("file"), (req, res) => {
    const uploadedPath = req.file?.path || "";
    const workDir = path.join(tmpRoot, `import-${crypto.randomUUID()}`);
    const cleanup = (): void => {
      cleanupDir(workDir);
      if (uploadedPath) {
        try {
          fs.rmSync(uploadedPath, { force: true });
        } catch {
          /* 忽略 */
        }
      }
    };
    const fail = (status: number, message: string): void => {
      cleanup();
      res.status(status).json({ res: false, message });
    };

    try {
      if (req.body?.confirm !== "REPLACE") {
        fail(400, "导入会覆盖全部业务数据，请在确认框勾选后再提交");
        return;
      }
      if (!uploadedPath || !fs.existsSync(uploadedPath)) {
        fail(400, "没有收到迁移包文件");
        return;
      }

      const zip = new AdmZip(uploadedPath);
      fs.mkdirSync(workDir, { recursive: true });
      const staging = path.join(workDir, "staging");
      for (const entry of zip.getEntries()) {
        const name = entry.entryName.replace(/\\/g, "/");
        if (!isSafeEntryName(name)) {
          fail(400, `迁移包内包含非法路径：${entry.entryName}`);
          return;
        }
        const dest = path.join(staging, ...name.split("/"));
        if (entry.isDirectory) {
          fs.mkdirSync(dest, { recursive: true });
          continue;
        }
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, entry.getData());
      }

      const manifestPath = path.join(staging, "manifest.json");
      if (!fs.existsSync(manifestPath)) {
        fail(400, "迁移包缺少 manifest.json，可能不是 GitStatus 导出的包");
        return;
      }
      const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf-8")) as Manifest;
      if (manifest.app !== MIGRATION_APP || manifest.kind !== MIGRATION_KIND) {
        fail(400, "迁移包格式不匹配：请使用本系统导出的迁移包");
        return;
      }

      const stagedDbPath = path.join(staging, "database", "gitstatus.db");
      if (!fs.existsSync(stagedDbPath)) {
        fail(400, "迁移包缺少 database/gitstatus.db");
        return;
      }

      // 校验来源数据库：能打开、完整、核心表齐全
      const importedDb = new Database(stagedDbPath, { readonly: true, fileMustExist: true });
      let result: Record<string, unknown> | null = null;
      try {
        const integrity = importedDb.prepare("PRAGMA integrity_check").get() as { integrity_check?: string };
        if (integrity?.integrity_check !== "ok") {
          throw new MigrateError(400, "迁移包内数据库完整性校验失败");
        }
        const importedTables = dbTables(importedDb);
        const missing = ["users", "todos"].filter((table) => !importedTables.includes(table));
        if (missing.length > 0) {
          throw new MigrateError(400, `迁移包内数据库缺少核心表：${missing.join("、")}`);
        }

        // 备份现有数据；备份失败就不继续
        const backupDir = backupCurrentData();
        logInfo(`[migrate] backup created at ${backupDir}`);

        const currentTables = dbTables(db);
        const sharedTables = importedTables.filter((table) => currentTables.includes(table));
        // 按列名匹配（忽略顺序）：老库经 ALTER 追加的列与新版 CREATE 的列顺序不同属正常，
        // 只要列集合一致就能安全搬运；真正缺列 / 多列才拒绝
        for (const table of sharedTables) {
          const currentSet = new Set(tableColumns(db, table));
          const importedSet = new Set(tableColumns(importedDb, table));
          const missingInImport = [...currentSet].filter((col) => !importedSet.has(col));
          const extraInImport = [...importedSet].filter((col) => !currentSet.has(col));
          if (missingInImport.length > 0 || extraInImport.length > 0) {
            const parts: string[] = [];
            if (missingInImport.length > 0) parts.push(`迁移包缺少列 ${missingInImport.join("、")}`);
            if (extraInImport.length > 0) parts.push(`迁移包多出列 ${extraInImport.join("、")}`);
            throw new MigrateError(
              400,
              `表 ${table} 的字段与当前版本不一致，无法导入：${parts.join("；")}。请使用相同版本导出的迁移包`
            );
          }
        }

        const beforeCounts = countsOf(db);
        db.pragma("foreign_keys = OFF");
        try {
          db.exec(`ATTACH DATABASE ${sqlString(stagedDbPath)} AS migration_src`);
          try {
            const replaceAll = db.transaction(() => {
              for (const table of currentTables) {
                db.prepare(`DELETE FROM main.${sqlIdent(table)}`).run();
              }
              for (const table of sharedTables) {
                // 显式列清单按名映射，避免列顺序不同导致 SELECT * 串列
                const colList = tableColumns(db, table).map(sqlIdent).join(",");
                db.prepare(
                  `INSERT INTO main.${sqlIdent(table)} (${colList}) SELECT ${colList} FROM migration_src.${sqlIdent(table)}`
                ).run();
              }
            });
            replaceAll();
          } finally {
            db.exec("DETACH DATABASE migration_src");
          }
        } finally {
          db.pragma("foreign_keys = ON");
        }

        // 文件资源：清单里列出的目录整体替换，未列出的保持原样
        const groups = Array.isArray(manifest.groups) && manifest.groups.length > 0
          ? manifest.groups.filter((name) => DATA_DIRS.includes(name))
          : DATA_DIRS;
        for (const name of groups) {
          copyDir(path.join(staging, "files", name), path.join(outputDir, name));
        }
        const files = Array.isArray(manifest.files) ? manifest.files : [];
        for (const name of files) {
          if (!DATA_FILES.includes(name)) continue;
          const source = path.join(staging, "files", name);
          if (fs.existsSync(source)) fs.copyFileSync(source, path.join(outputDir, name));
        }
        let configImported = false;
        if (manifest.config) {
          const source = path.join(staging, "config", "config.json");
          if (fs.existsSync(source)) {
            fs.copyFileSync(source, configPath);
            configImported = true;
          }
        }

        const afterCounts = countsOf(db);
        logInfo(
          `[migrate] imported archive (users ${beforeCounts.users ?? "?"} -> ${afterCounts.users ?? "?"}, `
            + `memos ${beforeCounts.memos ?? "?"} -> ${afterCounts.memos ?? "?"})`
        );
        result = {
          res: true,
          beforeCounts,
          afterCounts,
          groups,
          files,
          configImported,
          backupDir: path.relative(outputDir, backupDir),
          restartRequired: configImported,
          message: configImported
            ? "导入完成。站点配置已覆盖，重启后端后 JWT 密钥等配置才会生效。"
            : "导入完成。",
        };
      } finally {
        importedDb.close();
      }
      cleanup();
      res.json(result as Record<string, unknown>);
    } catch (error) {
      cleanup();
      if (error instanceof MigrateError) {
        logError(`[migrate] import rejected: ${error.message}`);
        if (!res.headersSent) res.status(error.status).json({ res: false, message: error.message });
        return;
      }
      logError("[migrate] import failed", error);
      if (!res.headersSent) {
        res.status(500).json({ res: false, message: error instanceof Error ? error.message : "导入失败" });
      }
    }
  });

  app.use(`${apiPrefix}/admin/migration`, router);
  logInfo(`[migrate] routes registered at ${apiPrefix}/admin/migration`);
};
