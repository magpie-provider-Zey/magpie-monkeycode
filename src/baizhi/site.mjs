// 百智云（BaiZhiCloud）产品配置与内置兜底模型表。
//
// 纯数据 + 纯常量，无副作用：不读环境变量、不发网络请求、不写日志。
//
// 只记录**实测过**的事实（来自 iJetLi/dsh-providers-hub 的 src/baizhi-*.ts，2026-11-03）：
// - 推理端点是 Anthropic 兼容的 `https://ai-models.app.baizhi.cloud/api/anthropic/v1/messages`，
//   头 `x-api-key` + `anthropic-version: 2023-06-01`，返回标准 Anthropic SSE；
// - 模型目录有远端：`GET …/api/anthropic/v1/models` → `{ data: [{ id, type, display_name, created_at }] }`；
// - 凭据是**长期静态 Key**（`sk-` + 64 位，共 67 字符），没有 refresh 端点、没有过期时间；
// - 与 MonkeyCode 平台完全独立：独立账号、独立凭据、按量计费、**无每日 token 额度**（有每日积分，需领取）；
// - 积分余额与 API Key 列表都在**控制台**（`baizhi.cloud`），只认网页 Cookie，`x-api-key` 打过去 401；
// - 推理 Key 来自大模型商店的 console 接口（`ai-models.app.baizhi.cloud/api/console/api-keys`）。
//
// ⚠ 两个容易搞混的「两套」：
// 1. 控制台 `baizhi.cloud/api/v1/user/api-keys` 只发 `bzy_` 前缀（15 位），
//    拿它打模型网关恒 401 —— 真正能用的推理 Key 是 console 接口的 `sk-…`；
// 2. 控制台 cookie（`baizhi_session` + `sl-session`）只够查余额和读 Key 列表，
//    **不是**推理凭据。

import { BAIZHI_ICON } from "../baizhi-icon.mjs"

/** 账号级上下文硬上限（服务端 400 原文 `maximum context length is 1048576 tokens`；
 *  对外统一写 1,000,000，让 magpie 前端显示 `1M` 而不是 `1.0M`）。 */
export const BAIZHI_MAX_CONTEXT = 1_000_000

/** Anthropic 协议版本头。 */
export const ANTHROPIC_VERSION = "2023-06-01"

/**
 * 百智云对外列出的模型表（2026-12-24 按「每厂商每系列只留最新 / 旗舰且上下文最大」整理）。
 *
 * 远端目录只给 `id` / `display_name` / `created_at`，没有任何能力字段 ——
 * 能力从本地表补；窗口按 magpie 宿主模型库（`~/.cache/magpie/models.json`，2026-12-24 读取）
 * 与已有实测核对，满 1M 的统一写 1,000,000（显示 `1M`），不满 1M 的保留真实值并由
 * modelTagFor 生成 K tag；图片只在明确实测能看图（如 vision-exp / 1017）时标 true；宿主模型库的模态是跨厂商汇总，不能证明百智云网关也透传图片，不拿来标。
 * 未知就省略，不猜。输出上限（max_tokens）目前没有逐模型的可靠来源，不写。
 *
 * `id` 是 magpie 公开模型 id，`apiId` 是上游请求体里认的原始 id（省略时与 `id` 相同）。
 * 旧公开 id 与更老的同系列模型放在 `BAIZHI_LEGACY_MODELS`：不进列表，继续作请求别名 /
 * 回显识别，旧链接与旧路由勾选还能用。要看远端目录全量设 `MAGPIE_BAIZHI_SHOW_ALL=1`。
 *
 * 取舍（每厂商 × 系列，只留最新一代的旗舰档）：
 * - DeepSeek：V4 Pro、V4.1 Flash 1214（旧 1017 进 legacy）、V4 Flash Vision (exp)；
 * - GLM：5.4、5.3 Flash（5.3 / 5.2 / 5.1 / 5 / 4.7 / 4.5-Air 进 legacy）；
 * - Kimi：K3.1 Pro、K2.7 Code（K3 / K2.6 / K2.5 进 legacy）；
 * - Qwen：Qwen4 Max、3.7 Plus、3.8 Flash（3.8 Max / 3.7 Max / 3.7 Flash / 3.6 / 3.5 / qwen-flash 进 legacy）；
 * - MiniMax：M4、M3.1 Flash（M3 / M2.7 / M2.5 进 legacy）；
 * - MiMo：V2.5 Pro、V2 Flash（V2.5 进 legacy）；
 * - Doubao：Seed 2.0 Pro、Seed 2.0 Code；
 * - Grok：4.7（4.6 进 legacy）；
 * - GPT：6.3 Astra、6.2 Sol、6 Luna、5.6 Terra（6.2 Astra / 6.1 Sol / 6 Astra / 6 Sol / 5.6 Sol/Luna 进 legacy）；
 * - 混元：Hy3；
 * - 远端目录里的内部条目（`bzmxaa` / `bzmxab` / `bzmxac` / `pandawiki-llm`）不列入。
 *
 * 百智云 DeepSeek 版本证据（只按本机证据对齐，不猜日期）：
 * - `deepseek-flash` → 公开 id `deepseek-v4.1-flash-1017`：2026-12-12 issue #20 实测
 *   后端是多模态的 `deepseek-v4.1-flash-1017`（带图直发 input tokens 35 → 226）；
 *   2026-11-04 0.2.17 指纹也与 `deepseek-v4.1-flash-1017` 一致。2026-12-14 官方
 *   `deepseek-flash` 别名口径改为最新 1214，但百智云这个 id 在 12-12 之后没有复测，
 *   是否已切 1214 未验证，因此不按印象改 1214；后端若真回 1214 标签会原样透传。
 * - `deepseek-v4-flash` → 公开 id `deepseek-v4.1-flash-1214`：2026-12-18 02:38:57
 *   本机经 3426 实发 `baizhi/deepseek-v4-flash`，响应 model=`deepseek-v4.1-flash-1214`
 *   （`usage.jsonl` / `routing/2026-12-18.jsonl`）。旧注释说它是 0731 没有本地直证，
 *   且与 0.2.17 指纹（v4.1-flash/1017）和这次抓包都不一致，已更正。
 * - `deepseek-v4-pro`：无日期版本证据；2026-11-21..23 本机 routing 的直发记录回显
 *   `deepseek-v4-pro-202606`（月粒度标签，不是日期版本），保留 `DeepSeek V4 Pro`。
 * - `deepseek-v4-flash-vision-exp`：无日期版本证据，保留现名。
 *
 * @type {ReadonlyArray<{ id: string, apiId?: string, aliases?: readonly string[], echoAliases?: readonly string[], name: string, context?: number, image?: boolean }>}
 */
export const BAIZHI_KEEP_MODELS = Object.freeze([
  // ── DeepSeek ──────────────────────────────────────────────────────
  {
    id: "deepseek-v4-pro",
    name: "DeepSeek V4 Pro",
    context: BAIZHI_MAX_CONTEXT,
    echoAliases: ["deepseek-v4-pro-202606"],
  },
  {
    id: "deepseek-v4.1-flash-1214",
    apiId: "deepseek-v4-flash",
    aliases: ["deepseek-v4-flash"],
    name: "DeepSeek V4.1 Flash 1214",
    context: BAIZHI_MAX_CONTEXT,
    echoAliases: ["deepseek-v4.1-flash-1214"],
  },
  { id: "deepseek-v4-flash-vision-exp", name: "DeepSeek V4 Flash Vision (exp)", context: BAIZHI_MAX_CONTEXT, image: true },
  // ── GLM ───────────────────────────────────────────────────────────
  { id: "glm-5.4", name: "GLM-5.4", context: BAIZHI_MAX_CONTEXT },
  { id: "glm-5.3-flash", name: "GLM-5.3-Flash", context: BAIZHI_MAX_CONTEXT },
  // ── Kimi ──────────────────────────────────────────────────────────
  { id: "kimi-k3.1-pro", name: "Kimi-K3.1-Pro", context: BAIZHI_MAX_CONTEXT },
  { id: "kimi-k2.7-code", name: "Kimi-K2.7-Code", context: 262_144 },
  // ── Qwen ──────────────────────────────────────────────────────────
  { id: "qwen4-max", name: "Qwen4-Max", context: BAIZHI_MAX_CONTEXT },
  { id: "qwen3.7-plus", name: "Qwen3.7-Plus", context: BAIZHI_MAX_CONTEXT },
  { id: "qwen3.8-flash", name: "Qwen3.8-Flash", context: BAIZHI_MAX_CONTEXT },
  // ── MiniMax ───────────────────────────────────────────────────────
  { id: "minimax-m4", name: "MiniMax-M4", context: BAIZHI_MAX_CONTEXT },
  { id: "minimax-m3.1-flash", name: "MiniMax-M3.1-Flash", context: BAIZHI_MAX_CONTEXT },
  // ── MiMo ──────────────────────────────────────────────────────────
  { id: "mimo-v2.5-pro", name: "MiMo V2.5 Pro", context: BAIZHI_MAX_CONTEXT },
  { id: "mimo-v2-flash", name: "MiMo V2 Flash", context: 262_144 },
  // ── Doubao ────────────────────────────────────────────────────────
  { id: "doubao-seed-2.0-pro", name: "Doubao Seed 2.0 Pro", context: 229_376 },
  { id: "doubao-seed-2.0-code", name: "Doubao Seed 2.0 Code", context: 256_000 },
  // ── Grok ──────────────────────────────────────────────────────────
  { id: "grok-4.7", name: "Grok-4.7", context: 500_000 },
  // ── GPT ───────────────────────────────────────────────────────────
  { id: "gpt-6.3-astra", name: "GPT-6.3 Astra", context: BAIZHI_MAX_CONTEXT },
  { id: "gpt-6.2-sol", name: "GPT-6.2 Sol", context: BAIZHI_MAX_CONTEXT },
  { id: "gpt-6-luna", name: "GPT-6 Luna", context: BAIZHI_MAX_CONTEXT },
  { id: "gpt-5.6-terra", name: "GPT-5.6 Terra", context: BAIZHI_MAX_CONTEXT },
  // ── 混元 ──────────────────────────────────────────────────────────
  { id: "hy3", name: "Hy3", context: 192_000 },
])

/**
 * 已知但不再列出的模型（更老的同系列 / 被旗舰取代）。
 *
 * 不进 `provider.models`，只保留：请求别名（旧 id 还真有号在用）、回显归一、能力查表。
 * 上下文按 magpie 宿主模型库（2026-12-24）与旧表，满 1M 统一 1,000,000。
 *
 * @type {ReadonlyArray<{ id: string, apiId?: string, aliases?: readonly string[], echoAliases?: readonly string[], name: string, context?: number, image?: boolean }>}
 */
export const BAIZHI_LEGACY_MODELS = Object.freeze([
  // 2026-12-12 issue #20（@Luvric0574 实测）：这个 id 的后端其实是多模态的
  // `deepseek-v4.1-flash-1017`，带图直发能看图（真实编码：input tokens 35 → 226，
  // 并正确答出测试图的红底蓝心）。不给 image 标记的后果不是「少个能力」：
  // magpie 会把每一轮带图对话**先转给识图模型**再过一道，既多一跳延迟，
  // 又把模型自己的视觉绕过去了。
  // 12-24 起它被 1214 取代，只作 legacy 别名；那条 1214 无视觉直证，保持不标。
  {
    id: "deepseek-v4.1-flash-1017",
    apiId: "deepseek-flash",
    aliases: ["deepseek-flash"],
    name: "DeepSeek V4.1 Flash 1017",
    context: BAIZHI_MAX_CONTEXT,
    image: true,
    echoAliases: ["deepseek-v4.1-flash-1017"],
  },
  { id: "minimax-m2.7", name: "MiniMax M2.7", context: 204_800, image: true },
  { id: "minimax-m2.5", name: "MiniMax M2.5", context: 204_800 },
  { id: "minimax-m3", name: "MiniMax-M3", context: BAIZHI_MAX_CONTEXT },
  { id: "glm-5.1", name: "GLM-5.1", context: 202_752, image: true },
  { id: "glm-5", name: "GLM-5", context: 202_752 },
  { id: "glm-4.7", name: "GLM-4.7", context: 202_752 },
  { id: "glm-5.2", name: "GLM-5.2", context: BAIZHI_MAX_CONTEXT },
  { id: "glm-5.3", name: "GLM-5.3", context: BAIZHI_MAX_CONTEXT },
  { id: "glm-4.5-air", name: "GLM-4.5-Air", context: 131_072 },
  { id: "kimi-k2.6", name: "Kimi K2.6", context: 262_144, image: true },
  { id: "kimi-k2.5", name: "Kimi K2.5", context: 262_144 },
  { id: "kimi-k3", name: "Kimi-K3", context: BAIZHI_MAX_CONTEXT },
  { id: "qwen3.6-plus", name: "Qwen3.6 Plus", context: BAIZHI_MAX_CONTEXT },
  { id: "qwen3.5-plus", name: "Qwen3.5 Plus", context: BAIZHI_MAX_CONTEXT, image: true },
  { id: "qwen3.5-flash", name: "Qwen3.5 Flash", context: BAIZHI_MAX_CONTEXT },
  { id: "qwen-flash", name: "Qwen Flash", context: BAIZHI_MAX_CONTEXT },
  { id: "qwen3.7-max", name: "Qwen3.7 Max", context: BAIZHI_MAX_CONTEXT },
  { id: "qwen3.8-max", name: "Qwen3.8-Max", context: BAIZHI_MAX_CONTEXT },
  { id: "qwen3.7-flash", name: "Qwen3.7-Flash", context: BAIZHI_MAX_CONTEXT },
  { id: "qwen3.6-flash", name: "Qwen3.6-Flash", context: BAIZHI_MAX_CONTEXT },
  // 宿主库查不到 qwen3.6-max 的上下文：不写 context，不猜。
  { id: "qwen3.6-max", name: "Qwen3.6-Max" },
  { id: "mimo-v2.5", name: "MiMo V2.5", context: BAIZHI_MAX_CONTEXT },
  { id: "gpt-6-astra", name: "GPT-6 Astra", context: BAIZHI_MAX_CONTEXT },
  { id: "gpt-6-sol", name: "GPT-6 Sol", context: BAIZHI_MAX_CONTEXT },
  { id: "gpt-6.1-sol", name: "GPT-6.1 Sol", context: BAIZHI_MAX_CONTEXT },
  { id: "gpt-6.2-astra", name: "GPT-6.2 Astra", context: BAIZHI_MAX_CONTEXT },
  { id: "gpt-5.6-sol", name: "GPT-5.6 Sol", context: BAIZHI_MAX_CONTEXT },
  { id: "gpt-5.6-luna", name: "GPT-5.6 Luna", context: BAIZHI_MAX_CONTEXT },
  { id: "grok-4.6", name: "Grok-4.6", context: 500_000 },
])

/** 对外列出的模型表（静态表 / 兜底表）。 */
export const BAIZHI_KNOWN_MODELS = BAIZHI_KEEP_MODELS

/** 全部已知模型（对外列出的在前，legacy 在后）：只用于请求别名 / 回显 / 能力查表。 */
export const BAIZHI_ALL_MODELS = Object.freeze([...BAIZHI_KEEP_MODELS, ...BAIZHI_LEGACY_MODELS])

/** 已知能力（按公开 id / 上游 apiId / 旧别名查）；未知 id 返回 undefined —— 不要返回空对象假装知道。 */
export function knownBaizhiModel(modelId) {
  if (typeof modelId !== "string") return undefined
  const id = modelId.trim()
  if (id.length === 0) return undefined
  return BAIZHI_ALL_MODELS.find((model) =>
    model.id === id
    || (model.apiId ?? model.id) === id
    || (Array.isArray(model.aliases) && model.aliases.includes(id)))
}

/** 这条模型（按 any known id）是否属于对外列出集合。 */
export function isBaizhiKeepModel(modelId) {
  const known = knownBaizhiModel(modelId)
  return known !== undefined && BAIZHI_KEEP_MODELS.includes(known)
}

/**
 * magpie 侧公开模型 id：已知上游 id 映射到与版本对齐的公开 id，
 * 远端未知 id 只把可能带命名空间的斜杠压平。
 *
 * magpie 把 `<a>/<b>` 读成「provider a 的模型 b」—— 远端目录里只要有一个 id 带
 * 斜杠，网关里就会凭空长出几个不存在的供应商。上游真实 id 交给 `apiId`。
 */
export function baizhiPublicId(rawId) {
  const id = String(rawId ?? "").trim()
  if (id.length === 0) return ""
  const known = knownBaizhiModel(id)
  if (known !== undefined) return known.id
  return id.replace(/[/\\]/g, "-")
}

/** 字母数字指纹（小写）：magpie 用「显示名是否包含 id 的字母数字串」决定要不要露出原始 id。 */
function alnumKeyOf(text) {
  return String(text ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "")
}

/** 把公开 id 生成一个可读的显示名（保留字母数字串，不出现斜杠）。 */
function prettifyPublicId(publicId) {
  const brands = Object.freeze({
    glm: "GLM",
    qwen: "Qwen",
    deepseek: "DeepSeek",
    kimi: "Kimi",
    minimax: "MiniMax",
    mimo: "MiMo",
    doubao: "Doubao",
    grok: "Grok",
    hy: "Hy",
    gpt: "GPT",
    claude: "Claude",
  })
  const parts = String(publicId).split(/[-_]+/).filter((part) => part.length > 0)
  if (parts.length === 0) return String(publicId)
  return parts.map((part) => {
    const matched = part.match(/^([A-Za-z]+)(.*)$/)
    if (matched === null) return part
    const brand = brands[matched[1].toLowerCase()]
    if (brand !== undefined) return brand + (matched[2] ?? "")
    return matched[1].charAt(0).toUpperCase() + matched[1].slice(1) + (matched[2] ?? "")
  }).join("-")
}

/**
 * 计算显示名。硬要求：显示名必须包含公开 id 的字母数字串、不露 raw id 或带斜杠 id。
 *
 * 远端 `display_name` 缺失、带斜杠、等于 raw id、或不含公开 id 字母数字时：
 *   · 不拿 raw id / 带斜杠 id 当显示名；
 *   · 有可读名字就保留并补上公开 id（如 `DeepSeek V4 Pro (deepseek-deepseek-v4-pro)`）；
 *   · 没有可读名字就按公开 id 生成（如 `Acme-Foo-Bar`）。
 *
 * @param {string} rawId 远端 / 静态原始 id（可能带 `/`）
 * @param {unknown} [displayName] 远端 display_name
 * @param {unknown} [fallbackName] 本地已知表名字
 * @returns {string}
 */
export function baizhiDisplayName(rawId, displayName, fallbackName) {
  const publicId = baizhiPublicId(rawId)
  if (publicId.length === 0) return ""
  const raw = String(rawId ?? "").trim()
  const idKey = alnumKeyOf(publicId)
  const rawLower = raw.toLowerCase()
  const publicLower = publicId.toLowerCase()
  let readable = ""
  for (const candidate of [displayName, fallbackName]) {
    const text = typeof candidate === "string" ? candidate.trim() : ""
    if (text.length === 0) continue
    // 带斜杠的 id、raw id 本身（含仅有大小写差异的同一个 id），都不许当显示名。
    if (/[/\\]/.test(text)) continue
    const lower = text.toLowerCase()
    if (rawLower.length > 0 && (lower === rawLower || lower === publicLower)) continue
    if (raw.length > 0 && raw !== publicId && text.includes(raw)) continue
    if (idKey.length === 0 || alnumKeyOf(text).includes(idKey)) return text
    if (readable.length === 0) readable = text
  }
  if (readable.length > 0) return `${readable} (${publicId})`
  return prettifyPublicId(publicId)
}

export const BAIZHI = Object.freeze({
  id: "baizhi",
  name: "BaiZhiCloud",
  displayName: "百智云 BaiZhiCloud",
  /** Anthropic Messages base（不含 `/messages`）。 */
  baseUrl: "https://ai-models.app.baizhi.cloud/api/anthropic/v1",
  /** 远端模型目录。 */
  modelsUrl: "https://ai-models.app.baizhi.cloud/api/anthropic/v1/models",
  /** 大模型商店（推理 Key 的真正来源）。 */
  consoleBaseUrl: "https://ai-models.app.baizhi.cloud",
  consoleApiKeysPath: "/api/console/api-keys",
  /** 控制台（余额、资料、用量）。 */
  platformBaseUrl: "https://baizhi.cloud",
  /**
   * 登录页在**主站**，不是大模型商店。
   *
   * ⚠ 两个都不能开：
   * - `ai-models.app.baizhi.cloud/console/keys`：那个 SPA 拿不到平台登录态时会
   *   `location.replace("/")` 再渲染失败页，**它没有登录入口**；
   * - `baizhi.cloud/console/login`：路由不存在，直接 404。
   * 上游用的是 `baizhi.cloud/console`（301 到 `/console/`，SPA 壳，未登录时前端给登录框）。
   */
  loginUrl: "https://baizhi.cloud/console/",
  walletBalancePath: "/api/v1/user/wallet/balance",
  walletUsagePath: "/api/v1/user/wallet/app-credit-usage",
  profilePath: "/api/v1/user/profile",
  /** 控制台认的 cookie 名（主名在前）。 */
  sessionCookies: Object.freeze(["baizhi_session", "sl-session"]),
  sessionCookie: "baizhi_session",
  icon: BAIZHI_ICON,
  /** 对外列出的模型表（= BAIZHI_KEEP_MODELS）。 */
  models: BAIZHI_KEEP_MODELS,
  keepModels: BAIZHI_KEEP_MODELS,
  legacyModels: BAIZHI_LEGACY_MODELS,
})
