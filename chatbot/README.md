# lunr-chatbot — 日常闲聊机器人 + 类脑记忆

一个日常聊天机器人，接了 `lunr-memory`（类脑记忆引擎）。核心解决两个问题：
1. **长期记忆**：跨会话记住用户的私有事实（不是 LLM 预训练里的常识）
2. **记忆来不及的问题**：异步编码慢，连续对话时用最近几轮原文兜底

## 目录

- [架构](#架构)
- [核心设计](#核心设计)
- [配置](#配置)
- [运行](#运行)
- [生产部署](#生产部署)
- [文件结构](#文件结构)

## 架构

```
用户输入
   │
   ├─ 1. 会话日志 append（user/message）
   │
   ├─ 2. 召回记忆（memory.recall，可能还没编码完，召回到多少用多少）
   │
   ├─ 3. 组装上下文 = 人格 + 召回记忆 + 最近 N 轮原文（兜底）
   │
   ├─ 4. 调 LLM → 回复
   │
   ├─ 5. 会话日志 append（assistant/message + memory/recalled）
   │
   └─ 6. 异步丢进记忆编码队列（不等待！后台串行 encode）
                                      │
                              凌晨 3 点定时 consolidate + decay
```

## 核心设计

### 1. 完整日志（append-only JSONL）

`data/sessions.jsonl` 每条一行，只追加不修改。事件类型：
`session/start`、`user/message`、`assistant/message`、`memory/recalled`、`memory/encode-queued`、`memory/encoded`、`memory/consolidated`、`memory/decayed`

当前只记录不用（"用不用得上再说"），结构保留完整，将来可用于回放/审计/训练。

### 2. 上下文组装：最近原文兜底

**关键洞察**：encode 要多次调 LLM，耗时较长。用户连续提问时，最近几轮对话的记忆还没插入图，`recall()` 召不回来。

解法：**上下文 = 人格 + 召回记忆 + 最近 N 轮原文**。最近原文直接从会话日志读，保证连续对话不丢上下文；召回记忆负责跨会话的长期事实。冲突时以最近原文为准。

### 3. 异步记忆编码

`MemoryWorker` 维护一个队列：
- 每轮对话结束，把完整往返丢进队列（`enqueue`，不等待）
- 后台每 5 秒检查，串行处理一条（调 `memory.encode()`）
- 编码结果和操作耗时都记进日志

这样对话延迟不受记忆编码影响。

### 4. 定时巩固

默认每天凌晨 3 点（本地时间）执行：
- `consolidate()` — 情景记忆插入概念图
- `decay()` — 权重衰减 + 冷归档

每天只跑一次（用日期 key 去重）。也可以对话中输入 `/consolidate` 手动触发。

**生产化**：队列和上次巩固日期落盘到 `data/worker-state.json`（原子写）。进程重启后自动恢复未编码队列；跨天漏跑时启动即补跑巩固，不需要系统 cron。

## 配置

复制 `.env.example` 为 `.env`，填 API key 和网关：

```bash
cp .env.example .env
```

关键参数：

| 参数 | 默认 | 说明 |
|---|---|---|
| `RECENT_TURNS` | 5 | 最近几轮原文塞进上下文（兜底） |
| `RECALL_MAX_RESULTS` | 10 | 召回记忆条数上限 |
| `RECALL_MAX_TOKENS` | 1500 | 召回记忆 token 预算 |
| `MEMORY_ENABLED` | true | 关掉就纯聊天不记忆 |
| `CONSOLIDATION_HOUR` | 3 | 凌晨几点跑巩固 |

## 运行

### Web 界面（推荐）

```bash
pnpm install
npm run web
```

打开 `http://localhost:3080`。界面功能：
- 顶部输入框切换会话 ID（不同会话记忆隔离）
- "清空显示" 只清屏幕，不删数据
- "巩固记忆" 手动触发 consolidate + decay
- Enter 发送，Shift+Enter 换行
- 每条回复后显示"召回 N 条记忆"提示

### CLI

```bash
npm start              # 默认会话 default
npm start -- alice     # 指定会话 id
```

交互：`exit`/`quit` 退出，`/consolidate` 手动巩固。

数据存在 `data/`（已 gitignore）：
- `data/sessions.jsonl` — 会话日志
- `data/memory.db` — 记忆引擎 SQLite 库
- `data/worker-state.json` — 编码队列 + 巩固日期（重启恢复用）

## 生产部署

编译后跑产物，不依赖 tsx：

```bash
npm run start:prod     # build + node dist/web.js
```

常驻部署（PM2 / systemd / Docker）见 [deploy/README.md](deploy/README.md)。
所有方式都走优雅关闭（SIGTERM → 等在途请求 → 落盘 Worker 状态 → 退出）。
健康检查：`GET /api/health`，返回队列长度、上次巩固日期、运行时长等。

## 文件结构

```
chatbot/
├── src/
│   ├── index.ts           # CLI 入口
│   ├── web.ts             # Web 入口（HTTP + API）
│   ├── chat-engine.ts     # 核心对话引擎（CLI/Web 共用）
│   ├── config.ts          # 配置（.env）
│   ├── session-log.ts     # append-only JSONL 会话日志
│   ├── context.ts         # 上下文组装（人格+记忆+最近原文）
│   ├── memory-worker.ts   # 异步编码队列 + 定时巩固 + 状态落盘
│   └── logger.ts          # 结构化日志
├── public/
│   └── index.html         # 单页聊天界面
├── deploy/
│   ├── README.md          # 部署指南（PM2 / systemd / Docker）
│   └── lunr-chatbot.service
├── Dockerfile
├── .env.example
├── .gitignore
└── README.md
```

依赖 `lunr-memory`（本地 `file:../brainMemory`），不依赖 dsh / Cordis。
