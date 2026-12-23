// MonkeyCode / 百智云共用的上游错误分类与响应构造。
//
// 判据来自 ERROR-CODES.md：一条错误必须同时说清 status（宿主怎么处置）、
// code（程序按词分支）、message（人和 agent 看到的原文 + 中文说明）。
// 所有错误文本在拼进 message 前统一过 redactText，避免 token / cookie 进日志。

import { redactText } from "../redact.mjs"

export const CODES = Object.freeze({
  signInRequired: "sign_in_required",
  sessionExpired: "session_expired",
  auditBlocked: "audit_blocked",
  invalidRequest: "invalid_request",
  modelNotFound: "model_not_found",
  concurrencyConflict: "concurrency_conflict",
  rateLimited: "rate_limited",
  upstreamUnavailable: "upstream_unavailable",
  upstreamTimeout: "upstream_timeout",
  upstreamError: "upstream_error",
  internalError: "internal_error",
  notImplemented: "not_implemented",
})

// 凭据 / 签名 / 风控类 403 与「模型不存在」共用 403，必须先拆开。
const CREDENTIAL_REJECT = /invalid ohmyagent request|invalid signature|invalid api key|unauthori[sz]ed/i
// 网关反爬 / 风控：`403 {"error_code":"TM.00000001","error_msg":"网络繁忙，请稍后重试"}`。
// 它不是登录失效（换号 / 重登都没用），按风控 kept 处理，别把账号摘掉。
const GATEWAY_RISK = /TM\.\d+|网络繁忙/i
const MODEL_LEVEL = /forbidden|no access|无权访问|不存在|not found|model not found|模型不存在|无权使用/i
const CONTENT_FILTER = /内容(?:审核|违规|过滤)|敏感|审核未通过|moderation|content[ _-]?filter|safety|illegal/i
const RISK_CONTROL = /风控|risk[ _-]?control|risk blocked|账号受限|访问受限|blocked by risk|TM\.\d+|网络繁忙/i

const ERROR_HEADER_ALLOWLIST = Object.freeze([
  "retry-after",
  "retry-after-ms",
  "x-ratelimit-limit",
  "x-ratelimit-remaining",
  "x-ratelimit-reset",
  "x-ratelimit-reset-requests",
  "x-ratelimit-reset-tokens",
  "request-id",
  "x-request-id",
])

/** 状态码 → error.type（只影响展示/日志，宿主只认 status + code）。 */
export function errorTypeOf(status) {
  if (status === 401) return "authentication_error"
  if (status === 402) return "insufficient_quota"
  if (status === 429) return "rate_limit_error"
  if (status === 400 || status === 403 || status === 404 || status === 422) return "invalid_request_error"
  return "upstream_error"
}

function errorHeadersOf(source, extra = {}) {
  const headers = new Headers()
  headers.set("content-type", "application/json; charset=utf-8")
  for (const name of ERROR_HEADER_ALLOWLIST) {
    const value = source?.get?.(name)
    if (value) headers.set(name, value)
  }
  for (const [name, value] of Object.entries(extra ?? {})) {
    if (value !== undefined && value !== null && String(value).length > 0) headers.set(name, String(value))
  }
  return headers
}

function headersObject(headers) {
  const out = {}
  if (!headers) return out
  if (typeof headers.forEach === "function" && !Array.isArray(headers)) {
    headers.forEach((value, key) => { out[key] = value })
    return out
  }
  return { ...headers }
}

/**
 * 构造一条带 status + code 的 Error（用于 loader / auth 钩子里的前置失败）。
 * 注意：本函数只创建、不 throw，避免被 check-error-codes 的 R3 当成裸 throw。
 */
export function upstreamError(message, { status = 502, code = CODES.upstreamError, signIn, headers, retryable } = {}) {
  const error = new Error(redactText(message))
  error.status = status
  error.code = code
  if (signIn !== undefined) error.signIn = signIn
  if (headers !== undefined) error.headers = headers
  if (retryable !== undefined) error.retryable = retryable
  return error
}

/**
 * 统一的错误响应出口。
 * @param {number} status HTTP 状态码
 * @param {string} code ERROR-CODES.md §3 词表里的稳定 code
 * @param {string} message 中文说明 + 上游原文（会脱敏）
 * @param {object|Headers} [headers] 额外响应头（X-Magpie-Sign-In / Retry-After 等）
 */
export function errorResponse(status, code, message, headers = {}) {
  const safe = redactText(message)
  const out = new Headers(errorHeadersOf(null, headersObject(headers)))
  out.set("content-type", "application/json; charset=utf-8")
  return new Response(JSON.stringify({
    error: {
      message: safe,
      type: errorTypeOf(status),
      code,
      status,
    },
  }), { status, headers: out })
}

function withText(prefix, text, suffix = "") {
  const safe = redactText(text).trim().slice(0, 400)
  // 括号里放上游原文：`上游登录态已过期（401 invalid ohmyagent request）——请重新登录`
  if (suffix.startsWith("）")) return `${prefix}${safe.length > 0 ? ` ${safe}` : ""}${suffix}`
  return `${prefix}${safe.length > 0 ? `：${safe}` : ""}${suffix}`
}

/**
 * 纯分类：给定上游 status / 正文 / 响应头，返回应该交给宿主的形状。
 * @returns {{ status: number, code: string, message: string, headers: object }}
 */
export function classifyUpstreamError(status, text, headers) {
  const raw = String(text ?? "")
  const keep = (extra = {}) => {
    const out = {}
    if (headers?.get) {
      for (const name of ERROR_HEADER_ALLOWLIST) {
        const value = headers.get(name)
        if (value) out[name] = value
      }
    }
    return { ...out, ...extra }
  }
  const retryAfter = headers?.get?.("retry-after") ?? headers?.get?.("Retry-After") ?? ""

  if (status === 401) {
    return {
      status: 401,
      code: "session_expired",
      message: withText("上游登录态已过期（401", raw, "）——请重新登录"),
      headers: { "X-Magpie-Sign-In": "expired" },
    }
  }
  if (status === 402) {
    return {
      status: 402,
      code: "upstream_error",
      message: withText("额度或积分不足（402", raw, "）——请充值或切换账号"),
      // 402 不是登录失效：kept 避免宿主把账号摘掉。
      headers: { "X-Magpie-Sign-In": "kept" },
    }
  }
  if (status === 403) {
    if (GATEWAY_RISK.test(raw)) {
      return {
        status: 403,
        code: "upstream_error",
        message: withText("上游网关繁忙或风控拦截（403", raw, "）——不是登录失效，请稍后再试，避免并发重试"),
        headers: { ...keep(), "X-Magpie-Sign-In": "kept" },
      }
    }
    if (CREDENTIAL_REJECT.test(raw)) {
      return {
        status: 403,
        code: "session_expired",
        message: withText("网关凭据或签名被拒（403", raw, "）——请重新登录"),
        // code 是 session_expired：让宿主把账号标成登录失效（与 401 分支同语义）。
        headers: { ...keep(), "X-Magpie-Sign-In": "expired" },
      }
    }
    if (MODEL_LEVEL.test(raw)) {
      return {
        status: 404,
        code: "model_not_found",
        message: withText("模型不可用（403", raw, "）——请换一个模型"),
        headers: keep(),
      }
    }
    if (CONTENT_FILTER.test(raw)) {
      return {
        status: 400,
        code: "audit_blocked",
        message: withText("上游内容审核拦截（403", raw, "）——请调整内容后重试"),
        headers: keep(),
      }
    }
    if (RISK_CONTROL.test(raw)) {
      return {
        status: 403,
        code: "upstream_error",
        message: withText("上游风控拦截（403", raw, "）——不是登录失效，请稍后再试，避免并发重试"),
        // 非登录问题的 403 明确告诉宿主别摘账号（与 402 同一做法）。
        headers: { ...keep(), "X-Magpie-Sign-In": "kept" },
      }
    }
    return {
      status: 403,
      code: "upstream_error",
      message: withText("上游拒绝（403", raw, "）——请检查请求或稍后再试"),
      headers: { ...keep(), "X-Magpie-Sign-In": "kept" },
    }
  }
  if (status === 404) {
    return {
      status: 404,
      code: "model_not_found",
      message: withText("模型不可用（404", raw, "）——请换一个模型"),
      headers: keep(),
    }
  }
  if (status === 409) {
    return {
      status: 409,
      code: "concurrency_conflict",
      message: withText("同账号并发冲突（409", raw, "）——请稍后重试"),
      headers: keep(),
    }
  }
  if (status === 429) {
    const hint = retryAfter ? `，Retry-After=${retryAfter}` : ""
    return {
      status: 429,
      code: "rate_limited",
      message: withText(`上游限流（429${hint}`, raw, "）——请按 Retry-After 稍后再试"),
      headers: keep(),
    }
  }
  if (status === 400 || status === 422) {
    return {
      status: 400,
      code: "invalid_request",
      message: withText(`上游请求被拒绝（${status}`, raw, "）——请检查请求参数"),
      headers: keep(),
    }
  }
  if (status === 501) {
    return {
      status: 501,
      code: "not_implemented",
      message: withText("上游不支持该端点或能力（501", raw, "）"),
      headers: keep(),
    }
  }
  if (status >= 500) {
    if (status === 502 && MODEL_LEVEL.test(raw)) {
      return {
        status: 404,
        code: "model_not_found",
        message: withText("模型不可用（502", raw, "）——请换一个模型"),
        headers: keep(),
      }
    }
    return {
      status: 503,
      code: "upstream_unavailable",
      message: withText(`上游服务异常（${status}`, raw, "）——稍后再试"),
      headers: keep(),
    }
  }
  return {
    status,
    code: "upstream_error",
    message: withText(`上游返回 HTTP ${status}`, raw),
    headers: keep(),
  }
}

/**
 * 把非 2xx 的上游响应翻成带 status + code + 中文说明的新 Response。
 * 2xx 原样返回（响应回显改写由 response-echo 负责）。
 */
export async function mapUpstreamResponse(response) {
  if (!response || response.ok) return response
  let text = ""
  try {
    text = await response.clone().text()
  } catch {}
  const classified = classifyUpstreamError(response.status, text, response.headers)
  const extra = headersObject(classified.headers)
  return errorResponse(classified.status, classified.code, classified.message, extra)
}
