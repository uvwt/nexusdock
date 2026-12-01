// Code generated from scripts/generate-contracts.py by swagger-typescript-api. DO NOT EDIT.
// OpenAPI-SHA256: 50f5a9f915c347820667d02a19240c35454830ad99d2b380a49ee56be984eb3c

/** 与 Nexus 配对的一台 AgentDock 节点。 */
export interface AgentDockNode {
  /** 节点架构。 */
  arch?: string;
  /** 节点声明的 Bridge 协议能力；包含 bridge.capabilities.v1 时按显式能力协商判定。 */
  bridge_capabilities?: string[];
  /** 节点报告的工具能力。 */
  capabilities: string[];
  /**
   * RFC 3339 UTC 时间。
   * @format date-time
   */
  created_at: string;
  /** AgentDock 生成的稳定设备 ID。 */
  device_id: string;
  /** 节点是否允许连接和 Runtime 请求。 */
  enabled: boolean;
  /** Nexus 分配的稳定节点 ID。 */
  id: string;
  /**
   * RFC 3339 UTC 时间。
   * @format date-time
   */
  last_seen_at?: string;
  /**
   * 节点显示名称。
   * @minLength 1
   * @maxLength 100
   */
  name: string;
  /** 节点是否保持反向连接。 */
  online: boolean;
  /** 节点操作系统。 */
  os?: string;
  /** 节点连接协议版本。 */
  protocol_version?: string;
  /** 节点工具契约摘要。 */
  tool_contract_hash?: string;
  /**
   * RFC 3339 UTC 时间。
   * @format date-time
   */
  updated_at: string;
  /** 最近握手的 AgentDock 版本。 */
  version?: string;
}

/** AgentDock 节点列表。 */
export interface AgentDockNodeListResponse {
  /**
   * 节点数量。
   * @min 0
   */
  count: number;
  /** AgentDock 节点。 */
  nodes: AgentDockNode[];
  /** 请求是否成功。 */
  ok: boolean;
}

/** 单个 AgentDock 节点响应。 */
export interface AgentDockNodeResponse {
  /** 与 Nexus 配对的一台 AgentDock 节点。 */
  node: AgentDockNode;
  /** 请求是否成功。 */
  ok: boolean;
}

/** 更新 AgentDock 节点显示信息或启用状态。 */
export interface AgentDockNodeUpdateRequest {
  /** 节点是否启用。 */
  enabled?: boolean;
  /**
   * 节点显示名称。
   * @minLength 1
   * @maxLength 100
   */
  name?: string;
}

/** AgentDock 使用单次码换取固定设备身份。 */
export interface AgentDockPairRequest {
  /**
   * 6 位数字单次配对码。
   * @minLength 1
   */
  code: string;
  /**
   * AgentDock 本地生成的稳定设备 ID。
   * @minLength 8
   * @maxLength 128
   */
  device_id: string;
  /**
   * 节点显示名称。
   * @minLength 1
   * @maxLength 100
   */
  name: string;
}

/** 短时单次 AgentDock 配对码。 */
export interface AgentDockPairingCode {
  /**
   * 6 位数字单次配对码。
   * @pattern ^[0-9]{6}$
   */
  code: string;
  /**
   * RFC 3339 UTC 时间。
   * @format date-time
   */
  expires_at: string;
}

/** AgentDock 配对码响应。 */
export interface AgentDockPairingCodeResponse {
  /** 请求是否成功。 */
  ok: boolean;
  /** 短时单次 AgentDock 配对码。 */
  pairing: AgentDockPairingCode;
}

/** 管理员密码更新请求。 */
export interface AuthCredentialUpdateRequest {
  /**
   * 当前密码。
   * @minLength 1
   * @maxLength 1024
   */
  current: string;
  /**
   * 符合策略的新密码。
   * @minLength 12
   * @maxLength 1024
   */
  next: string;
}

/** 管理员密码更新结果。 */
export interface AuthCredentialUpdateResponse {
  /** 请求是否成功。 */
  ok: boolean;
  /** 是否必须重新登录。 */
  reauthenticate: boolean;
}

/** 管理员登录凭据。 */
export interface AuthLoginRequest {
  /**
   * 管理员密码。
   * @minLength 1
   * @maxLength 1024
   */
  password: string;
  /** 是否创建最长 30 天的记住登录会话。 */
  remember_me?: boolean;
  /**
   * 管理员用户名。
   * @minLength 1
   */
  username: string;
}

/** 管理员认证初始化状态。 */
export interface AuthStatusResponse {
  /** 管理员凭据是否已初始化。 */
  initialized: boolean;
  /** 请求是否成功。 */
  ok: boolean;
}

/** Recall 向量索引摘要。 */
export interface EmbeddingIndexSummary {
  /**
   * 索引文档数量。
   * @min 0
   */
  count: number;
  /**
   * 向量维度。
   * @min 0
   */
  dimension?: number;
  /** 索引使用的嵌入模型。 */
  model: string;
  /**
   * RFC 3339 UTC 时间。
   * @format date-time
   */
  updated_at: string;
}

/** 重建 Recall 向量索引。 */
export interface EmbeddingReindexRequest {
  /**
   * 最多索引条目数。
   * @min 1
   * @max 2000
   */
  max_entries?: number;
  /** 要索引的 Recall 路径前缀。 */
  prefix?: string;
}

/** Recall 向量索引重建结果。 */
export interface EmbeddingReindexResponse {
  /**
   * 索引文档数量。
   * @min 0
   */
  count: number;
  /**
   * 向量维度。
   * @min 0
   */
  dimension?: number;
  /** 嵌入服务是否启用。 */
  enabled: boolean;
  /** 嵌入端点。 */
  endpoint?: string;
  /** 索引文件路径。 */
  index_path: string;
  /** 索引使用的嵌入模型。 */
  model: string;
  /** 请求是否成功。 */
  ok: boolean;
  /** 已索引路径前缀。 */
  prefix: string;
  /**
   * RFC 3339 UTC 时间。
   * @format date-time
   */
  updated_at: string;
}

/** Recall 向量搜索命中。 */
export interface EmbeddingSearchHit {
  /** 命中文档 Frontmatter。 */
  frontmatter?: Record<string, string>;
  /** Recall 相对路径。 */
  path: string;
  /**
   * 余弦相似度。
   * @min -1
   * @max 1
   */
  score: number;
  /** 文档文本片段。 */
  snippet: string;
  /** Markdown 标题。 */
  title?: string;
}

/** 使用 Recall 向量索引执行语义搜索。 */
export interface EmbeddingSearchRequest {
  /**
   * 最大结果数。
   * @min 1
   * @max 50
   */
  max_results?: number;
  /** 可选的 Recall 路径前缀。 */
  prefix?: string;
  /**
   * 语义查询。
   * @minLength 1
   */
  query: string;
}

/** Recall 向量搜索结果。 */
export interface EmbeddingSearchResponse {
  /**
   * 返回命中数量。
   * @min 0
   */
  count: number;
  /** 嵌入服务是否启用。 */
  enabled: boolean;
  /** Recall 向量索引摘要。 */
  index: EmbeddingIndexSummary;
  /** 查询使用的嵌入模型。 */
  model: string;
  /** 请求是否成功。 */
  ok: boolean;
  /** 原始语义查询。 */
  query: string;
  /** 按相似度降序排列的命中。 */
  results: EmbeddingSearchHit[];
}

/** 向量检索与 Embedding 运行时配置。 */
export interface EmbeddingSettingsInput {
  /** 运行时 AI 密钥更新指令；服务永不回显密钥明文。 */
  api_key: RuntimeSecretUpdate;
  /** 是否启用向量检索。 */
  enabled: boolean;
  /** OpenAI 兼容 Embeddings HTTP(S) 地址。 */
  endpoint: string;
  /** Embedding 模型名称。 */
  model: string;
  /**
   * Embedding 请求超时秒数。
   * @min 1
   * @max 300
   */
  timeout_seconds: number;
}

/** 已脱敏的向量检索运行时配置。 */
export interface EmbeddingSettingsView {
  /** 是否已配置 API Key；不返回明文。 */
  api_key_configured: boolean;
  /** 是否启用向量检索。 */
  enabled: boolean;
  /** 当前 Embeddings 地址。 */
  endpoint: string;
  /** 当前 Embedding 模型。 */
  model: string;
  /**
   * 请求超时秒数。
   * @min 1
   * @max 300
   */
  timeout_seconds: number;
}

/** Recall 嵌入服务及索引状态。 */
export interface EmbeddingStatusResponse {
  /** 嵌入端点是否配置。 */
  configured: boolean;
  /** 嵌入服务是否启用。 */
  enabled: boolean;
  /** 当前嵌入端点。 */
  endpoint?: string;
  /** 最近一次探测错误。 */
  error?: string;
  /** Recall 向量索引摘要。 */
  index?: EmbeddingIndexSummary;
  /** 本地索引文件路径。 */
  index_path?: string;
  /** 当前嵌入模型。 */
  model?: string;
  /** 状态查询是否成功。 */
  ok: boolean;
  /** 嵌入端点是否可达。 */
  reachable?: boolean;
  /** 未启用原因。 */
  reason?: string;
}

/** 字段级错误详情。 */
export interface ErrorDetail {
  /** 字段路径。 */
  field?: string;
  /** 可读错误说明。 */
  message: string;
  /** 稳定原因标识。 */
  reason: string;
}

/** 统一错误响应。 */
export interface ErrorResponse {
  /** 稳定错误码。 */
  code: string;
  /** 可选字段级错误。 */
  details?: ErrorDetail[];
  /** 面向调用方的错误说明。 */
  message: string;
  /** 请求关联 ID。 */
  request_id: string;
}

/** 服务健康状态。 */
export interface HealthResponse {
  /** 服务是否健康。 */
  ok: boolean;
  /** 服务名称。 */
  service: string;
}

/** 通用结构化对象。 */
export type JsonObject = Record<string, any>;

/** Nexus 与浏览器接口使用的错误信封。 */
export interface LegacyErrorEnvelope {
  /** 错误详情。 */
  error: {
    /** 稳定错误码。 */
    code: string;
    /** 可读错误说明。 */
    message: string;
  };
  /** 固定为 false。 */
  ok: boolean;
  /** 请求关联 ID。 */
  request_id: string;
}

/** Nexus MCP 固定访问 Token。仅管理员接口返回明文。 */
export interface MCPAccessTokenResponse {
  /** 这份响应里的 token 字段对应的访问档位。 */
  access_level?: "full" | "readonly";
  /** 请求是否成功。 */
  ok: boolean;
  /**
   * 用于 Nexus /mcp 的只读 Bearer Token。
   * @minLength 64
   * @maxLength 64
   */
  readonly_token?: string;
  /**
   * 用于 Nexus /mcp 的静态 Bearer Token；在重置只读 Token 响应中为新的只读 Token。
   * @minLength 64
   * @maxLength 64
   */
  token: string;
}

/** 一条仍有效的 MCP OAuth 授权。 */
export interface MCPGrant {
  /** 当前权限档位。 */
  access_level: "full" | "readonly";
  /** OAuth 客户端 ID。 */
  client_id: string;
  /** OAuth 客户端名称。 */
  client_name: string;
  /**
   * 创建时间。
   * @format date-time
   */
  created_at?: string;
  /** 授权 ID。 */
  id: string;
  /**
   * 最近一次档位或状态更新时间。
   * @format date-time
   */
  updated_at?: string;
}

/** 切换一条 MCP 授权的权限档位，立即生效，不需要客户端重新授权。 */
export interface MCPGrantAccessRequest {
  /** 目标权限档位。 */
  access_level: "full" | "readonly";
}

/** MCP 授权撤销结果。 */
export interface MCPGrantRevokeResponse {
  /** 授权 ID。 */
  id: string;
  /** 请求是否成功。 */
  ok: boolean;
  /** 是否已撤销。 */
  revoked: boolean;
}

/** MCP 授权档位更新结果。 */
export interface MCPGrantUpdateResponse {
  /** 更新后的权限档位。 */
  access_level: "full" | "readonly";
  /** 授权 ID。 */
  id: string;
  /** 请求是否成功。 */
  ok: boolean;
}

/** 仍有效的 MCP OAuth 授权列表。 */
export interface MCPGrantsResponse {
  /** 授权列表。 */
  grants: MCPGrant[];
  /** 请求是否成功。 */
  ok: boolean;
}

/** Nexus MCP 接入设置。管理员接口会同时返回固定访问 Token 与 Apps UI 开关状态。 */
export interface MCPSettingsResponse {
  /** 是否向 MCP 客户端发布 MCP Apps UI 元数据与资源。 */
  mcp_apps_enabled: boolean;
  /** 请求是否成功。 */
  ok: boolean;
  /** 是否已保存 SQLite 覆盖配置；false 表示当前来自环境变量或默认值。 */
  persisted: boolean;
  /**
   * 用于 Nexus /mcp 的只读 Bearer Token。命中后只能调用只读工具。
   * @minLength 64
   * @maxLength 64
   */
  readonly_token: string;
  /**
   * 用于 Nexus /mcp 的完全访问 Bearer Token。
   * @minLength 64
   * @maxLength 64
   */
  token: string;
  /**
   * 最近一次持久化更新时间。
   * @format date-time
   */
  updated_at?: string;
}

/** 更新 Nexus MCP Apps UI 开关。 */
export interface MCPSettingsUpdateRequest {
  /** 是否启用 MCP Apps UI。 */
  mcp_apps_enabled: boolean;
}

/** 无附加数据的成功响应。 */
export interface OperationOK {
  /** 固定为 true。 */
  ok: boolean;
}

/** 规范化后的 Recall 卡片。 */
export interface RecallCard {
  /** 适用边界。 */
  boundary?: string;
  /** 卡片可信度。 */
  confidence: string;
  /** 卡片正文。 */
  content: string;
  /** 验证证据。 */
  evidence?: string;
  /** 最终 Recall 相对路径。 */
  path: string;
  /** 项目标识。 */
  project: string;
  /** 卡片作用域。 */
  scope: string;
  /** 信息来源。 */
  source: string;
  /** 卡片状态。 */
  status: string;
  /** 规范化标签。 */
  tags?: string[];
  /** 卡片标题。 */
  title: string;
  /** 卡片类型。 */
  type: string;
}

/** 卡片写入前的规范化、风险提示和去重计划。 */
export interface RecallCardCaptureResponse {
  /** 通用结构化对象。 */
  capture_plan: JsonObject;
  /** 规范化后的 Recall 卡片。 */
  card: RecallCard;
  /** 请求是否成功。 */
  ok: boolean;
  /**
   * 相似卡片数量。
   * @min 0
   */
  similar_count: number;
  /** 关键词相似的已有卡片。 */
  similar_results?: RecallSearchResult[];
  /** 需人工审阅的规范警告。 */
  warnings?: string[];
}

/** Recall 卡片文件列表和展示摘要。 */
export interface RecallCardListResponse {
  /** 只读卡片摘要。 */
  cards: RecallCardSummary[];
  /**
   * 卡片数量。
   * @min 0
   */
  count: number;
  /** 卡片目录下的文件和目录。 */
  entries: RecallFileEntry[];
  /** 请求是否成功。 */
  ok: boolean;
  /** 固定为 recall/managed/cards。 */
  prefix: string;
}

/** 捕获或写入一张可复用 Recall 卡片。 */
export interface RecallCardRequest {
  /** 是否在已审阅后接受规范警告。 */
  allow_warnings?: boolean;
  /** 卡片适用边界。 */
  boundary?: string;
  /** 卡片可信度。 */
  confidence?: "unknown" | "low" | "medium" | "high";
  /** 真实写入时必须为 true。 */
  confirmed?: boolean;
  /** 卡片正文。 */
  content?: string;
  /** 验证卡片内容的证据。 */
  evidence?: string;
  /**
   * 捕获阶段相似项最大数量。
   * @min 1
   * @max 50
   */
  max_results?: number;
  /** 是否覆盖同路径卡片。 */
  overwrite?: boolean;
  /** 可选的 recall/managed/cards/ 自定义路径。 */
  path?: string;
  /** 项目标识；为空时使用 global。 */
  project?: string;
  /** 卡片作用域。 */
  scope?: "global" | "project" | "device";
  /** 卡片信息来源。 */
  source?: string;
  /** 卡片状态。 */
  status?:
    | "inbox"
    | "active"
    | "verified"
    | "stale"
    | "archived"
    | "rejected"
    | "conflicted"
    | "unverified"
    | "deprecated";
  /** content 为空时使用的摘要正文。 */
  summary?: string;
  /** 卡片标签。 */
  tags?: string[];
  /**
   * 卡片标题。
   * @minLength 1
   */
  title: string;
  /** 卡片类型。 */
  type?:
    | "preference"
    | "runbook"
    | "bug_pattern"
    | "deploy_note"
    | "project_trap"
    | "architecture"
    | "decision"
    | "anti_pattern";
}

/** 在 Recall 卡片目录中执行关键词搜索。 */
export interface RecallCardSearchRequest {
  /**
   * 最大结果数。
   * @min 1
   * @max 200
   */
  max_results?: number;
  /**
   * 关键词查询。
   * @minLength 1
   */
  query: string;
}

/** Recall 卡片关键词搜索结果。 */
export interface RecallCardSearchResponse {
  /**
   * 结果数量。
   * @min 0
   */
  count: number;
  /** 请求是否成功。 */
  ok: boolean;
  /** 固定为 recall/managed/cards。 */
  prefix: string;
  /** 原始查询。 */
  query: string;
  /** 搜索命中。 */
  results: RecallSearchResult[];
}

/** 经验卡片列表使用的只读摘要。 */
export interface RecallCardSummary {
  /** 卡片类型。 */
  card_type: string;
  /** 卡片可信度。 */
  confidence?: string;
  /** 卡片文件最近修改时间。 */
  modified?: string;
  /** 卡片 Recall 相对路径。 */
  path: string;
  /** 项目标识。 */
  project: string;
  /** 卡片作用域。 */
  scope?: string;
  /**
   * 卡片文件大小。
   * @min 0
   */
  size_bytes?: number;
  /** 卡片生命周期状态。 */
  status: string;
  /** 卡片标签。 */
  tags?: string[];
  /** 从卡片正文标题解析出的展示标题。 */
  title: string;
}

/** 卡片及其 Recall 文件写入结果。 */
export interface RecallCardWriteResponse {
  /** 规范化后的 Recall 卡片。 */
  card: RecallCard;
  /** 卡片索引策略说明。 */
  index_policy: string;
  /** 请求是否成功。 */
  ok: boolean;
  /** 读取或写入后的完整 Recall 文本记录。 */
  recall: RecallRecord;
  /** 已接受的规范警告。 */
  warnings?: string[];
}

/** 按类别配额和总字节预算裁剪后的 Recall 启动索引。 */
export interface RecallContextIndex {
  /** 按 profile、project、verified_fact、runbook、card 顺序排列的候选。 */
  items: RecallContextIndexItem[];
  /**
   * items 允许的最大 JSON 字节预算。
   * @min 1
   * @max 32000
   */
  max_bytes: number;
  /**
   * 因预算或候选不可读而省略的条目数。
   * @min 0
   */
  omitted_count?: number;
  /** 规范化后的项目标识。 */
  project?: string;
  /**
   * items 实际 JSON 编码字节数。
   * @min 0
   */
  total_bytes: number;
  /** 是否因预算或候选不可读而省略了条目。 */
  truncated: boolean;
}

/** 紧凑 Recall 启动索引中的单条候选。 */
export interface RecallContextIndexItem {
  /** 用于路由到完整文档的别名。 */
  aliases?: string[];
  /** 经验卡片类型。 */
  card_type?: string;
  /** 候选可信度。 */
  confidence?: "low" | "medium" | "high";
  /** 用于路由到完整文档的关键词。 */
  keywords?: string[];
  /** 候选类别。 */
  kind: "profile" | "project" | "verified_fact" | "runbook" | "card";
  /** 可直接交给 recall_read 的 Recall 相对路径。 */
  path: string;
  /** 进入启动索引的 Recall 生命周期状态。 */
  status?: "active" | "verified";
  /** 仅对可安全独立理解的类别返回的短摘要。 */
  summary?: string;
  /** 卡片标签。 */
  tags?: string[];
  /** 用于判断相关性的短标题。 */
  title?: string;
  /**
   * RFC 3339 UTC 时间。
   * @format date-time
   */
  verified_at?: string;
}

/** 为 agentdock_context 构造无查询的紧凑 Recall 启动索引。 */
export interface RecallContextIndexRequest {
  /**
   * 索引 items 的最大 JSON 字节预算；无效值使用服务默认值。
   * @min 2
   * @max 32000
   */
  max_bytes?: number;
  /** 项目标识；为空时只返回全局可用条目。 */
  project?: string;
}

/** 紧凑 Recall 启动索引响应。 */
export interface RecallContextIndexResponse {
  /** 按类别配额和总字节预算裁剪后的 Recall 启动索引。 */
  context_index: RecallContextIndex;
  /** 请求是否成功。 */
  ok: boolean;
}

/** Markdown 召回条目。 */
export interface RecallEntry {
  /** Markdown 或文本内容。 */
  content?: string;
  /**
   * RFC 3339 UTC 时间。
   * @format date-time
   */
  modified_at?: string;
  /** 召回相对路径。 */
  path: string;
  /**
   * 内容字节数。
   * @min 0
   */
  size_bytes?: number;
}

/** Recall 仓库中的文件或目录条目。 */
export interface RecallFileEntry {
  /**
   * RFC 3339 UTC 时间。
   * @format date-time
   */
  modified?: string;
  /** 文件或目录名。 */
  name: string;
  /** Recall 相对路径。 */
  path: string;
  /**
   * 条目字节数。
   * @min 0
   */
  size_bytes?: number;
  /** 条目类型。 */
  type: "file" | "directory";
}

/** 读取或写入后的完整 Recall 文本记录。 */
export interface RecallRecord {
  /** 移除 Frontmatter 后的正文。 */
  body: string;
  /** 包含 Frontmatter 的完整文本。 */
  content: string;
  /** 解析后的 Frontmatter 字符串字段。 */
  frontmatter: Record<string, string>;
  /** Recall 相对路径。 */
  path: string;
  /**
   * 文本字节数。
   * @min 0
   */
  size_bytes: number;
}

/** Recall 读取或写入结果。 */
export interface RecallRecordResponse {
  /** 请求是否成功。 */
  ok: boolean;
  /** 读取或写入后的完整 Recall 文本记录。 */
  recall: RecallRecord;
}

/** Recall 关键词搜索命中。 */
export interface RecallSearchResult {
  /** 命中文档 Frontmatter。 */
  frontmatter: Record<string, string>;
  /** 命中的文档字段。 */
  matched_fields?: string[];
  /** 命中的查询词。 */
  matched_terms?: string[];
  /** Recall 相对路径。 */
  path: string;
  /** 命中位置附近的文本片段。 */
  snippet: string;
  /** Markdown 标题。 */
  title?: string;
}

/** Recall 写入预检结果；只执行真实写入会使用的路径、内容和覆盖校验，不产生持久化副作用。 */
export interface RecallWritePreviewResponse {
  /** 请求携带的确认标记；预检本身不要求确认。 */
  confirmed: boolean;
  /** 固定为 true，表示未执行持久化写入。 */
  dry_run: boolean;
  /** 请求是否成功。 */
  ok: boolean;
  /** 预检使用的覆盖语义。 */
  overwrite: boolean;
  /** 规范化后的 Recall 相对路径。 */
  path: string;
  /** 真实写入时会持久化的规范化内容。 */
  proposed_content: string;
}

/** 创建或覆盖 Recall 文本记录。 */
export interface RecallWriteRequest {
  /** Agent 标识。 */
  agent?: string;
  /** 可信度。 */
  confidence?: "unknown" | "low" | "medium" | "high";
  /** 写入受保护目录时的确认标记。 */
  confirmed?: boolean;
  /** Markdown 或文本内容。 */
  content: string;
  /** 设备标识。 */
  device?: string;
  /** 是否覆盖已有文件。 */
  overwrite?: boolean;
  /**
   * Recall 相对路径；PATCH 时由路径参数覆盖。
   * @minLength 1
   */
  path?: string;
  /** 项目标识。 */
  project?: string;
  /** Recall 作用域。 */
  scope?:
    | "profile"
    | "global"
    | "project"
    | "device"
    | "agent"
    | "ops"
    | "inbox";
  /** Skill 标识。 */
  skill?: string;
  /** 信息来源。 */
  source?: string;
  /** 验证来源 Agent。 */
  source_agent?: string;
  /** 验证来源设备。 */
  source_device?: string;
  /** Recall 状态。 */
  status?:
    | "inbox"
    | "active"
    | "verified"
    | "stale"
    | "archived"
    | "rejected"
    | "conflicted"
    | "unverified"
    | "deprecated";
  /** Recall 标签。 */
  tags?: string[];
  /** 可选的 Recall 类型。 */
  type?: string;
  /** 验证运行 ID。 */
  verification_run_id?: string;
  /**
   * RFC 3339 UTC 时间。
   * @format date-time
   */
  verified_at?: string;
}

/** 向量服务的脱敏连接测试结果。 */
export interface RuntimeAIConnectionTestResponse {
  /**
   * 测试耗时毫秒。
   * @min 0
   */
  latency_ms: number;
  /** 脱敏后的测试结果说明。 */
  message: string;
  /** 测试使用的模型名称。 */
  model?: string;
  /** 连接测试是否成功。 */
  ok: boolean;
  /** 测试目标。 */
  target: "embedding";
}

/** 运行时 AI 设置响应。 */
export interface RuntimeAISettingsResponse {
  /** 请求是否成功。 */
  ok: boolean;
  /** Nexus 当前已脱敏的向量检索运行时配置。 */
  settings: RuntimeAISettingsView;
}

/** 保存 Nexus 向量检索运行时配置。 */
export interface RuntimeAISettingsUpdateRequest {
  /** 向量检索与 Embedding 运行时配置。 */
  embedding: EmbeddingSettingsInput;
}

/** Nexus 当前已脱敏的向量检索运行时配置。 */
export interface RuntimeAISettingsView {
  /** 已脱敏的向量检索运行时配置。 */
  embedding: EmbeddingSettingsView;
  /** 是否已保存 SQLite 覆盖配置；false 表示当前来自环境变量或默认值。 */
  persisted: boolean;
  /**
   * 最近一次持久化更新时间。
   * @format date-time
   */
  updated_at?: string;
}

/** AgentDock 内存中最近一次运行调用的零 Payload 诊断视图。 */
export interface RuntimeDiagnosticCall {
  /**
   * 调用总耗时毫秒。
   * @min 0
   */
  duration_ms: number;
  /** 稳定错误分类。 */
  error_category?: string;
  /** 稳定错误码。 */
  error_code?: string;
  /** 节点进程内单调递增的调用 ID。 */
  id: string;
  /** 调用来源。 */
  source: "internal" | "mcp" | "nexus";
  /** 内部稳定阶段耗时。 */
  stages?: RuntimeDiagnosticStage[];
  /**
   * RFC 3339 UTC 时间。
   * @format date-time
   */
  started_at: string;
  /** 调用是否成功。 */
  success: boolean;
  /** 工具名称。 */
  tool: string;
  /** 存在上游 W3C Trace Context 时的 Trace ID。 */
  trace_id?: string;
}

/** 单次运行调用中的稳定阶段耗时。 */
export interface RuntimeDiagnosticStage {
  /**
   * 阶段耗时毫秒。
   * @min 0
   */
  duration_ms: number;
  /**
   * 稳定阶段名称；未知新阶段保持原值以支持前向兼容。
   * @minLength 1
   */
  name: string;
  /**
   * 相对调用开始时间的毫秒偏移。
   * @min 0
   */
  started_offset_ms: number;
  /** 阶段是否成功。 */
  success: boolean;
}

/** 指定在线 AgentDock 节点的最近运行调用；数据仅按需从节点内存读取。 */
export interface RuntimeDiagnosticsResponse {
  /**
   * 返回调用数量。
   * @min 0
   */
  count: number;
  /** 最近调用，按最新优先。 */
  items: RuntimeDiagnosticCall[];
  /** AgentDock 节点 ID。 */
  node_id: string;
  /** 请求是否成功。 */
  ok: boolean;
  /** 固定为 agentdock-runtime-api。 */
  source: string;
}

/** AgentDock Runtime 不可用或拒绝请求时的错误信封。 */
export interface RuntimeErrorEnvelope {
  /** 固定为 false，表示目标 Runtime 当前不可用。 */
  available: boolean;
  /** 稳定 Nexus 错误及可选的上游错误码。 */
  error: {
    /** AgentDock Runtime 返回的错误分类。 */
    category?: string;
    /** Nexus 稳定错误码。 */
    code: string;
    /** AgentDock Runtime 返回的结构化错误详情。 */
    details?: Record<string, any>;
    /** 可读错误说明。 */
    message: string;
    /** AgentDock Runtime 是否标记该错误可重试。 */
    retryable?: boolean;
    /** AgentDock Runtime 返回的原始错误码。 */
    upstream_code?: string;
  };
  /** 固定为 false。 */
  ok: boolean;
  /** 请求关联 ID。 */
  request_id: string;
  /** 错误来源，固定为 agentdock-runtime-api。 */
  source: string;
}

/** 节点主分区（Linux 根分区、macOS 数据卷或根分区、Windows 系统盘）磁盘占用。 */
export interface RuntimeNodeHealthDisk {
  /**
   * 主分区挂载路径或盘符。
   * @minLength 1
   */
  path: string;
  /**
   * 总磁盘容量字节数。
   * @min 0
   */
  total_bytes: number;
  /**
   * 已使用磁盘字节数。
   * @min 0
   */
  used_bytes: number;
  /**
   * 磁盘使用率百分比。
   * @min 0
   */
  used_percent: number;
}

/** 类 Unix 节点的 1m / 5m / 15m 平均负载；Windows 节点省略该对象。 */
export interface RuntimeNodeHealthLoad {
  /**
   * 最近 1 分钟平均负载。
   * @min 0
   */
  load1: number;
  /**
   * 最近 15 分钟平均负载。
   * @min 0
   */
  load15: number;
  /**
   * 最近 5 分钟平均负载。
   * @min 0
   */
  load5: number;
}

/** 节点宿主机物理内存占用。 */
export interface RuntimeNodeHealthMemory {
  /**
   * 总物理内存字节数。
   * @min 0
   */
  total_bytes: number;
  /**
   * 已使用物理内存字节数。
   * @min 0
   */
  used_bytes: number;
  /**
   * 物理内存使用率百分比。
   * @min 0
   */
  used_percent: number;
}

/** 指定在线 AgentDock 节点的按需健康快照；服务端纯透传、不落库且不加服务端缓存。 */
export interface RuntimeNodeHealthResponse {
  /** 是否命中节点侧 10 秒本地内存缓存。 */
  cached: boolean;
  /**
   * RFC 3339 UTC 时间。
   * @format date-time
   */
  collected_at: string;
  /**
   * 宿主机 CPU 使用率百分比。
   * @min 0
   */
  cpu_percent: number;
  /** 节点主分区（Linux 根分区、macOS 数据卷或根分区、Windows 系统盘）磁盘占用。 */
  disk: RuntimeNodeHealthDisk;
  /** 类 Unix 节点的 1m / 5m / 15m 平均负载；Windows 节点省略该对象。 */
  load?: RuntimeNodeHealthLoad;
  /** 节点宿主机物理内存占用。 */
  memory: RuntimeNodeHealthMemory;
  /** AgentDock 节点 ID。 */
  node_id: string;
  /** 请求是否成功。 */
  ok: boolean;
  /** 节点操作系统标识。 */
  os: string;
  /** 固定为 agentdock-runtime-api。 */
  source: string;
  /**
   * 宿主机连续运行时长（秒）。
   * @min 0
   */
  uptime_seconds: number;
}

/** 运行时 AI 密钥更新指令；服务永不回显密钥明文。 */
export interface RuntimeSecretUpdate {
  /** 密钥更新动作：保留、替换或清空。 */
  action: "keep" | "replace" | "clear";
  /**
   * 仅 action=replace 时提交的新密钥。
   * @maxLength 65536
   */
  value?: string;
}

/** Nexus 系统与数据存储状态。 */
export interface SystemStatus {
  /** SQLite 健康状态。 */
  database: string;
  /** Nexus 系统状态目录。 */
  nexus_data_dir: string;
  /** 系统是否健康。 */
  ok: boolean;
  /** Recall Markdown 数据目录。 */
  recall_repo_dir: string;
  /** NexusDock 构建修订（git 提交号），未注入的本地构建为 unknown。 */
  revision: string;
  /**
   * 数据库 Schema 版本。
   * @min 0
   */
  schema_version: number;
  /** 服务名称，固定为 nexusdock。 */
  service: string;
  /** NexusDock 构建版本（git describe），未注入的本地构建为 dev。 */
  version: string;
}

/** 已脱敏的管理员浏览器会话。 */
export interface WebSession {
  /**
   * RFC 3339 UTC 时间。
   * @format date-time
   */
  absolute_expires_at: string;
  /**
   * RFC 3339 UTC 时间。
   * @format date-time
   */
  created_at: string;
  /** 仅当前会话返回的 CSRF Token。 */
  csrf_token?: string;
  /** 是否为当前浏览器会话。 */
  current?: boolean;
  /** 管理员显示名称。 */
  display_name: string;
  /** 会话 ID。 */
  id: string;
  /**
   * RFC 3339 UTC 时间。
   * @format date-time
   */
  idle_expires_at: string;
  /** 脱敏后的客户端网络前缀。 */
  ip_prefix: string;
  /**
   * RFC 3339 UTC 时间。
   * @format date-time
   */
  last_seen_at: string;
  /** 是否必须先更新管理员密码。 */
  must_change_password: boolean;
  /** 是否为记住登录会话。 */
  remember_me: boolean;
  /** 脱敏后的客户端摘要。 */
  user_agent_summary: string;
  /** 管理员用户 ID。 */
  user_id: string;
  /** 管理员用户名。 */
  username: string;
}

/** 管理员活动浏览器会话列表。 */
export interface WebSessionListResponse {
  /** 活动浏览器会话。 */
  items: WebSession[];
  /** 请求是否成功。 */
  ok: boolean;
}

/** 当前或新创建的管理员浏览器会话。 */
export interface WebSessionResponse {
  /** 请求是否成功。 */
  ok: boolean;
  /** 已脱敏的管理员浏览器会话。 */
  session: WebSession;
}

/** 撤销其他浏览器会话的结果。 */
export interface WebSessionRevokeOthersResponse {
  /** 请求是否成功。 */
  ok: boolean;
  /**
   * 已撤销的会话数量。
   * @min 0
   */
  revoked: number;
}
