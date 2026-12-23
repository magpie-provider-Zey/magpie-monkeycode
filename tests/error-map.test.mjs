// tests/error-map.test.mjs —— 错误分类（401/402/403/404/429/5xx）、脱敏、带 status/code 的 throw。
process.env.MAGPIE_MONKEYCODE_CACHE_DIR = "C:\\__magpie_test_cache__"
process.env.MAGPIE_PLUGIN_DISABLE_BROWSER = "1"
import test from "node:test"
import assert from "node:assert/strict"

import {
  CODES,
  classifyUpstreamError,
  errorResponse,
  mapUpstreamResponse,
  upstreamError,
} from "../src/monkeycode/error-map.mjs"
import { redactText } from "../src/redact.mjs"

test("CODES 词表覆盖 ERROR-CODES.md §3 全部 12 个 code", () => {
  assert.deepEqual(Object.values(CODES).sort(), [
    "audit_blocked",
    "concurrency_conflict",
    "internal_error",
    "invalid_request",
    "model_not_found",
    "not_implemented",
    "rate_limited",
    "session_expired",
    "sign_in_required",
    "upstream_error",
    "upstream_timeout",
    "upstream_unavailable",
  ])
})

test("classifyUpstreamError：401 登录失效带 X-Magpie-Sign-In: expired", () => {
  const out = classifyUpstreamError(401, "unauthorized")
  assert.equal(out.status, 401)
  assert.equal(out.code, "session_expired")
  assert.equal(out.headers["X-Magpie-Sign-In"], "expired")
  assert.match(out.message, /重新登录/)
  assert.match(out.message, /unauthorized/, "保留上游原文")
})

test("classifyUpstreamError：402 额度带 kept；403 拆签名/风控/内容/模型权限", () => {
  const quota = classifyUpstreamError(402, "insufficient balance")
  assert.equal(quota.status, 402)
  assert.equal(quota.headers["X-Magpie-Sign-In"], "kept")
  assert.match(quota.message, /额度|积分/)

  const signature = classifyUpstreamError(403, '{"error":"invalid ohmyagent request"}')
  assert.equal(signature.status, 403, "签名/凭据错仍让宿主看到账号级错误")
  assert.equal(signature.code, "session_expired")

  const model = classifyUpstreamError(403, "Forbidden")
  assert.equal(model.status, 404)
  assert.equal(model.code, "model_not_found")

  const content = classifyUpstreamError(403, "内容审核未通过")
  assert.equal(content.status, 400, "内容过滤换号没用，按 audit_blocked 落 400")
  assert.equal(content.code, "audit_blocked")

  const risk = classifyUpstreamError(403, "触发风控拦截")
  assert.equal(risk.status, 403)
  assert.equal(risk.code, "upstream_error")
  assert.match(risk.message, /风控/)
})

test("classifyUpstreamError：403 凭据拒绝标记 expired；风控与普通拒绝标记 kept", () => {
  const signature = classifyUpstreamError(403, '{"error":"invalid ohmyagent request"}')
  assert.equal(signature.status, 403)
  assert.equal(signature.code, "session_expired")
  assert.equal(signature.headers["X-Magpie-Sign-In"], "expired", "凭据失效必须让宿主标记账号")

  const risk = classifyUpstreamError(403, "触发风控拦截")
  assert.equal(risk.status, 403)
  assert.equal(risk.code, "upstream_error")
  assert.equal(risk.headers["X-Magpie-Sign-In"], "kept", "风控不是登录失效，不能摘账号")

  const other = classifyUpstreamError(403, "some other refusal")
  assert.equal(other.status, 403)
  assert.equal(other.code, "upstream_error")
  assert.equal(other.headers["X-Magpie-Sign-In"], "kept", "未确认是登录失效的 403 不能摘账号")
})

test("classifyUpstreamError：404 / 429（保留 Retry-After）/ 5xx / 400 / 409 / 501", () => {
  const missing = classifyUpstreamError(404, "not found")
  assert.equal(missing.status, 404)
  assert.equal(missing.code, "model_not_found")

  const headers = new Headers({ "retry-after": "3", "x-ratelimit-remaining": "9", "x-request-id": "req-1" })
  const limited = classifyUpstreamError(429, "too many requests", headers)
  assert.equal(limited.status, 429)
  assert.equal(limited.code, "rate_limited")
  assert.equal(limited.headers["retry-after"], "3")
  assert.equal(limited.headers["x-ratelimit-remaining"], "9")
  assert.equal(limited.headers["x-request-id"], "req-1")
  assert.match(limited.message, /Retry-After=3/)
  assert.match(limited.message, /稍后再试/)

  const overloaded = classifyUpstreamError(503, "upstream boom")
  assert.equal(overloaded.status, 503)
  assert.equal(overloaded.code, "upstream_unavailable")
  assert.match(overloaded.message, /upstream boom/)

  const model502 = classifyUpstreamError(502, '{"error":{"message":"模型不存在或无权访问"}}')
  assert.equal(model502.status, 404)
  assert.equal(model502.code, "model_not_found")

  assert.equal(classifyUpstreamError(400, "bad").code, "invalid_request")
  assert.equal(classifyUpstreamError(422, "bad").code, "invalid_request")
  assert.equal(classifyUpstreamError(409, "exists").code, "concurrency_conflict")
  assert.equal(classifyUpstreamError(501, "nope").code, "not_implemented")
})

test("errorResponse 与 mapUpstreamResponse：status + code + 脱敏 + 保留 Retry-After", async () => {
  const redacted = errorResponse(401, "session_expired", "bad oma_aaaaaaaaaaaaaaaaaa cookie=monkeycode_ai_session=secret123", {
    "X-Magpie-Sign-In": "expired",
  })
  assert.equal(redacted.status, 401)
  assert.equal(redacted.headers.get("X-Magpie-Sign-In"), "expired")
  const body = await redacted.json()
  assert.equal(body.error.code, "session_expired")
  assert.equal(body.error.status, 401)
  assert.equal(body.error.message.includes("oma_aaaaaaaaaaaaaaaaaa"), false)
  assert.equal(body.error.message.includes("secret123"), false)
  assert.match(body.error.message, /<redacted>/)

  const response = new Response("rate limited", { status: 429, headers: { "retry-after": "7", "content-type": "text/plain" } })
  const mapped = await mapUpstreamResponse(response)
  assert.equal(mapped.status, 429)
  assert.equal(mapped.headers.get("retry-after"), "7")
  const mappedBody = await mapped.json()
  assert.equal(mappedBody.error.code, "rate_limited")
  assert.match(mappedBody.error.message, /Retry-After=7/)
})

test("redactText：已知值 + 字段名 + 裸前缀三层脱敏", () => {
  const token = `oma_${"A".repeat(20)}`
  const secret = "s".repeat(24)
  const cookie = "monkeycode_ai_session=abcdef123456"
  const out = redactText(`失败：${token} signing_secret=${secret} Cookie: ${cookie} Bearer abcdef123456`, [secret])
  assert.equal(out.includes(token), false)
  assert.equal(out.includes(secret), false)
  assert.equal(out.includes("abcdef123456"), false)
  assert.match(out, /<redacted>/)
})

test("redactText：JWT / bzy_ 前缀 / 查询串 token / 验证码 token / 手机号", () => {
  const jwt = "eyJ0ZXN0IjoiZmFrZSJ9.eyJ1c2VyIjoiZGVtbyJ9.ZmFrZXNpZw"
  const out = redactText(
    `jwt ${jwt} key bzy_abcdef12345678 url https://x.test/a?token=abc123&x=1 captcha_token=c9secret phone 13812345678`,
  )
  assert.equal(out.includes(jwt), false, "JWT 不能漏")
  assert.equal(out.includes("bzy_abcdef12345678"), false, "bzy_ 前缀 Key 不能漏")
  assert.equal(out.includes("abc123"), false, "查询串里的 token 不能漏")
  assert.match(out, /token=<redacted>&x=1/)
  assert.equal(out.includes("c9secret"), false, "captcha_token 不能漏")
  assert.match(out, /captcha_token=<redacted>/)
  assert.match(out, /138\*\*\*\*5678/, "手机号中间四位打码")
})

test("classifyUpstreamError：403 TM.* 网关繁忙按风控 kept，不判登录失效", () => {
  const tm = classifyUpstreamError(403, '{"error_code":"TM.00000001","error_msg":"网络繁忙，请稍后重试"}')
  assert.equal(tm.status, 403)
  assert.equal(tm.code, "upstream_error")
  assert.equal(tm.headers["X-Magpie-Sign-In"], "kept", "网关繁忙不是登录失效，不能摘账号")
  assert.match(tm.message, /网关繁忙或风控拦截/)
  assert.match(tm.message, /不是登录失效/)
})

test("upstreamError：返回带 status / code / signIn 的 Error，不是裸 Error", () => {
  const error = upstreamError("缺 signing_secret", { status: 401, code: "session_expired", signIn: "expired" })
  assert.equal(error.status, 401)
  assert.equal(error.code, "session_expired")
  assert.equal(error.signIn, "expired")
})

test("loader 前置失败：缺 signing_secret / fetch 时未登录都带 status + code", async () => {
  const { MonkeyCodeIntlAuthPlugin, BaizhiAuthPlugin } = await import("../index.mjs")

  const cn = await MonkeyCodeIntlAuthPlugin({ client: {} })
  await assert.rejects(
    () => cn.auth.loader(async () => ({ type: "api", key: JSON.stringify({ access_token: "oma_half" }) })),
    (error) => error.status === 401 && error.code === "session_expired" && error.signIn === "expired" && /signing_secret/.test(error.message),
  )
  const cnLoader = await cn.auth.loader(async () => ({ type: "api", key: JSON.stringify({ access_token: "oma_x", signing_secret: "s".repeat(48) }) }))
  // 让第二次 getAuth 返回 null，模拟请求时账号被删
  let calls = 0
  const cn2 = await MonkeyCodeIntlAuthPlugin({ client: {} })
  const cn2Loader = await cn2.auth.loader(async () => {
    calls += 1
    return calls === 1
      ? { type: "api", key: JSON.stringify({ access_token: "oma_x", signing_secret: "s".repeat(48) }) }
      : null
  })
  assert.ok(cnLoader)
  await assert.rejects(
    () => cn2Loader.fetch("https://proxy.monkeycode-ai.net/v1/messages", { method: "POST", body: "{}" }),
    (error) => error.status === 401 && error.code === "sign_in_required" && error.signIn === "expired",
  )

  const bz = await BaizhiAuthPlugin({ client: {} })
  let bzCalls = 0
  const bzLoader = await bz.auth.loader(async () => {
    bzCalls += 1
    return bzCalls === 1 ? { type: "api", key: `sk-${"b".repeat(32)}` } : null
  })
  await assert.rejects(
    () => bzLoader.fetch("https://ai-models.app.baizhi.cloud/api/anthropic/v1/messages", { method: "POST", body: "{}" }),
    (error) => error.status === 401 && error.code === "sign_in_required" && error.signIn === "expired",
  )
})

test("loader 错误路径：401/403/404/429/5xx 都返回带 code 的 JSON 且保留关键头", async () => {
  const { MonkeyCodeIntlAuthPlugin } = await import("../index.mjs")
  const plugin = await MonkeyCodeIntlAuthPlugin({ client: {} })
  const auth = { type: "api", key: JSON.stringify({ access_token: "oma_test", signing_secret: "s".repeat(48) }) }
  const loader = await plugin.auth.loader(async () => auth)
  const original = globalThis.fetch
  const call = async (status, body, headers = {}) => {
    globalThis.fetch = async () => new Response(body, { status, headers: { "content-type": "application/json", ...headers } })
    return await loader.fetch(`${loader.baseURL}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "deepseek-flash", system: "x", messages: [{ role: "user", content: "hi" }], max_tokens: 8 }),
    })
  }
  try {
    const unauthorized = await call(401, "unauthorized")
    assert.equal(unauthorized.status, 401)
    assert.equal(unauthorized.headers.get("X-Magpie-Sign-In"), "expired")
    assert.equal((await unauthorized.json()).error.code, "session_expired")

    const forbidden = await call(403, "Forbidden")
    assert.equal(forbidden.status, 404)
    assert.equal((await forbidden.json()).error.code, "model_not_found")

    const missing = await call(404, "model not found")
    assert.equal(missing.status, 404)
    assert.equal((await missing.json()).error.code, "model_not_found")

    const limited = await call(429, "rate limited", { "retry-after": "5" })
    assert.equal(limited.status, 429)
    assert.equal(limited.headers.get("retry-after"), "5")
    const limitedBody = await limited.json()
    assert.equal(limitedBody.error.code, "rate_limited")
    assert.match(limitedBody.error.message, /Retry-After=5/)

    const boom = await call(503, "upstream boom")
    assert.equal(boom.status, 503)
    assert.equal((await boom.json()).error.code, "upstream_unavailable")
  } finally {
    globalThis.fetch = original
  }
})

test("百智云 loader 401 也带 X-Magpie-Sign-In: expired 与 code", async () => {
  const { BaizhiAuthPlugin } = await import("../index.mjs")
  const plugin = await BaizhiAuthPlugin({ client: {} })
  const auth = { type: "api", key: `sk-${"c".repeat(32)}` }
  const loader = await plugin.auth.loader(async () => auth)
  const original = globalThis.fetch
  globalThis.fetch = async () => new Response("invalid api key", { status: 401, headers: { "content-type": "application/json" } })
  try {
    const response = await loader.fetch("https://ai-models.app.baizhi.cloud/api/anthropic/v1/messages", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "deepseek-v4-pro", messages: [], max_tokens: 8 }),
    })
    assert.equal(response.status, 401)
    assert.equal(response.headers.get("X-Magpie-Sign-In"), "expired")
    assert.equal((await response.json()).error.code, "session_expired")
  } finally {
    globalThis.fetch = original
  }
})
