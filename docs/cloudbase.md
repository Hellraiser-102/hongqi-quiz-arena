# 在新环境部署和验收

## 使用微信云开发环境

小程序使用 `wx.cloud` 和微信平台提供的 `OPENID`。以正式小程序 AppID 在微信开发者工具中打开本项目，并使用微信公众平台账号创建或选择与它关联的测试环境。使用传统文档型数据库。需要迁移到独立腾讯云 CloudBase 时，先核对其身份接入与 SDK 迁移要求。

先查看控制台标注的云函数版本。本指南的部署步骤面向传统文档库和云函数 V1。腾讯云正逐步为新环境提供 V2，V2 对运行时、服务端 SDK 及 API Key 有不同要求。若自己的控制台只提供 V2，应先做兼容验证，避免将 V1 的云端验收结果套用到 V2。

截至 2026 年 12 月 6 日，腾讯云控制台新建环境采用 PostgreSQL。若使用 PG 的文档库插件，需要先适配 Web 和服务端 SDK 版本及云函数权限，重新验证微信身份与数据访问。微信云开发的免费试用则要求小程序无云环境，或此前的环境已注销超过一个月。已有环境时，先核对独立测试环境的资格和计费规则。[腾讯云环境模式](https://cloud.tencent.com/document/product/876/121103) · [PG 模式兼容要求](https://docs.cloudbase.net/quick-start/pg-overview) · [微信云开发计费规则](https://developers.weixin.qq.com/miniprogram/dev/wxcloudservice/wxcloud/billing/Billing_Instructions)

1. 将测试环境 ID 写入 `miniprogram/cloud-env.js`。通过开发者工具详情页确认实际 AppID，仓库中的 `touristappid` 是占位值。
2. 按下一节创建空集合、配置客户端权限和索引。保持环境 ID、数据库和两支云函数一致。
3. 部署 `cloudfunctions/admin` 和 `cloudfunctions/quiz` 为普通 Node.js 云函数，入口为 `index.main`。优先选控制台支持的 Node.js 24.11 或 22.21。分别使用各自的 `package.json` 和 `package-lock.json` 安装依赖。可以在每个目录执行 `npm ci --omit=dev` 后上传带依赖的包，并检查实际可用的部署选项。测试起始超时建议为管理函数 60 秒、答题函数 10 秒，再按测量结果调整。
4. 在管理函数环境变量中配置随机且互不相同的 `ADMIN_PASSWORD`、`SCREEN_PASSWORD`，两者至少 16 个字符。加设独立的 `AUTH_SIGNING_SECRET`。可分别用 `openssl rand -base64 24` 生成两个口令，用 `openssl rand -hex 32` 生成签名密钥。限制云函数配置和日志的查看权限。
5. 在 Web 身份认证配置中开启匿名登录，把测试和正式网页的域名添加到安全来源列表。按环境控制台支持的规则填写 [云函数调用规则样例](../deploy/function-permissions.json)。其中 `admin` 允许建立了 CloudBase 身份的 Web 请求进入应用层角色认证，`quiz` 需要微信身份并在服务端校验 `OPENID`。核对默认规则仍拒绝未列出的云函数。

[微信小程序 SDK](https://cloud.tencent.com/document/product/876/19385) · [云函数部署](https://docs.cloudbase.net/cloud-function/quick-start) · [云函数 V2](https://docs.cloudbase.net/cloud-function/v2) · [函数权限](https://docs.cloudbase.net/cloud-function/security-rules) · [Web SDK v2](https://docs.cloudbase.net/authentication-v2/method/sdk-init) · [独立 CloudBase 迁移](https://docs.cloudbase.net/recipes/migrate-wxcloud-to-cloudbase)

## 集合与访问权限

创建 `answers`、`matches`、`papers`、`questions`、`scores`、`users`、`admin_auth`。每个集合选「仅管理端可读写」，或在传统文档数据库中使用等效的 [集合安全规则样例](../deploy/collection-permissions.json)。浏览器和小程序通过云函数访问数据。按控制台要求给云函数服务身份授权，并在测试环境验证客户端确实无法直接读取试卷、答案、成绩、认证状态和限流记录。

按[索引清单](../deploy/database-indexes.json)在控制台创建普通非唯一索引。 `1` 表示升序，`-1` 表示降序，复合索引按文件中字段的顺序设置。这个文件供人工录入和核对。保留平台自带的 `_id` 唯一索引。若控制台对复合索引中的系统字段有限制，在真实环境用等值过滤和游标查询复核可用索引与耗时。

`admin_auth` 保存应用会话和登录限流状态。会话最长 90 分钟。显式退出会尝试服务端撤销。同角色和身份重新登录也会替换旧会话。在控制台可按保留政策清理 `kind` 为 `principal` 且 `expiresAt` 已过的文档。保留 `kind` 为 `rate` 的全角色限流记录。应用会独立判断过期。

赛事集合、试卷、成绩与题库历史可能包含应受保护的数据。重置本场只开启新轮次并沿用报名名单和题库批次，旧轮次的记录仍留在服务端。根据活动的留存政策在控制台设置备份和清理策略，活动公示只使用确认可公布的显示字段。现有业务数据应在单独副本中做迁移评估，再决定是否导入。

[文档库规则](https://docs.cloudbase.net/database/security-rules) · [索引管理](https://docs.cloudbase.net/database/data-index)

## 网页管理后台和大屏

从仓库根目录在 macOS、Linux 或 Windows 的 WSL 中执行。准备资源需要 Node.js 22 或 24、npm、`sh`、`curl`、`tar` 和 `shasum`。

```sh
sh web/prepare-assets.sh
cp web/config.example.js web/config.js
python3 -m http.server 8080 --bind 127.0.0.1 --directory web
```

在 `web/config.js` 填入测试环境的 `cloudEnv` 和 `cloudRegion`。浏览器读取该文件，里面只放客户端配置。可选的 `signupQrUrl` 留空时会隐藏二维码。通过 `/admin/` 和 `/screen/` 打开两套页面，用不同口令登录。访问本机页面前，先核对 CloudBase 是否接受所用本机来源。需要在测试站点访问时，用 HTTPS 并登记该域名。部署准备完毕的 `web/` 目录，保留静态资源、[第三方声明](../web/third-party-notices.md)和生成的许可文件。

## 本地两场赛事验收

在 Node.js 22 或 24 下，从仓库根目录运行 `npm test`。只运行两场赛事可用 `node --test test/acceptance.test.cjs`。测试以合成题库和选手身份运行，无需 AppID、云凭证或 CloudBase 环境。

| 模拟赛事 | 流程与核对项 |
| --- | --- |
| 第一场 | 6 人报名、自然到期。模拟答案和交卷回执丢失后重试、重进恢复、宽限期交卷和离线补算。核对 5 份成绩、榜单前三名及剩余 2 名选手的抽奖结果。 |
| 第二场 | 更换题库重新建赛，6 人重新报名、主持人提前结束。核对前后场次隔离、5 份成绩、同分排序、导出数据、抽奖结果和重跑后的状态。 |

测试执行小程序页面逻辑、后台与大屏脚本，以及 `admin` 和 `quiz` 的实际处理函数。测试使用内存数据库、模拟身份和网络及可控时钟。真实端渲染、微信与 Web 鉴权、数据库事务和索引、云函数超时及峰值容量仍需在独立环境实测。

## 真实云端验收清单

使用全新测试环境、测试口令和合成题目。需要至少四名测试参与者验证抽奖池排除前三名后的正常路径。

1. 验证微信 AppID 能调用 `quiz`，网页能建立自己的匿名身份并调用 `admin`。在两端确认集合直读受限，大屏会话只能读大屏状态。
2. 导入模板后创建第一场。登记四名测试选手，开赛后重开小程序并恢复同一试卷。检查页面、后台和大屏显示的是同一场次及阶段。
3. 交卷时模拟普通网络中断和重试。检查答案未重复计分、已交卷能取回同一份成绩，收卷前后台与大屏展示符合各自权限。
4. 验证自然到期和主持人提前结束两条路径。收卷宽限期为 60 秒，其后留出事务处理时间。揭榜时补算有已保存答案但未主动交卷的试卷，补交成绩按全程用时计。核对排序、抽奖结果和成绩导出。排序依次比较得分、用时、提交时间与稳定记录标识。抽奖从已计分且排除前三名的选手中抽取。退出或重载后台后，仍能从服务端取回当前赛事和抽奖结果。
5. 正常创建第二场并重新登记。用合成名单双开后台测试赛事写入冲突，再验一个正常重置。检查旧轮次的请求和成绩与新轮次隔离。
6. 在接近实际参与规模的测试流量下观察同步开赛、集中交卷、云函数耗时、数据库索引走向和异常日志，再确认超时、成本与容量。

仓库检查只能验证离线逻辑、依赖、浏览器资源和配置样例。确认真实设备、Web 登录、云函数和数据权限后，再记录测试环境的验收结果。
