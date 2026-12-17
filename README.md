# MonkeyCode 与百智云 for magpie

把 **MonkeyCode 国内站 / 国际站 / 百智云** 三家接进 magpie：一个插件、三个供应商、各自的账号与计费互不覆盖。
国内站用你的**百智云账号**开通（同一份身份，两处通用），国际站与百智云各自独立。

```
3 家供应商 · 国内站与国际站各自独立登录态
国内 MonkeyCode 只走一条路：用你登录过的百智云账号开通（复用登录态，可选填邀请码）
百智云只留两条路：从本机客户端导入 / 浏览器登录（登录页上五种官方方式都行）
```

---

## 功能

- **三个供应商，账号各自独立** —— `monkeycode`（monkeycode-ai.com）、`monkeycodeintl`（monkeycode-ai.net）、`baizhi`（百智云）各自登录态、各自计费，互不覆盖。国内站与百智云是"一份身份两处通用"，但两家的账号与余额仍是两套
- **登录面按站点收敛** —— 国内站统一走百智云 SSO 复用凭证；百智云只保留「从本机客户端导入」和「浏览器登录」；国际版保留它自己的四条入口（见下「登录」）
- **百智云登录即自动开通国内站** —— 本机导入或浏览器登录成功后，后台用同一份会话开通国内站账号并写进 magpie；
  不阻塞百智云登录，失败也不影响它（自动开通是顺手做的事）
- **网关请求签名** —— MonkeyCode 的网关要求每个请求带 `X-OhMyAgent-Signature`；插件把模型 id 换回平台原值、补 system / instructions 之后，按最终 body 重算签名
- **响应回声与 SSE 规范化** —— 2xx 的 JSON / SSE 里把已知上游回声（平台原值 apiId / 已知假标签）改回请求的 magpie 模型 id，未知值一律透传；SSE 逐行跨 chunk 保留 LF/CRLF/空行与 `[DONE]`，OpenAI 通道缺 `[DONE]` 补齐、Anthropic 通道不误补；`reasoning_content` 与 `reasoning` 双写
- **错误分类与请求韧性** —— 401 带 `X-Magpie-Sign-In: expired`，402 额度（kept），403 拆签名 / 风控 / 内容 / 模型权限，404 带 `code=model_not_found`，429 保留 `Retry-After` 与限流头；只在输出前重试一次、`Retry-After` 超过上限不空等；响应头超时 60s、SSE 空闲超时 300s（不再有 300s 整条流硬墙钟），错误文本统一脱敏
- **自动任务默认关闭** —— 三站自动签到、百智云浏览器自动领积分、百智云点选验证码代解都默认关闭；关闭时 `checkin` 返回 `inactive` 且零请求
- **额度与积分如实显示** —— 每日额度（计费 token）、订阅档位（Basic / Pro / Ultra）、积分余额各一条读数；查不到的显示未知，不编造
- **额度用完后默认走积分** —— 官方前端的账号级开关「额度耗尽后消耗积分」默认是开的；目录里每条模型的贵不贵看名字旁的倍率徽章（见「模型」）
- **「基础用户没有日额度」如实说** —— 平台自 2026-11-11 起取消基础用户的每日赠送额度（[官方公告](https://monkeycode.docs.baizhi.cloud/node/01a012e5-d949-76db-96d0-b9cf63283026)）：这类账号的「每日额度」那条写「平台未发放」，计费全部走积分；专业版 / 期间版仍有额度，那条照常给占比
- **每日签到（默认关闭）** —— MonkeyCode 两站解开厂商 PoW 验证题后签到，今天签过就不发写请求；可在插件选项开启
- **多账号按序兜底** —— 勾几个账号就排几个号，前一个额度用完自动换下一个
- **模型目录跟随平台** —— 登录后跟随平台上下架；接口抖动时退回上次快照，不会把列表清空

---

## 登录

每个供应商只列**它真的有**的入口（`magpie plugin list` 里能看到的也正好是这些）：

| 供应商 | 登录入口 | 说明 |
|---|---|---|
| `monkeycode`（国内站） | **用百智云账号开通**（唯一一条） | 平时不用点：百智云登录成功就会自动开通。这条入口留给"补开 / 恢复" |
| `monkeycodeintl`（国际版） | API Key / 账号密码 / 从本机客户端导入 / 浏览器登录 | 国际站自己的入口，**不接**百智云、**不接**邀请码 |
| `baizhi`（百智云） | 从本机客户端导入 / 浏览器登录 | 浏览器里自己挑登录方式，插件不替你点；登录成功后会自动开通国内站 |

### 国内站：跟着百智云自动开通

**在「百智云 BaiZhiCloud」卡片上登录（本机导入或浏览器登录）成功后，插件会自动把国内站账号开出来**
——用同一份会话走一次平台 SSO，然后写进 magpie 的账号库。不需要你再去点第二次。

- **不阻塞登录**：一次 SSO 要 5~90 秒（要起一次无头浏览器），所以它在后台跑；百智云的登录结果**当场**返回，
  自动开通失败了也只少一张国内站卡，**百智云照旧登录成功**（失败原因会记一行日志）。
- **同一个身份不会变成两张卡**：按上游账号 id 原位更新；新的身份落到确定性键（`monkeycode#<sha8>`），
  重复登录天然幂等。
- **写完会回读**：宿主写记录时会"回成功但不落盘"，所以插件写完再读一遍对账；对不上就当没写成。
- **两种情况一律不写**：账号库读不出来（写了会把你的其它账号挤掉）、或拿不到账号身份（会变成"每登一次多一张卡"）。
- **不做启动扫库**：插件启动时**不会**替你补开历史账号 —— 那等于每次开机都起浏览器，还可能在你不期待的时候用掉邀请码。

### 国内站：手动「用百智云账号开通」（补开 / 恢复用）

这条入口保留着，用于**上线前就已经登录过的百智云账号**补开，或自动开通失败后重试。点一次，插件按这个顺序
找**已有的**百智云登录态，前面能用就不往后走：

1. **magpie 里已登录的百智云账号**（还有没开通国内站的）→ 完全不开窗口，一次开通一个账号
2. **本机桌面客户端里的百智云登录态** → 不开窗口
3. **本机持久登录态**（上一次从这个入口开窗登录时留下的）→ 静默复用，不弹窗
4. 以上都没有 → 打开百智云控制台让你登一次；这份登录态会留在本机，下次直接复用

开通出来的就是**你那个百智云账号对应的 MonkeyCode 账号**（首次开通时由平台自动建号）。
同一个账号再点一次只会更新凭据，不会变成两张卡 —— magpie 按上游账号 id 去重。
这一格上也有**一个**可选邀请码（国内站的 `inviter_id`），见下「邀请码」。

### 百智云：本机导入 / 浏览器登录

- **从本机客户端导入**：装过 MonkeyCode 桌面版并登录过百智云 → 一两秒就好，不弹任何窗口
- **浏览器登录**：在打开的窗口里自己挑 —— **微信扫码 / 支付宝 / 抖音 / GitHub / 观猹**（外加账号密码）；
  插件只做一件事：等你登完，读会话、换网关 Key。**它不会替你点任何一种方式**
- 窗口里读到会话**不算**登录完成：插件会真的去换一次 Key，换不到就继续等（窗口一开就有匿名会话）
- **登录成功就会自动开通国内站**（见上一节）。浏览器登录会依次问你**两格可选邀请码**：
  百智云的 `invite_code`、国内站的 `inviter_id`；「从本机客户端导入」没有输入框，它沿用**已保存**的
  国内站邀请码（自动开通会用到它）

### 国际版：四条入口原样

`API Key` / `账号密码登录` / `从本机客户端导入` / `浏览器登录`。

> 国际站**不认**百智云 SSO：它的登录入口是它自己的（GitHub / Google / 账号密码），
> `GET /api/v1/users/login` 302 到它自己的授权页、不经过百智云。所以国际站上没有「用百智云账号开通」，
> 留了也只会让用户对着一个必然超时的流程等几分钟。

### 老凭据照样能用

登录入口收敛**不影响**已经落盘的账号：国内站与百智云过去用 API Key 存的
`{type:"api", key}` 记录，插件仍然照旧解析（`{"access_token":…,"signing_secret":…}`、
`oma_…:密钥`、裸 token 三种写法都认），推理不受影响。想重新登录时走上面那张表里对应的入口即可。

---

## 邀请源（顶部开关，不是新按钮）

百智云与国内站各有一个 **`invite_preferred`「首选账号作为邀请源」** 开关，位置在账号下方（`placement: top`）。
国际站没有这个开关。

**关闭（默认）：自动滚动邀请**

- 百智云那一路用**最新注册账号自己的 8 位邀请码**（`GET /api/v1/user/invite-code` 的
  `data.invite_code`，8 位字母数字）—— **不是** user id。取不到就**不带**，登录照常。
- 如果最新那个账号还没有对应的国内站账号，国内站的 `inviter_id` 会**向前找最近一个能唯一精确匹配的已开通账号**，
  不漏掉猴站邀请；百智云那一路仍然是最新账号，不会被替换。
- 有账号时**什么都不问**，登录直接走。

**开启：首选账号作为邀请源**

- 登录时给一个**顶部选择框**：最新账号（自动）/ 各账号 / 手动输入邀请码，选完会记住。
- 首选模式**严格**使用你选的账号；映射不到国内站账号就**空着**，不会偷偷换成别的号。
- 选「手动输入邀请码」才出现原来的文本输入框：百智云「浏览器登录」两格（`invite_code` → `inviter_id`），
  国内站「用百智云账号开通」一格（`inviter_id`）。

**首次使用（还没有任何百智云账号）**

- 两站各自手动输入兜底：百智云的 `invite_code` 与国内站的 `inviter_id` **分别独立**，缺一路不清空另一路。

规则与边界：

- **两套码互不相通**，分别存在 `~/.cache/magpie/baizhi-invite.json` / `~/.cache/magpie/monkeycode-invite.json`；
  首选账号的选择另存 `~/.cache/magpie/baizhi-invite-source.json`。
- **只在首次注册 / 首次开通那一刻生效**，事后补不了；**自己邀请自己会被跳过**。
- 留空 / 填 `0` / 填 `1` = 沿用上一次的码；填别的 = 换成新码并记住。
- **国际版不参与**：这个开关、选择框与文本输入在国际站上都不存在。

---

## 模型

**DeepSeek / GLM / Kimi / Qwen / MiniMax** —— 登录后跟随平台目录上下架；目录还没拉到时用内置快照兜底，不写死模型数量。

**名字只说「这是什么模型」，贵不贵看 magpie 的倍率徽章**：0.2.52 起模型名里不再带
`· 每日额度` / `· 积分` 这类后缀，卡片上显示的就是 `DeepSeek V4.1 Flash 1214`、`GLM-5.3-Flash`
这样的纯模型名，名字旁边一个 `1.0×` / `4.0×` 的倍率徽章说明这条多贵
（倍率 = 平台下发的每百万 token 积分单价 ÷ 200，200 就是 `1.0×` 的基准档）。
早先那套后缀在基础账号上自相矛盾：平台自 2026-11-11 起不再给基础用户发放每日赠送额度，名字却写着「每日额度」。

- **2026-12-17 指纹对齐**：模型实验室 12-17 统一指纹判定 MonkeyCode 国内站 / 国际站
  `deepseek-flash` 均为 **1214**（99.6% / 96.8%），显示名覆盖同步为 `DeepSeek V4.1 Flash 1214`；模型 id 不动
- **档位前缀不进名字，但它决定权限**：平台把同一个模型按 `monkeycode-basic/…`、`monkeycode-pro/…`、
  `monkeycode-ultra/…` 各列一条。超出你账号档位的条目默认不进列表（basic 调 pro / ultra 前缀会被上游 403）；
  要看全量设 `MAGPIE_MONKEYCODE_SHOW_ALL_TIERS=1`，那些条目的名字后标「需 Pro 档」
- **有日额度时（专业版 / 期间版），额度用完之后还是这条模型继续扣积分** —— 不会"跳到另一条模型"上。
  账号级开关「额度耗尽后消耗积分」默认就是开的（可在网页控制台关掉）。基础用户一律按积分计费，
  实际有没有日额度看卡片上「每日额度」那一条，它写「平台未发放」就是没有
- **每日额度与积分是同一个账号的两条读数**，不是三个独立额度池：三档的差别是**能调哪些模型**，额度只有一个当日读数
- **积分孪生默认隐藏**：同一个模型如果既有档位条目又有积分条目，列表里只留档位那条（它额度用完会自动转积分，能力是超集）。
  怀疑两档其实不是同一权重时，设 `MAGPIE_MONKEYCODE_SHOW_CREDIT_TWINS=1` 让两条都出来
- **上下文窗口只声明有实测证据的**：只有实测过 1M 的 deepseek flash 系列报 1,048,576；其余模型照平台 `context_limit`，
  平台没给时查 magpie 模型库，查不到报 0，不编造。这个字段会被 agent 拿去算压缩阈值，谎报比缺一条更糟
- **能力字段读平台值**：`thinking_enabled` → `capabilities.reasoning`；`toolcall` 默认 true（2026-12-09 实测全部可调模型支持工具）；
  平台没下发思考档位时 `variants` 保持空，不编造
- **无缓存兜底快照只有两条**（`deepseek-flash` / `deepseek-v4-flash`，带平台 apiId）：`glm-5` 与 `deepseek-v4-pro` 在 12-15 审计判 absent 已移出

### 模型表（代表条目）

| 供应商 | 模型 id | 显示名 | 上游 apiId | 上下文 |
|---|---|---|---|---|
| `monkeycode` / `monkeycodeintl` | `deepseek-flash` | DeepSeek V4.1 Flash 1214 | `monkeycode-basic/deepseek-flash`（兜底） | 1,048,576 |
| `monkeycode` / `monkeycodeintl` | `deepseek-v4-flash` | DeepSeek-V4-Flash | `monkeycode-basic/deepseek-v4-flash`（兜底） | 1,048,576 |
| `baizhi` | `deepseek-v4-pro` / `deepseek-v4-flash` / `deepseek-flash` / `deepseek-v4-flash-vision-exp` | 本地已知表名 | 同名 | 1,048,576 |

> 真实目录以平台下发为准（登录后缓存）；上表只列兜底快照与已知能力代表条目。

### 文件对照

| 文件 | 职责 |
|---|---|
| `index.mjs` | 三个插件函数入口（monkeycode / monkeycodeintl / baizhi） |
| `src/sites.mjs` | 双区站点常量 + MonkeyCode 兜底快照（带 apiId） |
| `src/monkeycode/runtime.mjs` | MonkeyCode 钩子装配：目录、loader、usage、checkin、登录方式 |
| `src/monkeycode/catalog.mjs` | 目录条目、显示名、1M 策略、缓存（原子写 / last-good / 账号隔离 / single-flight） |
| `src/monkeycode/error-map.mjs` | 错误分类（401/402/403/404/429/5xx）、`errorResponse`、`upstreamError` |
| `src/monkeycode/response-echo.mjs` | JSON/SSE 回声改写、逐行 SSE、`[DONE]` 补齐、reasoning 双写、空闲超时 |
| `src/monkeycode/request-gate.mjs` | 响应头超时、输出前一次重试、Retry-After 解析与上限 |
| `src/monkeycode/credits.mjs` / `signing.mjs` | 平台接口（额度/签到）与网关签名原语 |
| `src/monkeycode/provision.mjs` / `sso-import.mjs` | 百智云登录后自动开通国内站、账号库读写 |
| `src/baizhi/runtime.mjs` | 百智云钩子装配与安全默认选项 |
| `src/baizhi/credits.mjs` / `daily-claim-browser.mjs` / `captcha-solve.mjs` | 积分余额、每日领取（默认关闭）、点选验证码（默认关闭） |
| `src/options.mjs` | 插件选项声明与读取（`auto_checkin` / `auto_browser_claim` / `captcha_solve`，默认 false） |
| `src/redact.mjs` | 错误文本 / 摘要统一脱敏 |
| `src/vision-clock.mjs` | 识图判角度；网关只走 127.0.0.1:3426 shim |
| `scripts/check-error-codes.mjs` | 错误码门禁（R1–R9） |
| `scripts/doctor.mjs` / `scripts/probe-live.mjs` | 只读自检 / 经 3426 的最小 live 探测 |
| `scripts/check-ua.mjs` / `check.mjs` | 出站 UA 与插件规定检查 |

### 已知限制

- 自动签到 / 浏览器自动领积分 / 点选验证码代解默认关闭；不开时 `checkin` 只返回 `inactive`，不发任何请求
- 百智云点选验证码只在显式开启 `captcha_solve` 时交给 magpie 识图模型；识图判错会换图重试有限轮，仍失败如实报 `captcha`
- 目录缓存 TTL 6 小时；刷新失败保留旧缓存与 `last-good` 副本，不把列表清空
- 响应 model 回声只改写本次请求的已知值（apiId / 平台原值 / 已知假标签）；未知值透传，真实换模型仍会暴露
- 长流按 SSE 空闲超时（默认 300s，有新字节即重置）判定，不再有整条流的 300s 硬墙钟
- 日志/错误文本会脱敏，但不会主动上传任何内容

### 插件选项

| 选项 | 作用 | 默认 |
|---|---|---|
| `invite_preferred` | 首选账号作为邀请源（国内站 / 百智云） | 关 |
| `auto_checkin` | 自动签到（三站） | 关 |
| `auto_browser_claim` | 百智云用无头浏览器领取每日积分 | 关 |
| `captcha_solve` | 百智云自动点选图片验证码（识图模型 + 真实点击） | 关 |

环境变量可覆盖（`MAGPIE_MONKEYCODE_AUTO_CHECKIN=1` / `MAGPIE_BAIZHI_AUTO_CHECKIN=1` /
`MAGPIE_BAIZHI_BROWSER_CLAIM=1` / `MAGPIE_BAIZHI_CAPTCHA_SOLVE=1`），显式 `0` 压过选项。

### 六个环境变量（调目录用的，平时不用设）

| 变量 | 说明 |
|---|---|
| `MAGPIE_MONKEYCODE_CACHE_DIR` | 模型目录缓存的**目录**（文件名 `monkeycode-models-<provider>.json`，按账号另有 `__<hash>` 文件）。默认 `~/.cache/magpie` |
| `MAGPIE_MONKEYCODE_CONTEXT_FLOOR` | 1M 上下文窗口的**下限**（只抬不压），只作用于实测 1M 的 deepseek flash 系列；其余模型照平台值或模型库查表 |
| `MAGPIE_MONKEYCODE_PROBE` | 刷新目录时**逐条探一次网关**。默认开：只把 `absent` 剔出列表；设 `0` 关掉 |
| `MAGPIE_MONKEYCODE_SHOW_ALL_TIERS` | 默认只列当前档位能调的条目；设 `1` 连 pro / ultra 条目一起列并标「需 Pro 档」 |
| `MAGPIE_MONKEYCODE_HIDE_UNLISTED` | 平台标 `is_hidden` 的条目默认照列；设 `1` 隐藏 |
| `MAGPIE_MONKEYCODE_SHOW_CREDIT_TWINS` | 同模型档位条目与积分条目默认只留档位那条；设 `1` 两条都显示 |

请求韧性相关（都有保守默认，一般不用设）：`MAGPIE_MONKEYCODE_HEADER_TIMEOUT_MS`（默认 60000）、
`MAGPIE_MONKEYCODE_SSE_IDLE_TIMEOUT_MS`（默认 300000）、`MAGPIE_MONKEYCODE_RETRY_AFTER_CAP_MS`（默认 10000）。
另有一个 `MAGPIE_MONKEYCODE_TIER_FILTER=1`：把「刷新目录时先按档位收窄一份再落盘」这一步开回来（离线单测用）。


> 完整代表模型见上文「模型表」。模型目录随时上下架，全表抄进 README 一个月就过期；
> 装好以后 `magpie plugin list` 拿到的才是真实的全部。

---

## 签到

**三个供应商都有每日签到，但默认关闭**（安全默认）：

- 关闭时宿主调用 `checkin` 直接返回 `{ outcome: "inactive" }`，**不发任何请求**；
- 需要时在插件选项开启 `auto_checkin`（或设 `MAGPIE_MONKEYCODE_AUTO_CHECKIN=1` / `MAGPIE_BAIZHI_AUTO_CHECKIN=1`）。
- **MonkeyCode 两站**：解开厂商的 PoW 验证题后完成；同账号并发只跑一条链（single-flight）。
- **百智云**：对应控制台的「每日领积分 +100」。默认只走 HTTP 领取链（先读钱包，已领取就零写请求）；
  开启 `auto_browser_claim` 才会用无头 Chromium 跑官方控制台；即便开了浏览器路径，
  遇到点选图片验证码默认也**不代解**（如实返回 `captcha`），只有显式开启 `captcha_solve` 才交给识图模型。

幂等：今天领过就只读一次钱包；并发调用按账号单飞，不会重复领取。签到失败不影响推理 ——
额度照常可用，只是当天没拿到奖励。百智云每日积分仍在**北京时间零点**过期。

---

## 自检与探测

```bash
node scripts/doctor.mjs          # 只读：入口加载、目录缓存、凭据形状（不打印值）、错误码门禁、3426 可达
node scripts/probe-live.mjs      # 经 3426 shim 发一次 max_tokens=1；校验响应 model 回声与 x-magpie-model 头
node scripts/probe-vision.mjs    # 识图能力探针，默认也走 3426（MAGPIE_GATEWAY 可覆盖）
```

全部只读、只打本机 3426 shim（禁止直连 3425），不读凭据原文、不发外部请求。

---

## 安装

npm 上目前没有 `magpie-monkeycode` 包，GitHub 仓库也未配置 `magpie-plugin` topic，**发现**页搜索安装不可用。当前公开安装走仓库：

```bash
magpie plugin add github:MYCF711/magpie-monkeycode
```

装好后按你要用的供应商选一条路：

- **百智云**：**从本机客户端导入**（最快，不弹窗）或**浏览器登录**（微信 / 支付宝 / 抖音 / GitHub / 观猹 / 账号密码）。
  登录成功就**自动**开出国内站账号，不用再点第二次
- **国内站**：通常什么都不用做。只有两种情况需要点「用百智云账号开通」：① 这个百智云账号是插件**装好之前**就登录过的（不会自动补开）；
  ② 自动开通失败、想重试一次
- **国际版**：四条任选。已经拿到网关密钥 → 点 `API Key`，粘 `{"access_token":"oma_…","signing_secret":"…"}`（也接受 `oma_…:密钥` 一行）

想加第二个账号：在百智云卡片上再登录一个账号（每次都是干净窗口，不会读到上一个号的登录态），国内站会跟着自动开出第二个；
没自动开出来的，用国内站那条手动入口补一次（一次开一个）。

### 装完确认

下面的命令只用于检查安装结果，不是另一条安装路径：

```bash
magpie plugin list
# magpie-monkeycode  on
#   monkeycode (MonkeyCode 猴子编程)      signed in as 观猹员 ####
#   monkeycodeintl (MonkeyCode 国际版)
#   baizhi (百智云 BaiZhiCloud)
```

---

## 常见问题

**国内站为什么没有 API Key / 账号密码登录了？** 国内站统一通过百智云 SSO 复用凭证，所以只保留一条入口。
以前用 API Key 存下来的账号**不会失效**（见「老凭据照样能用」）；要换号就在百智云那张卡上换个号，国内站会跟着自动开通。

**百智云登录成功了，国内站卡片却没出现？** 自动开通是后台跑的，可能还在路上（一次 SSO 要几十秒），刷新一次列表看看；
仍然没有就点国内站那张卡的「用百智云账号开通」手动补一次 —— 它在百智云卡片上登录过的账号里挨个找，一次开一个。
自动开通失败不会影响百智云本身，失败原因会记一行日志。

**自动开通用的是哪个邀请码？** 用**已保存的国内站邀请码**（`monkeycode-invite.json`）。浏览器登录时可以在第 2 格填/换它；
「从本机客户端导入」没有输入框，所以沿用它。百智云自己那格 `invite_code` 只影响百智云账号的注册，两者不会混用。

**点了「用百智云账号开通」却提示已经有这个账号？** magpie 按上游账号 id 去重：同一个百智云账号只能对应一个国内站账号，
再开通只会更新凭据。要加新号，先在百智云卡片上换一个账号登录，再点开通。

**邀请码填了没生效？** ① 它只在**首次注册 / 首次开通**那一刻生效，事后补不上；② 两套码不通用 ——
百智云的码填第 1 格，国内站要填的是 MonkeyCode 的邀请人 id（第 2 格）；③ 国际版不接邀请码；
④ 「从本机客户端导入」用的是**已保存**的国内站码，想换码要先在浏览器登录那两格里填一次。

**「从本机客户端导入」说没读到登录态？** 桌面版要**先登录成功**才会把会话写到本机。打开桌面版登一次，再回来点。
桌面版的服务器是**国内站 / 国际站二选一**的，插件只认本站那份 —— 装的是另一站时代码会说「桌面客户端登录的是另一个站点」，
切换过去重登一次即可。

**国际版点网页登录，界面报「已登录，但 magpie 无法列出它」？** 0.2.36 已修。根因不在国际站：magpie 的插件宿主只在登录结果带
`refresh` 字段时才把 oauth 登录写进 `plugin-auth.json`，缺这一格时界面照旧显示成功、账号却没落盘。升级后重登一次即可。

**为什么模型列表里少了一条？** 平台把同一个模型列了两条（一条带档位前缀、一条不带前缀走积分），
默认只留档位那条 —— 它额度用完会自动转积分，能力是超集。想两条都看：设环境变量 `MAGPIE_MONKEYCODE_SHOW_CREDIT_TWINS=1` 再刷新。

**为什么看不到 pro / ultra 档的模型？** 这些模型需要对应订阅。插件按账号当前档位过滤目录，basic 账号不会看到没有权限的 pro / ultra 条目；这不是列表坏了，也不存在一个叫「已锁定」的标记。

**额度条写着「平台未发放（基础用户自 2026-11-11 起无每日赠送额度）」？** 这是平台的政策，不是插件读不到：
官方自 2026-11-11 起取消基础用户的每日赠送额度（[公告](https://monkeycode.docs.baizhi.cloud/node/01a012e5-d949-76db-96d0-b9cf63283026)），
钱包里的 `daily_token_limit` 与 `daily_token_balance` 从此下发 **0**。这类账号只剩「积分余额」一条读数，
计费全部走积分（签到仍然每天 +100 积分）。专业版 / 期间版账号不受影响，额度那条照常显示占比。

**额度条显示「剩余额度未知」？** 平台接口暂时读不到（网络抖动或未登录态查额度）。推理不受影响，下一轮刷新会恢复。

---

## 参考源

| 来源 | 用在哪 |
|---|---|
| [magpie 插件脚手架](https://github.com/usemagpie/magpie-plugin-scaffold) | 钩子契约、`src/` 通用件（`session-login` / `browser-login` / `quota` / `store` 等） |
| [dsh-providers-hub](https://github.com/iJetLi/dsh-providers-hub) | MonkeyCode 供应商的协议取证（端点、签名头、错误码） |
| MonkeyCode 桌面客户端（`com.chaitin.baizhi.monkeycode`） | cookie 落盘位置与字段形态（用于「从本机客户端导入」） |
| Anthropic Messages API | 推理报文形态（MonkeyCode 走 `/v1/messages`） |

实现与取证细节见 [docs/internals.md](./docs/internals.md)；
自动开通（百智云登录 → 国内站写回）的契约见 [docs/automatic-credential-reuse.md](./docs/automatic-credential-reuse.md)；
计费口径与目录规则见 [docs/monkeycode-model-billing.md](./docs/monkeycode-model-billing.md)；
邀请机制的一手取证见 [docs/baizhi-invite-research.md](./docs/baizhi-invite-research.md)。

## 许可

MIT，见 [LICENSE](./LICENSE)；归属说明见 [NOTICE.md](./NOTICE.md)。

> 更新记录：[CHANGELOG.md](./CHANGELOG.md)
