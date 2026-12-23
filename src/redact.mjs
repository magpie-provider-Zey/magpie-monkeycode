// src/redact.mjs —— 错误文本 / 日志摘要的统一脱敏。
//
// 三层，缺一层都会漏（与 provision.mjs 原先的 scrubber 同一口径，现在收拢到一处）：
//   ① 已知值：调用方手上那份会话串 / access_token / signing_secret / session_cookie；
//   ② 按字段名：`access_token=…` / `"signing_secret":"…"` / `cookie: …` / `token=…` 这些形态；
//   ③ 按前缀 / 形状：裸的 `oma_…` / `sk-…` / `bzy_…` / `Bearer …` / JWT / 手机号 / 查询串里的 token。
//
// 输出统一用 `<redacted>`（provision 的回归用例锁着这个痕迹）。

const SECRET_FIELD = /(^|[^A-Za-z0-9_-])((?:sl-session|baizhi_session|monkeycode_ai_session|access_token|signing_secret|session_cookie|refresh_token|refresh|captcha_token|api_key|apiKey|authorization|cookie|x-api-key|token)\s*[:=]\s*)[^\s;&"'),\]]+/gi
const JSON_SECRET = /("(?:access_token|signing_secret|session_cookie|refresh|refresh_token|api_key|apiKey|captcha_token|token)"\s*:\s*")[^"]+/gi
const BARE_SECRET = /\b(?:oma_|sk-|sk_|bzy_)[A-Za-z0-9._-]{8,}\b/g
const BEARER = /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{6,}/gi
const JWT = /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{6,}\b/g
const QUERY_TOKEN = /([?&](?:token|access_token|refresh_token|api_key|apikey|key|captcha_token|session|sessionid|code)=)[^&#\s]+/gi
const PHONE = /(?<!\d)(1[3-9]\d)\d{4}(\d{4})(?!\d)/g

/**
 * 把文本里的凭据抹掉。
 * @param {unknown} value 任意值（非字符串会 String()）
 * @param {string[]} [secrets] 已知的凭据原文（长度 ≥ 8 才替换）
 * @returns {string}
 */
export function redactText(value, secrets = []) {
  let text = typeof value === "string" ? value : String(value ?? "")
  for (const secret of Array.isArray(secrets) ? secrets : []) {
    if (typeof secret === "string" && secret.length >= 8) text = text.split(secret).join("<redacted>")
  }
  text = text.replace(SECRET_FIELD, "$1$2<redacted>")
  text = text.replace(JSON_SECRET, "$1<redacted>")
  text = text.replace(BEARER, "$1<redacted>")
  text = text.replace(JWT, "<redacted>")
  text = text.replace(QUERY_TOKEN, "$1<redacted>")
  text = text.replace(BARE_SECRET, "<redacted>")
  return text.replace(PHONE, "$1****$2")
}

/** 生成一个绑定了已知凭据的脱敏函数。 */
export function createScrubber(secrets = []) {
  const list = Array.isArray(secrets) ? secrets.filter((value) => typeof value === "string" && value.length >= 8) : []
  return (message) => redactText(message, list)
}
