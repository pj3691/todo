/**
 * 备忘录域工具。
 *
 * 与待办工具同构：只调 /gitstatus/api/memos 的既有接口，
 * 归属、分组层级、级联删除等规则全部由后端决定。
 */
import { defineTool, type ToolContext, type ToolDefinition } from "../define-tool.js";
import { asArray, asNumber, asRecord, asText } from "./format.js";

const MEMO_CONTENT_EXCERPT = 12000;

const memoChars = (memo: unknown): number => asText(asRecord(memo).content).length;

/** 单条备忘录的一行摘要 */
const memoLine = (value: unknown): string => {
  const memo = asRecord(value);
  const folder = asText(memo.folder) || "未分组";
  const parts = [
    `#${asText(memo.id)} ${asText(memo.title) || "未命名备忘录"}`,
    `分组 ${folder}`,
    `${memoChars(memo)} 字`,
  ];
  const updated = asText(memo.updatedAt);
  if (updated) parts.push(`更新 ${updated}`);
  return parts.join(" · ");
};

/** 查询单个时保留正文，超长截断，避免把整篇大文档灌进上下文 */
const clampMemoContent = (content: string): string =>
  content.length > MEMO_CONTENT_EXCERPT
    ? `${content.slice(0, MEMO_CONTENT_EXCERPT)}\n…（正文过长，已截断；需要时可让用户分段查看）`
    : content;

/** 分组的完整路径，用于列表展示 */
const buildFolderPath = (folders: Array<Record<string, unknown>>): ((name: string) => string) => {
  const parentOf = new Map<string, string>();
  for (const folder of folders) {
    parentOf.set(asText(folder.name), asText(folder.parent));
  }
  const cache = new Map<string, string>();
  const pathOf = (name: string, seen: Set<string>): string => {
    if (!name) return "";
    if (cache.has(name)) return cache.get(name) as string;
    if (seen.has(name)) return name;
    seen.add(name);
    const parent = parentOf.get(name) ?? "";
    const label = parent ? `${pathOf(parent, seen)} / ${name}` : name;
    cache.set(name, label);
    return label;
  };
  return (name) => pathOf(name, new Set());
};

const loadFolders = async (ctx: ToolContext): Promise<Array<Record<string, unknown>>> => {
  const payload = await ctx.api.get("/memos/folders");
  return asArray(asRecord(payload).folders).map((item) => asRecord(item));
};

/** 写入前确认分组存在，避免模型随手敲一个名字就凭空建组 */
const assertFolderExists = async (ctx: ToolContext, name: string): Promise<void> => {
  if (!name) return;
  const folders = await loadFolders(ctx);
  if (!folders.some((folder) => asText(folder.name) === name)) {
    throw new Error(
      `分组「${name}」不存在。请先用 gitstatus_memo_folder_list 查看现有分组；需要新分组时先调用 gitstatus_memo_folder_create。`,
    );
  }
};

/** 把分组树渲染成缩进列表 */
const renderFolderTree = (folders: Array<Record<string, unknown>>): string => {
  if (folders.length === 0) return "还没有分组。";
  const pathOf = buildFolderPath(folders);
  const children = new Map<string, Array<Record<string, unknown>>>();
  const names = new Set(folders.map((folder) => asText(folder.name)));
  for (const folder of folders) {
    const parent = asText(folder.parent);
    const key = names.has(parent) ? parent : "";
    if (!children.has(key)) children.set(key, []);
    children.get(key)?.push(folder);
  }
  const lines: string[] = [];
  const walk = (parent: string, depth: number): void => {
    const list = (children.get(parent) ?? []).slice().sort((a, b) => {
      const orderA = asNumber(a.sortOrder) ?? 0;
      const orderB = asNumber(b.sortOrder) ?? 0;
      return orderA - orderB || asText(a.name).localeCompare(asText(b.name), "zh-CN");
    });
    for (const folder of list) {
      lines.push(`${"  ".repeat(depth)}- ${pathOf(asText(folder.name))}`);
      walk(asText(folder.name), depth + 1);
    }
  };
  walk("", 0);
  return lines.join("\n");
};

const folderLine = (value: unknown): string => {
  const folder = asRecord(value);
  const parent = asText(folder.parent);
  return `- ${asText(folder.name)}${parent ? `（上级：${parent}）` : "（根分组）"}`;
};

export const memoTools: ToolDefinition[] = [
  defineTool({
    name: "gitstatus_memo_list",
    title: "查询备忘录列表",
    description:
      "列出当前账号的备忘录，可按分组、关键词过滤。folder 传空字符串表示只看未分组；不传则返回全部。"
      + "结果按更新时间倒序，正文不会返回，需要正文时再用 gitstatus_memo_get。",
    readOnly: true,
    requiredRole: "readonly",
    parameters: {
      folder: { type: "string", description: "分组名称；传空字符串表示未分组，不传表示全部" },
      search: { type: "string", description: "按标题或正文关键词过滤" },
      limit: { type: "integer", description: "最多返回多少篇，默认 50，最大 200" },
    },
    async run(ctx, args) {
      const payload = await ctx.api.get("/memos");
      const all = asArray(asRecord(payload).memos);
      const keyword = asText(args.search).trim().toLowerCase();
      const folderArg = args.folder;
      let list = all;
      if (typeof folderArg === "string") {
        const target = folderArg.trim();
        list = list.filter((memo) => asText(asRecord(memo).folder) === target);
      }
      if (keyword) {
        list = list.filter((memo) => {
          const record = asRecord(memo);
          return (
            asText(record.title).toLowerCase().includes(keyword)
            || asText(record.content).toLowerCase().includes(keyword)
          );
        });
      }
      const limit = Math.min(Math.max(asNumber(args.limit) ?? 50, 1), 200);
      const shown = list.slice(0, limit);
      const header = list.length === 0
        ? "没有符合条件的备忘录。"
        : `共 ${list.length} 篇，显示 ${shown.length} 篇：`;
      const text = shown.length === 0
        ? header
        : [header, ...shown.map((memo) => `- ${memoLine(memo)}`)].join("\n");
      return {
        text,
        structured: {
          total: list.length,
          memos: shown.map((memo) => {
            const record = asRecord(memo);
            return {
              id: asText(record.id),
              title: asText(record.title),
              folder: asText(record.folder),
              updatedAt: asText(record.updatedAt),
              chars: memoChars(memo),
            };
          }),
        },
      };
    },
  }),

  defineTool({
    name: "gitstatus_memo_get",
    title: "查询单篇备忘录",
    description: "按 id 读取一篇备忘录的完整 Markdown 正文、分组与时间信息。",
    readOnly: true,
    requiredRole: "readonly",
    parameters: {
      id: { type: "integer", required: true, description: "备忘录 id" },
    },
    async run(ctx, args) {
      const id = asNumber(args.id) ?? 0;
      const payload = await ctx.api.get("/memos");
      const memo = asArray(asRecord(payload).memos)
        .map((item) => asRecord(item))
        .find((item) => Number(item.id) === id);
      if (!memo) throw new Error(`备忘录 #${id} 不存在`);
      const content = asText(memo.content);
      const text = [
        memoLine(memo),
        "",
        content ? clampMemoContent(content) : "（空内容）",
      ].join("\n");
      return { text, structured: memo };
    },
  }),

  defineTool({
    name: "gitstatus_memo_create",
    title: "新建备忘录",
    description:
      "新建一篇 Markdown 备忘录。title 必填；folder 必须已存在，传空字符串或省略表示未分组。"
      + "适合把用户口述的笔记、命令速查、资料摘要保存下来。",
    readOnly: false,
    requiredRole: "readwrite",
    parameters: {
      title: { type: "string", required: true, description: "标题，最多 200 字" },
      content: { type: "string", description: "Markdown 正文，可以是空字符串" },
      folder: { type: "string", description: "分组名称，必须已存在；留空表示未分组" },
    },
    async run(ctx, args) {
      const title = asText(args.title).trim();
      if (!title) throw new Error("title 不能为空");
      const folder = asText(args.folder).trim();
      await assertFolderExists(ctx, folder);
      const payload = await ctx.api.post("/memos", {
        title,
        content: asText(args.content),
        folder,
      });
      return {
        text: `已创建备忘录：${memoLine(asRecord(payload).memo)}`,
        structured: payload,
      };
    },
  }),

  defineTool({
    name: "gitstatus_memo_update",
    title: "更新备忘录",
    description:
      "修改一篇备忘录的标题、正文或所在分组。只传需要改的字段；folder 传空字符串表示移出分组。",
    readOnly: false,
    requiredRole: "readwrite",
    parameters: {
      id: { type: "integer", required: true, description: "备忘录 id" },
      title: { type: "string", description: "新标题" },
      content: { type: "string", description: "新的 Markdown 正文（整体覆盖）" },
      folder: { type: "string", description: "新的分组名称；传空字符串表示未分组" },
    },
    async run(ctx, args) {
      const id = asNumber(args.id) ?? 0;
      const body: Record<string, unknown> = {};
      if (args.title !== undefined) body.title = asText(args.title).trim();
      if (args.content !== undefined) body.content = asText(args.content);
      if (args.folder !== undefined) {
        const folder = asText(args.folder).trim();
        await assertFolderExists(ctx, folder);
        body.folder = folder;
      }
      if (Object.keys(body).length === 0) {
        throw new Error("至少要提供 title、content、folder 之一");
      }
      const payload = await ctx.api.patch(`/memos/${id}`, body);
      return {
        text: `已更新备忘录：${memoLine(asRecord(payload).memo)}`,
        structured: payload,
      };
    },
  }),

  defineTool({
    name: "gitstatus_memo_delete",
    title: "删除备忘录",
    description: "按 id 删除一篇备忘录，删除后无法恢复。执行前先用列表确认 id 与标题。",
    readOnly: false,
    requiredRole: "readwrite",
    parameters: {
      id: { type: "integer", required: true, description: "备忘录 id" },
    },
    async run(ctx, args) {
      const id = asNumber(args.id) ?? 0;
      await ctx.api.del(`/memos/${id}`);
      return { text: `已删除备忘录 #${id}`, structured: { id } };
    },
  }),

  defineTool({
    name: "gitstatus_memo_folder_list",
    title: "查询备忘录分组",
    description: "列出全部分组及其层级关系。写入备忘录前如果分组不确定，先调用本工具确认。",
    readOnly: true,
    requiredRole: "readonly",
    parameters: {},
    async run(ctx) {
      const folders = await loadFolders(ctx);
      if (folders.length === 0) {
        return { text: "还没有分组。", structured: { folders: [] } };
      }
      return {
        text: ["分组：", renderFolderTree(folders)].join("\n"),
        structured: {
          folders: folders.map((folder) => ({
            name: asText(folder.name),
            parent: asText(folder.parent),
            sortOrder: asNumber(folder.sortOrder) ?? 0,
          })),
        },
      };
    },
  }),

  defineTool({
    name: "gitstatus_memo_folder_create",
    title: "新建备忘录分组",
    description: "新建一个分组；parent 传空或省略表示根分组，否则必须是已存在的分组名。",
    readOnly: false,
    requiredRole: "readwrite",
    parameters: {
      name: { type: "string", required: true, description: "分组名称，最多 80 字" },
      parent: { type: "string", description: "上级分组名称；留空表示建在根目录" },
    },
    async run(ctx, args) {
      const name = asText(args.name).trim();
      if (!name) throw new Error("name 不能为空");
      const parent = asText(args.parent).trim();
      const payload = await ctx.api.post("/memos/folders", { name, parent });
      return {
        text: `已创建分组：${folderLine(asRecord(payload).folder)}`,
        structured: payload,
      };
    },
  }),

  defineTool({
    name: "gitstatus_memo_folder_update",
    title: "重命名或移动分组",
    description: "修改分组名称或上级分组。newName 改名；parent 调整层级，传空字符串表示移到根目录。",
    readOnly: false,
    requiredRole: "readwrite",
    parameters: {
      name: { type: "string", required: true, description: "现有分组名称" },
      newName: { type: "string", description: "新名称，不传表示不改名" },
      parent: { type: "string", description: "新的上级分组；传空字符串表示移到根目录" },
    },
    async run(ctx, args) {
      const name = asText(args.name).trim();
      if (!name) throw new Error("name 不能为空");
      const body: Record<string, unknown> = { name };
      if (args.newName !== undefined) body.newName = asText(args.newName).trim();
      if (args.parent !== undefined) body.parent = asText(args.parent).trim();
      if (body.newName === undefined && body.parent === undefined) {
        throw new Error("至少要提供 newName 或 parent 之一");
      }
      const payload = await ctx.api.patch("/memos/folders", body);
      return {
        text: `已更新分组：${folderLine(asRecord(payload).folder)}`,
        structured: payload,
      };
    },
  }),

  defineTool({
    name: "gitstatus_memo_folder_delete",
    title: "删除备忘录分组",
    description:
      "删除一个分组及其全部子分组；组内备忘录不会被删除，会移到未分组。执行前先确认分组名称。",
    readOnly: false,
    requiredRole: "readwrite",
    parameters: {
      name: { type: "string", required: true, description: "要删除的分组名称" },
    },
    async run(ctx, args) {
      const name = asText(args.name).trim();
      if (!name) throw new Error("name 不能为空");
      await ctx.api.del("/memos/folders", { name });
      return { text: `已删除分组「${name}」，组内备忘录已移到未分组。`, structured: { name } };
    },
  }),
];
