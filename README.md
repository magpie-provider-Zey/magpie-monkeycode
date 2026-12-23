<div align="center">

<img src="assets/icon.png" width="112" alt="MonkeyCode">

# MonkeyCode · 百智云 for magpie

### 一个插件三个供应商：MonkeyCode 国内站、国际站和百智云，账号与计费各管各的，登一次百智云自动开出国内站。

[![version](https://img.shields.io/badge/version-0.2.55-111111)](CHANGELOG.md)
[![providers](https://img.shields.io/badge/providers-3-2f81f7)](#通道)
[![protocol](https://img.shields.io/badge/protocol-Anthropic-6ea8fe)](#通道)
[![license](https://img.shields.io/badge/license-MIT-111111)](LICENSE)

<sub>私人仓库 · 仅限受邀成员使用 · 基于 <code>MYCF711/magpie-monkeycode</code> 0.2.55 · 维护 <a href="https://github.com/Zey0829">Zey0829</a></sub>

</div>

---

> 非官方插件，与 MonkeyCode / 百智云没有隶属或合作关系。
> 私人仓库，请勿外传或公开分发。

把 **MonkeyCode 国内站 / 国际站 / 百智云** 三家接进 [magpie](https://usemagpie.ai)：一个插件、三个供应商、各自的账号与计费互不覆盖。国内站用你的**百智云账号**开通（同一份身份，两处通用），国际站与百智云各自独立。

## 通道

| Provider id | 站点 | 登录态 |
|---|---|---|
| `monkeycode` | monkeycode-ai.com（国内站） | 百智云 SSO 复用凭证 |
| `monkeycodeintl` | monkeycode-ai.net（国际站） | 国际站自己的账号 |
| `baizhi` | 百智云 BaiZhiCloud | 百智云账号 |

- 三个供应商各自登录态、各自计费，互不覆盖。国内站与百智云是“一份身份两处通用”，但账号与余额仍是两套。
- **网关请求签名**：MonkeyCode 的网关要求每个请求带 `X-OhMyAgent-Signature`；插件把模型 id 换回平台原值、补 system / instructions 之后，按最终请求体重算签名。
- 推理报文按 Anthropic Messages API（`/v1/messages`）；MonkeyCode 按平台目录与账号档位 / 权限（含 `access_level`）过滤，只列该账号真实有权限、真实可用的模型（含 OpenAI Responses / Chat Completions 协议），档位未知时保守过滤，过滤结果为空才回退原目录；百智云在带凭据的 `provider.models` 里按该 Key 的远端目录缓存过滤内置精选表（每厂商每系列只留最新 / 旗舰且上下文最大的一款，共 22 条；`config` 钩子拿不到 Key，只能列静态表；缓存缺失 / 失败 / 空时回退静态表；更老同系列与远端独有模型默认不列，设 `MAGPIE_BAIZHI_SHOW_ALL=1` 可看远端全量，嵌入类始终排除）。
- **响应回声与 SSE 规范化**：2xx 的 JSON / SSE 里把已知上游回声（平台原值 apiId、旧公开 id 别名、已知假标签）归一为目录公开模型 id（即使 magpie 传进来的 `body.model` 是 apiId，如 `monkeycode-basic/deepseek-flash` → `deepseek-v4.1-flash-1214`）；未知值一律透传，真正换模型仍会暴露；SSE 逐行跨 chunk 保留 LF/CRLF/空行与 `[DONE]`，OpenAI 通道缺 `[DONE]` 自动补齐、Anthropic 通道不误补；`reasoning_content` 与 `reasoning` 双写。
- **错误分类与请求韧性**：401 带 `X-Magpie-Sign-In: expired`，402 额度（`kept`），403 区分签名（`expired`）/ 风控与普通拒绝（`kept`）/ 内容 / 模型权限，404 带 `code=model_not_found`，429 保留 `Retry-After` 与限流头；只在输出前重试一次，`Retry-After` 超过上限不空等；响应头超时 60 秒、SSE 空闲超时 300 秒（没有整条流的 300 秒硬墙钟），错误文本统一脱敏。403 里的网关繁忙 / 风控（如 `TM.*`、「网络繁忙」）按风控 `kept`，不判登录失效；百智云账号级冷却：429 按 `Retry-After`（缺省 60 秒）、403 风控从 30 秒起翻倍封顶 10 分钟，冷却期内本地直接回 429 不再打上游，成功请求清零。
- **多账号按序兜底**：勾几个账号就排几个号，前一个额度用完自动换下一个。
- 模型目录跟随平台上下架；接口抖动时退回上一份快照，不会把列表清空。

## 模型目录

**DeepSeek / GLM / Kimi / Qwen / MiniMax / MiMo / Doubao / Grok / GPT / 混元** —— 登录后跟随平台目录上下架；目录未拉取时用内置快照兜底。百智云对外只列精选表 22 条（每厂商每系列只留最新 / 旗舰且上下文最大的一款）；更老同系列共 30 条（含 `deepseek-v4.1-flash-1017` / `deepseek-flash`、`glm-5`、`kimi-k2.6`、`qwen3.6-plus` 等）不进列表，只保留作旧 id 请求别名、回显归一与能力查表；远端目录里的内部 / 测试条目也不进精选表，要诊断远端全量设 `MAGPIE_BAIZHI_SHOW_ALL=1`（嵌入类始终排除）。

- **名字只说模型**：模型名不带 `· 每日额度` / `· 积分` 这类后缀，显示的是 `DeepSeek V4.1 Flash 1214` 这样的纯模型名；贵不贵看 magpie 的倍率徽章（倍率 = 平台每百万 token 积分单价 ÷ 200，200 为 `1.0×` 基准档）。
- **指纹对齐**：MonkeyCode 国内站 / 国际站的 `deepseek-flash` 统一指纹判定为 **1214**，显示名为 `DeepSeek V4.1 Flash 1214`；公开模型 id 为 `deepseek-v4.1-flash-1214`（上游 `apiId` 仍为 `monkeycode-basic/deepseek-flash`），旧 id `deepseek-flash` 保留为请求别名。
- **百智云 DeepSeek 版本对齐**：旧公开 id 一律保留为请求别名（出站仍发上游原始 `api.id`）——`deepseek-v4-flash` 的公开 id 为 `deepseek-v4.1-flash-1214`（显示名 `DeepSeek V4.1 Flash 1214`，进精选表）；`deepseek-flash` 对应的公开 id `deepseek-v4.1-flash-1017`（显示名 `DeepSeek V4.1 Flash 1017`，后端为多模态 1017）被 1214 取代，降为 legacy：不进列表，旧 id 仍可请求、回显归一、查能力。`deepseek-v4-pro` 与 `deepseek-v4-flash-vision-exp` 的公开 id 与显示名不做版本改名；`deepseek-v4-pro` 仅在回显层把已知月粒度标签 `deepseek-v4-pro-202606` 归一到公开 id。
- **档位前缀不进名字，但决定权限**：平台把同一模型按 `monkeycode-basic/…`、`monkeycode-pro/…`、`monkeycode-ultra/…` 各列一条。超出账号档位的条目不进列表；要看全量设 `MAGPIE_MONKEYCODE_SHOW_ALL_TIERS=1`，那些条目名字后标「需 Pro 档」。
- **额度用完后继续扣积分**：有日额度时（专业版 / 期间版），额度用完仍是这条模型继续扣积分，不跳模型；账号级开关「额度耗尽后消耗积分」默认开启（可在网页控制台关闭）。基础用户一律按积分计费。
- **每日额度与积分是同一账号的两条读数**，不是三个独立额度池：三档的差别是能调哪些模型。
- **积分孪生默认隐藏**：同一模型既有档位条目又有积分条目时，只留档位那条（额度用完自动转积分，能力是超集）。怀疑两档权重不同时设 `MAGPIE_MONKEYCODE_SHOW_CREDIT_TWINS=1`。
- **上下文窗口**：真实窗口 >= 1,000,000 的统一写 `1,000,000`（前端显示 `1M`，不写 1,048,576 让前端变 `1.0M`）；不满 1M 的保留真实 `limit.context` 并写模型 tag（`Math.round(context/1000)+"K"`，如 `259K`；已有 tag 合并成 `K值 · 原tag`，不超过 16 字）。平台没给且模型库查不到时不写 `limit.context`、不写 tag，不编造。
- **能力字段读平台值**：`thinking_enabled` → `capabilities.reasoning`；`toolcall` 默认 true；平台没下发思考档位时 `variants` 保持空。
- **无缓存兜底快照只有两条**（`deepseek-v4.1-flash-1214` / `deepseek-v4-flash`，带平台 apiId；旧 id `deepseek-flash` 仅作请求别名）。

### 代表条目

| 供应商 | 模型 id | 显示名 | 上游 apiId | 上下文 |
|---|---|---|---|---|
| `monkeycode` / `monkeycodeintl` | `deepseek-v4.1-flash-1214` | DeepSeek V4.1 Flash 1214 | `monkeycode-basic/deepseek-flash`（兜底） | 1,000,000（显示 1M） |
| `monkeycode` / `monkeycodeintl` | `deepseek-v4-flash` | DeepSeek-V4-Flash | `monkeycode-basic/deepseek-v4-flash`（兜底） | 1,000,000（显示 1M） |
| `baizhi` | `deepseek-v4-pro` | DeepSeek V4 Pro | 同名 | 1,000,000（显示 1M） |
| `baizhi` | `deepseek-v4.1-flash-1214`（旧 id `deepseek-v4-flash`） | DeepSeek V4.1 Flash 1214 | `deepseek-v4-flash` | 1,000,000（显示 1M） |
| `baizhi` | `deepseek-v4-flash-vision-exp` | DeepSeek V4 Flash Vision (exp) | 同名 | 1,000,000（显示 1M） |
| `baizhi` | `glm-5.4` / `glm-5.3-flash` | 本地已知表名 | 同名 | 1,000,000（显示 1M） |
| `baizhi` | `kimi-k3.1-pro` / `kimi-k2.7-code` | 本地已知表名 | 同名 | 1,000,000 / 262,144（对应 1M / `262K`） |
| `baizhi` | `qwen4-max` / `qwen3.7-plus` / `qwen3.8-flash` | 本地已知表名 | 同名 | 1,000,000（显示 1M） |
| `baizhi` | `minimax-m4` / `minimax-m3.1-flash` | 本地已知表名 | 同名 | 1,000,000（显示 1M） |
| `baizhi` | `mimo-v2.5-pro` / `mimo-v2-flash` | 本地已知表名 | 同名 | 1,000,000 / 262,144（对应 1M / `262K`） |
| `baizhi` | `doubao-seed-2.0-pro` / `doubao-seed-2.0-code` | 本地已知表名 | 同名 | 229,376 / 256,000（对应 `229K` / `256K`） |
| `baizhi` | `grok-4.7` | Grok-4.7 | 同名 | 500,000（`500K`） |
| `baizhi` | `gpt-6.3-astra` / `gpt-6.2-sol` / `gpt-6-luna` / `gpt-5.6-terra` | 本地已知表名 | 同名 | 1,000,000（显示 1M） |
| `baizhi` | `hy3` | Hy3 | 同名 | 192,000（`192K`） |

真实目录以平台下发为准（登录后缓存，TTL 6 小时；刷新失败保留旧缓存与 last-good 副本）。百智云对外只列上面 22 条精选；要诊断远端全量设 `MAGPIE_BAIZHI_SHOW_ALL=1`（嵌入类仍排除）。

### 目录环境变量（平时不用设）

| 变量 | 说明 |
|---|---|
| `MAGPIE_MONKEYCODE_CACHE_DIR` | 模型目录缓存目录（默认 `~/.cache/magpie`） |
| `MAGPIE_MONKEYCODE_CONTEXT_FLOOR` | 1M 上下文窗口下限（只抬不压），只作用于上下文为 1M 的 deepseek flash 系列 |
| `MAGPIE_MONKEYCODE_PROBE` | 刷新目录时逐条探一次网关（默认开）；设 `0` 关闭 |
| `MAGPIE_MONKEYCODE_SHOW_ALL_TIERS` | 设 `1` 连 pro / ultra 条目一起列出并标「需 Pro 档」 |
| `MAGPIE_MONKEYCODE_HIDE_UNLISTED` | 平台标 `is_hidden` 的条目默认照列；设 `1` 隐藏 |
| `MAGPIE_MONKEYCODE_SHOW_CREDIT_TWINS` | 设 `1` 同时显示档位条目与积分条目 |
| `MAGPIE_BAIZHI_SHOW_ALL` | 设 `1` 把百智云远端目录全量列出（含更老同系列与远端独有模型；嵌入类仍排除） |
| `MAGPIE_MONKEYCODE_HEADER_TIMEOUT_MS` | 响应头超时（默认 60000） |
| `MAGPIE_MONKEYCODE_SSE_IDLE_TIMEOUT_MS` | SSE 空闲超时（默认 300000） |
| `MAGPIE_MONKEYCODE_RETRY_AFTER_CAP_MS` | `Retry-After` 上限（默认 10000） |

## 登录与续期

每个供应商只列它真有的入口（`magpie plugin list` 里看到的也正好是这些）：

| 供应商 | 登录入口 | 说明 |
|---|---|---|
| `monkeycode`（国内站） | **用百智云账号开通**（唯一一条） | 平时不用点：百智云登录成功就会自动开通。这条留给补开 / 恢复 |
| `monkeycodeintl`（国际版） | API Key / 账号密码 / 从本机客户端导入 / 浏览器登录 | 国际站自己的入口，**不接**百智云、**不接**邀请码 |
| `baizhi`（百智云） | 从本机客户端导入 / 浏览器登录 | 浏览器里自己挑登录方式（微信扫码 / 支付宝 / 抖音 / GitHub / 观猹 / 账号密码），插件不替你点；登录成功后自动开通国内站 |

### 国内站：跟着百智云自动开通

在「百智云 BaiZhiCloud」卡片上登录成功后，插件用同一份会话走一次平台 SSO，开出国内站账号并写进 magpie 账号库。

- **不阻塞登录**：一次 SSO 要 5~90 秒（要起一次无头浏览器），在后台跑；百智云的登录结果当场返回，自动开通失败只少一张国内站卡，百智云照旧登录成功（失败原因记一行日志）。
- **同一身份不会变两张卡**：按上游账号 id 原位更新；新身份落到确定性键（`monkeycode#<sha8>`），重复登录幂等。
- **写完会回读**：宿主写记录时会“回成功但不落盘”，插件写完再读一遍对账，对不上当没写成。
- **两种情况一律不写**：账号库读不出来（写了会把其它账号挤掉）、或拿不到账号身份。
- **不做启动扫库**：插件启动时不会替你补开历史账号。

### 国内站：手动「用百智云账号开通」

用于已有百智云账号补开，或自动开通失败后重试。按顺序找已有的百智云登录态，前面能用就不往后走：

1. magpie 里已登录的百智云账号（未开通国内站的）→ 不开窗口，一次开一个账号
2. 本机桌面客户端里的百智云登录态 → 不开窗口
3. 本机持久登录态（开窗登录留下的）→ 静默复用，不弹窗
4. 以上都没有 → 打开百智云控制台登录一次，这份登录态留在本机供下次复用

首次开通时由平台自动建号；同一账号再点只更新凭据，不新增卡片。这一格带一个可选邀请码（国内站 `inviter_id`）。

### 百智云：本机导入 / 浏览器登录

- **从本机客户端导入**：装过 MonkeyCode 桌面版并登录过百智云时，一两秒就好，不弹窗口。
- **浏览器登录**：在打开的窗口里自己挑登录方式。窗口里读到会话**不算**登录完成——插件会真的去换一次 Key，换不到就继续等（窗口一开就有匿名会话）。
- 浏览器登录会依次问两格可选邀请码：百智云的 `invite_code`、国内站的 `inviter_id`；「从本机客户端导入」没有输入框，沿用已保存的国内站邀请码。

### 国际版：四条入口

`API Key` / `账号密码登录` / `从本机客户端导入` / `浏览器登录`。国际站不认百智云 SSO（它的 `GET /api/v1/users/login` 302 到自己的授权页，不经过百智云），所以没有「用百智云账号开通」。

### 老凭据照样能用

用 API Key 存的 `{type:"api", key}` 记录照旧解析（`{"access_token":…,"signing_secret":…}`、`oma_…:密钥`、裸 token 三种写法都认），推理不受影响。

## 邀请码

百智云与国内站各有一个 **`invite_preferred`「首选账号作为邀请源」** 开关（默认关，国际站没有这个开关）。

- **关闭（默认）：自动滚动邀请**
  - 百智云用最后注册的账号自己的 8 位邀请码（`GET /api/v1/user/invite-code` 的 `data.invite_code`），不是 user id；取不到就不带，登录照常。
  - 该账号没有对应国内站账号时，国内站的 `inviter_id` 向前找能唯一精确匹配的已开通账号。
  - 有账号时什么都不问，登录直接走。
- **开启：首选账号作为邀请源**
  - 登录时给顶部选择框：最后注册的账号（自动）/ 各账号 / 手动输入邀请码，选完会记住。
  - 首选模式严格使用所选账号；映射不到国内站账号就空着，不会偷偷换成别的号。
  - 选「手动输入邀请码」才出现文本输入框。
- **首次使用（没有任何百智云账号）**：两站各自手动输入兜底，`invite_code` 与 `inviter_id` 互相独立。
- **边界**：两套码互不相通，分别存在 `~/.cache/magpie/baizhi-invite.json` / `monkeycode-invite.json`，首选账号选择存在 `baizhi-invite-source.json`；只在首次注册 / 首次开通那一刻生效；自己邀请自己会被跳过；留空 / 填 `0` / 填 `1` 沿用已保存的码，填别的换成新码并记住；国际站不参与。

## 额度与签到

- **额度与积分如实显示**：每日额度（计费 token）、订阅档位（Basic / Pro / Ultra）、积分余额各一条读数；查不到的显示未知，不编造。
- **账号卡片显示 401 ≠ 推理失效**：额度 / 积分 / 签到走网页会话 Cookie，401 表示该 Cookie 已过期或被上游注销（平台 `/api/v1/users/*` 返回 `401 未授权`）；推理走独立网关 Key，通常不受影响。重新登录该站点刷新网页会话即可恢复额度 / 签到；不要因此删除或重填推理 Key。插件不会把这种网页会话 401 当成推理账号失效，也不会在签到预检失败后继续算 PoW。
- **「基础用户没有日额度」如实说**：平台取消基础用户的每日赠送额度（[官方公告](https://monkeycode.docs.baizhi.cloud/node/01a012e5-d949-76db-96d0-b9cf63283026)），这类账号的「每日额度」显示「平台未发放」，计费全部走积分；专业版 / 期间版仍有额度，照常给占比。
- **百智云账号卡片一屏说清**：「当前档位」行 = 百智云（按量计费）+ 这个号够得着几条（精选 N 条 / 远端目录 M 条）；「每日积分」永远一行——已领取报余额与北京时间 0 点过期，领了且用完说清已用完，没领说「平台未发放」并给领取去处；「可用积分」「充值积分」（有充值才出）与「今日消耗」进度条（已用 = 今日已扣，分母 = 当前可用 + 今日已扣；余额 ≤ 0 退回纯文字，不编分母，流水失败不连累整张卡片）。
- **每日签到（默认关闭）**：三个供应商都有，但默认关闭——关闭时宿主调用 `checkin` 直接返回 `{ outcome: "inactive" }`，不发任何请求。需要时在插件选项开启 `auto_checkin`（或设环境变量）。
  - MonkeyCode 两站：解开厂商的 PoW 验证题后完成；同账号并发只跑一条链（single-flight）。当天签过就不发写请求。
  - 百智云：对应控制台的「每日领积分 +100」。默认走 HTTP 领取链（先读钱包，已领取就零写请求）；开启 `auto_browser_claim` 才用无头 Chromium 跑官方控制台；遇到点选图片验证码默认不代解（返回 `captcha`），只有显式开启 `captcha_solve` 才交给识图模型。
  - 幂等：当天领过就只读一次钱包；并发调用按账号单飞。签到失败不影响推理，额度照常可用。百智云每日积分按**北京时间零点**过期。

### 插件选项

| 选项 | 作用 | 默认 |
|---|---|---|
| `invite_preferred` | 首选账号作为邀请源（国内站 / 百智云） | 关 |
| `auto_checkin` | 自动签到（三站） | 关 |
| `auto_browser_claim` | 百智云用无头浏览器领取每日积分 | 关 |
| `captcha_solve` | 百智云自动点选图片验证码（识图模型 + 真实点击） | 关 |

环境变量可覆盖：`MAGPIE_MONKEYCODE_AUTO_CHECKIN=1` / `MAGPIE_BAIZHI_AUTO_CHECKIN=1` / `MAGPIE_BAIZHI_BROWSER_CLAIM=1` / `MAGPIE_BAIZHI_CAPTCHA_SOLVE=1`；显式 `0` 压过选项。

## 安装与测试

```bash
magpie plugin add github:magpie-provider-Zey/magpie-monkeycode
```

仓库是私有的，本机 git 需要具备对应 GitHub 授权，例如先执行 `gh auth login`。装完确认：

```bash
magpie plugin list
# magpie-monkeycode  on
#   monkeycode (MonkeyCode 猴子编程)      signed in as …
#   monkeycodeintl (MonkeyCode 国际版)
#   baizhi (百智云 BaiZhiCloud)
```

想加第二个账号：在百智云卡片上再登录一个账号（每次都是干净窗口），国内站会跟着自动开出第二个；没自动开出来的，用国内站那条手动入口补一次。

自检与探测：

```bash
node scripts/doctor.mjs          # 只读：入口加载、目录缓存、凭据形状（不打印值）、错误码门禁、3426 可达
node scripts/probe-live.mjs      # 经 3426 shim 发一次 max_tokens=1；校验响应 model 回声与 x-magpie-model 头
node scripts/probe-vision.mjs    # 识图能力探针，默认也走 3426（MAGPIE_GATEWAY 可覆盖）
node scripts/check.mjs           # 工程检查
node scripts/check-ua.mjs .      # 出站 UA 检查
node --test                      # 离线测试
```

全部只读脚本只打本机 3426 shim（不直连 3425），不读凭据原文、不发外部请求。

## 目录结构

```text
index.mjs                    三个插件函数入口（monkeycode / monkeycodeintl / baizhi）
src/sites.mjs                双区站点常量 + MonkeyCode 兜底快照（带 apiId）
src/monkeycode/runtime.mjs   MonkeyCode 钩子装配：目录、loader、usage、checkin、登录方式
src/monkeycode/catalog.mjs   目录条目、显示名、1M 策略、缓存（原子写 / last-good / 账号隔离 / single-flight）
src/monkeycode/error-map.mjs 错误分类（401/402/403/404/429/5xx）
src/monkeycode/response-echo.mjs  JSON/SSE 回声改写、逐行 SSE、[DONE] 补齐、reasoning 双写、空闲超时
src/monkeycode/request-gate.mjs  响应头超时、输出前一次重试、Retry-After 解析与上限
src/monkeycode/credits.mjs / signing.mjs  平台接口（额度/签到）与网关签名原语
src/monkeycode/provision.mjs / sso-import.mjs  百智云登录后自动开通国内站、账号库读写
src/baizhi/site.mjs         百智云常量、22 条精选表与 30 条 legacy（命名 / 上下文 / 别名）
src/baizhi/runtime.mjs      百智云钩子装配（目录 / loader / usage / checkin）与安全默认选项
src/baizhi/catalog.mjs      百智云远端目录缓存（按 Key 隔离、TTL 6 小时、原子写、last-good）
src/baizhi/cooldown.mjs     百智云账号级冷却（429 Retry-After、403 风控退避、按凭据哈希隔离）
src/baizhi/credits.mjs / daily-claim-browser.mjs / captcha-solve.mjs  积分、每日领取、点选验证码
src/options.mjs              插件选项声明与读取
src/redact.mjs               错误文本 / 摘要统一脱敏
src/vision-clock.mjs         识图判角度；网关只走 127.0.0.1:3426 shim
scripts/                     check-error-codes / doctor / probe-live / probe-vision / check-ua / check
tests/                       离线测试
docs/                        协议、计费、邀请与自动开通的取证文档
```

## 已知限制

- 自动签到 / 浏览器自动领积分 / 点选验证码代解默认关闭；不开时 `checkin` 只返回 `inactive`，不发任何请求。
- 百智云点选验证码只在显式开启 `captcha_solve` 时交给 magpie 识图模型；识图判错会换图重试有限轮，仍失败如实报 `captcha`。
- 目录缓存 TTL 6 小时；刷新失败保留旧缓存与 `last-good` 副本，不把列表清空。
- 百智云 `config` 钩子没有账号 Key，读不到按 Key 隔离的远端目录缓存，只列内置静态表；带凭据的 `provider.models` 才按该 Key 的远端目录缓存过滤精选表，默认只列 22 条（更老同系列与远端独有模型不列；`MAGPIE_BAIZHI_SHOW_ALL=1` 可看全量，嵌入类仍排除）。缓存由登录收尾（最多等 8 秒）与请求前的过期后台刷新写入（TTL 6 小时）；过期时先用上一份缓存并后台刷新，缓存缺失 / 失败 / 空时回退静态表，不阻塞登录或列模型；主文件损坏时退回 last-good 副本。
- 百智云账号级冷却只在当前进程内按凭据身份（API Key 哈希）生效，不落盘、不跨进程 / 账号共享，重启后清零。
- 响应 `model` 回声只改写该请求的已知值（apiId / 平台原值 / 旧公开 id 别名 / 已知假标签），并归一为目录公开 id；未知值透传，真实换模型仍会暴露。
- 长流按 SSE 空闲超时（默认 300 秒，有新字节即重置）判定，没有整条流的硬墙钟。
- 自动开通用的是已保存的国内站邀请码（`monkeycode-invite.json`）；「从本机客户端导入」没有输入框，只能沿用已保存的码。
- 「从本机客户端导入」要求桌面版已登录成功并把会话写到本机；桌面版服务器是国内站 / 国际站二选一，装的是另一站时会提示“桌面客户端登录的是另一个站点”。
- 日志 / 错误文本会脱敏，但不会主动上传任何内容。

## 许可与来源

MIT，见 [LICENSE](LICENSE)。归属说明见 [NOTICE.md](NOTICE.md) 与 [PROVENANCE.md](PROVENANCE.md)，变更记录见 [CHANGELOG.md](CHANGELOG.md)。协议取证参考 [dsh-providers-hub](https://github.com/iJetLi/dsh-providers-hub)（MIT）。
