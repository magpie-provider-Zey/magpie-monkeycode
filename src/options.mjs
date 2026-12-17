// src/options.mjs —— 插件选项声明与读取（安全默认：全部关闭）。
//
// 自动签到 / 浏览器自动领积分 / 自动点选验证码都会替用户做「写」动作，
// 默认必须是关的：不开就不发任何请求（checkin 返回 outcome:"inactive"）。
// 读取优先级：环境变量显式 1 / 0 压过插件选项；选项只有严格 true 才算开。

export const AUTO_CHECKIN_KEY = "auto_checkin"
export const AUTO_CHECKIN_OPTION = Object.freeze({
  key: AUTO_CHECKIN_KEY,
  label: "自动签到（默认关闭）",
  description: "开启后宿主自动签到：MonkeyCode 两站解 PoW 签到，百智云领取每日积分。默认关闭；关闭时 checkin 直接返回 inactive，不发任何请求。",
  default: false,
  placement: "top",
})

export const AUTO_BROWSER_CLAIM_KEY = "auto_browser_claim"
export const AUTO_BROWSER_CLAIM_OPTION = Object.freeze({
  key: AUTO_BROWSER_CLAIM_KEY,
  label: "百智云用无头浏览器领取每日积分（默认关闭）",
  description: "开启后在自动签到里先起一次无头 Chromium 跑官方控制台；关闭时只走 HTTP 领取链。默认关闭。",
  default: false,
  placement: "top",
})

export const CAPTCHA_SOLVE_KEY = "captcha_solve"
export const CAPTCHA_SOLVE_OPTION = Object.freeze({
  key: CAPTCHA_SOLVE_KEY,
  label: "百智云自动点选图片验证码（默认关闭）",
  description: "开启后允许把点选验证码图片交给你在 magpie 里设置的识图模型并真实点击；默认关闭，遇到验证码一律如实返回 captcha，请到控制台手动领取。",
  default: false,
  placement: "top",
})

/**
 * 读一个布尔开关：默认 false；环境变量 1/0 优先，其次插件选项 === true。
 * 任何读取异常都按关闭处理。
 */
export function flagEnabled(ctx, provider, key, envName) {
  if (envName) {
    const raw = process.env[envName]
    if (raw === "1") return true
    if (raw === "0") return false
  }
  try {
    return ctx?.magpie?.option?.(provider, key) === true
  } catch {
    return false
  }
}
