// src/model-limits.mjs —— 上下文窗口归一与模型 tag 的唯一实现。
//
// 口径（2026-12-18 用户要求）：
// 1. 真实上下文 >= 1,000,000 的模型统一写成 1,000,000：magpie 前端 ctxShort(1e6)
//    显示 `1M`，而 1,048,576 会被渲染成 `1.0M`（不是用户要的 `1M`）。
// 2. 不满 1M 的模型保留真实值，并给模型写 tag = Math.round(context/1000) + "K"
//    （如 259K / 400K / 116K / 40K）。前端 contextTag 只给 >=1e6 画徽章，<1e6 的
//    窗口只能靠模型 tag 显示。
// 3. tag 最多 16 个字；模型已有别的 tag 时合并成 `K值 · 原tag`，不丢原信息。
// 4. 未知（0 / 非数字）不写 context、不写上下文 tag —— 不猜。

/** 满 1M 的统一写法（不是 1,048,576）。 */
export const ONE_MILLION = 1_000_000

/** magpie 前端 modelTag 的硬上限（app.js: `m.tag, at most 16 characters`）。 */
export const TAG_MAX_LENGTH = 16

/**
 * 归一上下文窗口：>= 1,000,000 一律返回 1,000,000；0 以下 / 非数字返回 0（未知）。
 *
 * @param {unknown} context
 * @returns {number}
 */
export function normalizeContext(context) {
  const value = Number(context)
  if (!Number.isFinite(value) || value <= 0) return 0
  return value >= ONE_MILLION ? ONE_MILLION : value
}

/**
 * 由上下文窗口算 tag：只有 0 < context < 1M 才给 K 值；>= 1M 由前端画 1M 徽章，
 * 未知（0）不写。
 *
 * @param {unknown} context
 * @returns {string}
 */
export function contextTagOf(context) {
  const value = normalizeContext(context)
  if (value <= 0 || value >= ONE_MILLION) return ""
  return `${Math.round(value / 1000)}K`
}

/**
 * 合并已有 tag 与上下文 tag，结果不超过 16 个字。
 *
 * - 没有上下文 tag（>=1M 或未知）⇒ 原样保留已有 tag；
 * - 已有 tag 为空 ⇒ 只用上下文 tag；
 * - 两者都有 ⇒ `K值 · 原tag`，超长时截断原 tag 部分，优先保住上下文值。
 *
 * @param {unknown} existingTag
 * @param {string} contextTag
 * @returns {string}
 */
export function mergeModelTag(existingTag, contextTag) {
  const old = typeof existingTag === "string" ? existingTag.trim() : ""
  const ctx = typeof contextTag === "string" ? contextTag.trim() : ""
  if (ctx.length === 0) return old
  if (old.length === 0 || old === ctx) return ctx
  const separator = " · "
  const merged = `${ctx}${separator}${old}`
  const chars = [...merged]
  if (chars.length <= TAG_MAX_LENGTH) return merged
  const room = TAG_MAX_LENGTH - [...ctx].length - [...separator].length
  if (room <= 0) return [...ctx].slice(0, TAG_MAX_LENGTH).join("")
  return `${ctx}${separator}${[...old].slice(0, room).join("")}`.trimEnd()
}

/**
 * 最终模型 tag：上下文 tag（若适用）+ 保留已有 tag。
 *
 * @param {unknown} context 最终 limit.context（已归一或待归一）
 * @param {unknown} [existingTag]
 * @returns {string}
 */
export function modelTagFor(context, existingTag) {
  return mergeModelTag(existingTag, contextTagOf(context))
}
