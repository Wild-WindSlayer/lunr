# 数据模型与关键概念

这份文档回答三个问题：**数据长什么样**、**每个字段什么意思**、**怎么用才对**。

## 目录

- [一、最核心的三个概念](#一最核心的三个概念)
  - [sessionId：记忆隔离边界](#sessionid记忆隔离边界)
  - [一轮对话：encode 的输入单位](#一轮对话encode-的输入单位)
  - [消息数组：保留 role 与顺序](#消息数组保留-role-与顺序)
- [二、核心数据结构](#二核心数据结构)
  - [Episode（情景记忆条目）](#episode情景记忆条目)
  - [SemanticFact（语义事实）](#semanticfact语义事实)
  - [Edge（概念图边）](#edge概念图边)
  - [Conflict（事实冲突）](#conflict事实冲突)
  - [AuditEntry（审计记录）](#auditentry审计记录)
  - [RecalledMemory（召回结果）](#recalledmemory召回结果)
- [三、输入类型与调用约定](#三输入类型与调用约定)
  - [EncodeInput](#encodeinput)
  - [RecallInput](#recallinput)
  - [BrainMemoryConfig](#brainmemoryconfig)
- [四、SQLite 表结构](#四sqlite-表结构)
- [五、常见误区](#五常见误区)

---

## 一、最核心的三个概念

### sessionId：记忆隔离边界

`sessionId` 是一个**字符串标签**，不是引擎创建或管理的对象。它类似网页 AI 的"对话"概念：

- **编码时**：写进 `Episode.sessionId`，标记这条记忆属于哪个对话
- **巩固时**：写进 `facts` / `edges` / `conflicts` 的 `session_id`，图也按会话隔离
- **召回时**：
  - 传了 `sessionId` → 只从该对话的记忆和图里找（隔离）
  - 不传 → 跨所有对话找（全局知识）

引擎不创建、不销毁、不维护"当前会话"。宿主（dsh 或你的应用）在开新对话时生成一个新的字符串（如 UUID）传进来，记忆就自动隔离。

```ts
// 新对话 → 新 sessionId → 记忆隔离
await memory.encode({ sessionId: 'conv-001', messages: [...] })
await memory.encode({ sessionId: 'conv-002', messages: [...] })

// 只召回 conv-001 的记忆
await memory.recall({ text: '挂号', sessionId: 'conv-001' })

// 跨所有对话召回（全局知识）
await memory.recall({ text: '挂号' })
```

**仿生对应**：不同场景的记忆（在公司聊的 vs 在家聊的）用不同 sessionId 隔离；跨场景的通用知识用不传 sessionId 的召回，或巩固后的 `facts` 表。

### 一轮对话：encode 的输入单位

**`encode()` 必须在"一轮对话完成后"调用，不能在用户输入时就调用。**

原因：只输入时编码，信息是残缺的——不知道助手做了什么决定、给了什么建议、工具结果如何。而"情景记忆"是**事件摘要**，事件必须完整才有意义。半个事件存进去，召回出来是残缺的，反而污染记忆。

正确用法：

```ts
// ✅ 用户说完 + 助手回复完 → 完整往返
await memory.encode({
  sessionId: 'conv-001',
  messages: [
    { role: 'user', text: '我左下牙隐裂了，想挂省口腔的号' },
    { role: 'assistant', text: '好的，牙体牙髓科的放号时间是...' },
  ],
})

// ❌ 只有用户输入 → 残缺事件
await memory.encode({
  sessionId: 'conv-001',
  messages: [{ role: 'user', text: '我牙疼' }],
})
```

**谁来触发**：引擎是被动的，触发时机由宿主决定。在 dsh 里，正确挂载点是监听 `session/event` 的 `assistant/message` 或 `step/end`，在一轮结束时触发。

**大小约束**：`encode()` 内部的三次 LLM 调用（编码、线索抽取、重构判断）都接收完整的 `messages`，没有 token 截断。调用方必须保证传入的是"一轮"，不是整个会话历史。

### 消息数组：保留 role 与顺序

引擎内部与 LLM 通信用**结构化消息数组**（`ChatMessage[]`），不拼接字符串。每条消息保留 `role`（system / user / assistant）和原始顺序，LLM 能看清对话结构。

```ts
// 内部表示
type ChatMessage = { role: 'system' | 'user' | 'assistant'; content: string }

// encode 的实际请求: [system 指令, user 引导, ...对话逐条]
[
  { role: 'system', content: ENCODE_SYSTEM_PROMPT },
  { role: 'user', content: 'Extract one episodic memory from this conversation turn:' },
  { role: 'user', content: '我左下牙隐裂了...' },
  { role: 'assistant', content: '好的，我帮你查...' },
]
```

这样做的好处：不丢角色信息、不需要手工 `[USER]` 标记、没有分隔符歧义（比如文本里本身有空格）。

---

## 二、核心数据结构

### Episode（情景记忆条目）

一条情景记忆 = 一个浓缩事件 + 权重元数据。

| 字段 | 类型 | 含义 | 仿生对应 |
|---|---|---|---|
| `id` | string(uuid) | 唯一标识 | — |
| `sessionId` | string | 所属对话（隔离边界） | 场景 |
| `createdAt` | number | 创建时间戳（ms） | 编码时刻 |
| `sceneSummary` | string | 带场景的浓缩事件摘要 | 情景记忆的"画面" |
| `entities` | string[] | 命名的实体/概念/地点/人物 | 语义节点 |
| `cueTags` | string[] | 检索线索标签（用户以后可能用什么词回想） | 提取线索 |
| `baseWeight` | 0~1 | 初始重要程度（LLM 评估） | 突触初始强度 |
| `emotionBias` | 0~1 | 情绪强度（LLM 评估） | 杏仁核加权 |
| `replayCount` | number | 被成功唤起的次数 | 赫布法则 |
| `lastActivate` | number | 最近一次被唤起的时间戳（ms） | 最近激活时间 |
| `status` | `'active' \| 'cold' \| 'consolidated'` | 生命周期状态 | 可唤起性 |
| `consolidated` | boolean | 是否已局部巩固到语义网络 | 海马→皮层局部绑定标记 |
| `globalConsolidated` | boolean | 是否已插入概念图（图插入完成后置 true） | 皮层整合标记 |
| `version` | number | 版本号（重构合并时 +1） | 记忆重构的版本链 |
| `supersedes` | string \| null | 指向被取代的旧版本 id | 版本链指针 |
| `fullContent` | string \| undefined | 本轮对话原文（JSON 消息数组），存 SQLite `full_content` 列 | 情景的"细节层" |
| `worthRemembering` | boolean | 是否值得记忆（过滤结果） | 注意力过滤 |

**摘要 + 原文分离**：`sceneSummary` 是浓缩摘要（用于检索/图联想/排序），`fullContent` 是完整原文（用于按需展开细节）。对应人脑的两阶段回忆——先浮现梗概，被追问时才展开细节。默认 `recall()` 不返回原文（省 token），`includeFull: true` 或 `getFullContent(id)` 可取。重构合并时新旧原文拼接成时间线。

**status 三态**：
- `active` — 常规召回池
- `cold` — 冷归档，权重低于阈值，不再常规召回（但不删除）
- `consolidated` — 已提炼成语义事实，迁入皮层

**版本链**：重构合并时不修改旧条目，而是新建 `version+1` 的条目，`supersedes` 指向旧 id。旧版本保留在审计链中，但从召回池排除（`queryByTags` 用 `NOT EXISTS` 排除被取代的条目）。

### SemanticFact（语义事实）

从多条情景记忆提炼出来的抽象知识，脱离具体场景，长期稳定。

| 字段 | 类型 | 含义 |
|---|---|---|
| `id` | string(uuid) | 唯一标识 |
| `subject` | string | 主体实体 |
| `predicate` | string | 关系（如 `has_condition`、`need_department`） |
| `object` | string | 客体实体或值 |
| `confidence` | 0~1 | 置信度（多条情景支持的强度） |
| `sourceEpisodes` | string[] | 支撑该事实的 episode id 列表 |
| `createdAt` / `updatedAt` | number | 创建/更新时间戳 |

例：`用户 --[has_condition(0.9)]--> 左下牙隐裂`，sourceEpisodes 指向多次聊牙隐裂的情景。

### Edge（概念图边）

概念图的连接，用于联想遍历。

| 字段 | 类型 | 含义 |
|---|---|---|
| `from` / `to` | string | 起点/终点节点（通常是实体或事实的 subject/object） |
| `relation` | string | 关系类型 |
| `weight` | 0~1 | 边权重（突触连接强度） |
| `createdAt` | number | 创建时间戳 |

联想时从线索节点出发做**扩散激活**（Spreading Activation）：种子注入激活值，沿边逐轮扩散，每跳乘边权重和衰减系数（0.6），低于阈值（0.05）停止扩散，多轮迭代到收敛（最多 4 轮）。一个节点被多路径激活时取最大值而非累加。相关度 = `fact.confidence × 激活强度 × exp(-距离×0.5)`，`path` 字段记录最强激活路径。

### Conflict（事实冲突）

巩固时检测到"同 subject+predicate，object 不同"就记一条冲突，**不自动覆盖**。

**单值 vs 多值关系**：不是所有关系都适用"一 subject 一 object"——
- **单值**（`lives_in`、`has_condition` 等）：同键不同值 = 真冲突（如先住天河后改越秀）
- **多值**（`treated_by`、`visited`、`prefers`、`has_appointment` 等）：同一主体可有多个值（多个医生/医院/偏好），按 `(subject, predicate, object)` 三元组判重，**不记冲突**

| 字段 | 类型 | 含义 |
|---|---|---|
| `id` | string(uuid) | 唯一标识 |
| `factId` | string | 冲突涉及的已有事实 id |
| `subject` / `predicate` | string | 冲突的事实键 |
| `existingObject` | string | 旧值 |
| `proposedObject` | string | 新值 |
| `existingConfidence` / `proposedConfidence` | 0~1 | 新旧置信度 |
| `status` | `'pending' \| 'resolved' \| 'superseded'` | 状态 |
| `resolution` | string \| null | 决议方式（`take-existing` / `take-proposed` / `custom:xxx`） |
| `createdAt` / `resolvedAt` | number \| null | 创建/决议时间戳 |

通过 `conflicts(status?)` 查看，`resolveConflict(id, choice, customObject?)` 决议。

### AuditEntry（审计记录）

每次对记忆的操作都留痕，构成完整审计链。

| 字段 | 类型 | 含义 |
|---|---|---|
| `episodeId` | string | 相关 episode |
| `version` | number | 该 episode 的版本 |
| `action` | enum | `created` / `recalled` / `revised` / `decayed` / `archived` / `consolidated` |
| `content` | string | 操作详情（JSON 字符串） |
| `createdAt` | number | 时间戳 |

通过 `history(episodeId)` 查看某条记忆的完整版本历史。

### RecalledMemory（召回结果）

| 字段 | 类型 | 含义 |
|---|---|---|
| `episode` | Episode \| undefined | 命中的情景记忆（来自 `cue-match`） |
| `fact` | SemanticFact \| undefined | 命中的语义事实（来自 `graph-association`） |
| `relevance` | number | 相关度分数 |
| `reason` | string | 召回来源（`graph-association` / `cue-match`） |
| `path` | string[] \| undefined | 图联想路径（可选） |
| `fullContent` | string \| undefined | 原文（`includeFull=true` 时带出） |

---

## 三、输入类型与调用约定

### EncodeInput

```ts
interface EncodeInput {
  sessionId: string
  messages: Array<{ role: 'user' | 'assistant'; text: string }>
}
```

- `messages` 必须是**一轮完整对话**（user + assistant 往返），不是用户输入，也不是整个会话历史
- 消息按时间顺序排列，role 标注发言者
- 返回 `Episode | undefined`（`worthRemembering=false` 时返回 undefined）

### RecallInput

```ts
interface RecallInput {
  text: string              // 当前用户输入（唤起线索）
  sessionId?: string        // 传则限定该对话，不传则跨所有对话
  maxTokens?: number        // 注入 token 预算，默认 800
  maxResults?: number       // 最多返回条数，默认不限制（只由 maxTokens 控制）
  includeFull?: boolean     // 是否带出原文 fullContent，默认 false（省 token）
}
```

### BrainMemoryConfig

```ts
interface BrainMemoryConfig {
  dbPath: string                        // SQLite 文件路径
  llm: {
    apiKey: string
    baseURL?: string                    // 默认 https://api.deepseek.com
    model: string
    timeoutMs?: number                  // 单次请求超时，默认 300000ms
    maxTokens?: number                  // 限制输出 token，防推理模型超时
    extraBody?: Record<string, unknown> // 透传 OpenAI 兼容参数（如关推理字段）
  }
  decay?: {
    lambda?: number                     // 衰减常数，默认 0.01（半衰期约 69 天）
    coldThreshold?: number              // 冷归档阈值，默认 0.05
    emotionK?: number                   // 情绪加权系数，默认 0.5
  }
}
```

---

## 四、SQLite 表结构

| 表 | 用途 | 关键索引 |
|---|---|---|
| `episodes` | 情景记忆条目 | `session_id`、`status`、`base_weight`；排除被 supersede 的用 `NOT EXISTS` 子查询 |
| `facts` | 语义事实 | `session_id`、`(subject, predicate)` 用于冲突检测 |
| `edges` | 概念图边 | `session_id`；主键 `(session_id, from_id, to_id, relation)` |
| `audit` | 审计记录 | `episode_id` |
| `conflicts` | 事实冲突 | `session_id`、`status` |

所有实体/标签数组用 JSON 字符串存 TEXT 列，配合 SQLite 的 `json_each` 做标签检索。底层是 Node 26 内置 `node:sqlite` 的 `DatabaseSync`，单文件、零依赖。

---

## 五、常见误区

| 误区 | 正确理解 |
|---|---|
| `encode()` 应该在用户输入时调用 | ❌ 必须在一轮对话完成（user + assistant 都有）后调用 |
| `sessionId` 由引擎管理 | ❌ 引擎只当字符串标签，宿主负责生成和隔离 |
| 传了 `sessionId` 是"创建会话" | ❌ 只是过滤条件，不创建任何东西 |
| 知识图谱是全局共享的 | ❌ `facts` / `edges` / `conflicts` 都带 `session_id`，按会话隔离 |
| 重构合并会修改旧记忆 | ❌ 新建版本条目 + `supersedes` 指向旧版，旧版保留在审计链但退出召回池 |
| 冲突会自动覆盖 | ❌ 记为 `pending` 冲突，必须 `resolveConflict()` 决议 |
| 冷归档 = 删除 | ❌ 只是 `status='cold'` 退出常规召回，数据还在 |
| `messages` 可以塞整个会话历史 | ❌ 会超 LLM 上下文，必须只传一轮 |
