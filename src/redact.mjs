// src/redact.mjs —— 错误文本 / 日志摘要的统一脱敏。
//
// 三层，缺一层都会漏（与 provision.mjs 原先的 scrubber 同一口径，现在收拢到一处）：
//   ① 已知值：调用方手上那份会话串 / access_token / signing_secret / session_cookie；
//   ② 按字段名：`access_token=…` / `"signing_secret":"…"` / `cookie: …` 这些形态；
//   ③ 按前缀：裸的 `oma_…` / `sk-…` / `Bearer …`。
//
// 输出统一用 `<redacted>`（provision 的回归用例锁着这个痕迹）。

const SECRET_FIELD = /(^|[^A-Za-z0-9_-])((?:sl-session|baizhi_session|monkeycode_ai_session|access_token|signing_secret|session_cookie|refresh|api_key|authorization|cookie)\s*[:=]\s*)[^\s;&"'),\]]+/gi
const JSON_SECRET = /("(?:access_token|signing_secret|session_cookie|refresh|api_key|apiKey|token)"\s*:\s*")[^"]+/gi
const BARE_SECRET = /\b(?:oma_|sk-|sk_)[A-Za-z0-9._-]{8,}\b/g
const BEARER = /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{6,}/gi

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
  return text.replace(BARE_SECRET, "<redacted>")
}

/** 生成一个绑定了已知凭据的脱敏函数。 */
export function createScrubber(secrets = []) {
  const list = Array.isArray(secrets) ? secrets.filter((value) => typeof value === "string" && value.length >= 8) : []
  return (message) => redactText(message, list)
}
