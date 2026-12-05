# 鸿琪竞技场

鸿琪竞技场是一套微信小程序答题系统。参赛者用小程序报名和答题，组织者用网页后台导入题库、控制赛事进度和导出成绩，现场大屏展示进度、排名和抽奖结果。赛事大屏曾使用「数智竞技场」的名称。

这个仓库保留了应用源码和一份可导入的题库模板，每个部署使用自己的小程序 AppID、CloudBase 环境和管理员配置。

## 项目结构

| 目录 | 内容 |
| --- | --- |
| `miniprogram/` | 小程序报名、候场、答题和成绩页面 |
| `cloudfunctions/` | 赛事管理和参赛者业务云函数 |
| `web/` | 管理后台和赛事大屏 |
| `templates/` | Excel 题库导入模板 |

## 题库模板

[下载题库导入模板](templates/题库导入模板.xlsx)。在首个工作表的第一行保留 `题目`、`选项A`、`选项B`、`选项C`、`选项D`、`正确答案` 六列。从第二行开始每行填写一道单选题，正确答案填 `A`、`B`、`C` 或 `D`。第二行提供了一道专为模板编写的示例题，正式导入前可删除或替换。导入入口位于管理后台的题库页。

## 部署到自己的微信云开发环境

### 小程序和云函数

1. 用微信开发者工具导入仓库根目录，选择自己的小程序 AppID，并使用为该小程序启用的微信云开发环境。在 `miniprogram/cloud-env.js` 中填写该环境的 ID。
2. 在文档型数据库创建 `answers`、`matches`、`papers`、`questions`、`scores`、`users` 六个空集合，均设为「仅管理端可读写」。数据库访问由云函数处理。
3. 在开发者工具将 `cloudfunctions/admin` 与 `cloudfunctions/quiz` 分别部署到这套环境，选用当前环境支持的 Node.js 运行时并安装云端依赖。入口均为 `index.main`。给管理函数留出执行导入和批处理的时间。可从 `admin` 60 秒、`quiz` 10 秒开始设置。
4. 在 `admin` 的云函数配置中设置 `ADMIN_PASSWORD` 与 `SCREEN_PASSWORD`。两者至少 16 个字符且应分别随机生成，例如分别执行 `openssl rand -base64 24`。这些值只填入云函数环境变量。管理员只能使用管理员口令，大屏另用大屏口令。

小程序通过 `wx.cloud.callFunction` 调用 `quiz`。Web 使用 CloudBase SDK 的匿名登录建立连接，再由 `admin` 验证管理员或大屏的口令。环境应开启 Web 匿名登录，为 Web 页面加入合法域名，并允许已认证身份调用 `admin` 和 `quiz`。集合的数据权限保持为仅管理端可读写。报名使用昵称，大屏以昵称首字代替照片。

题库导入完成后才会切换当前版本，已建赛事继续使用建立时的题目。后台清空操作取消当前默认题库供新赛事使用，旧版本题目仍保留在服务端以支持既有赛事。

[云函数部署](https://docs.cloudbase.net/cloud-function/quick-start) · [微信小程序调用云函数](https://docs.cloudbase.net/recipes/add-cloud-function-wechat-miniprogram) · [云函数访问控制](https://docs.cloudbase.net/cloud-function/security-rules)

### 网页后台和大屏

在仓库根目录执行以下命令。

```sh
sh web/prepare-assets.sh
cp web/config.example.js web/config.js
python3 -m http.server 8080 --bind 127.0.0.1 --directory web
```

在 `web/config.js` 填入自己的 `cloudEnv` 和 `cloudRegion`。该文件会由浏览器加载，口令和服务端凭证请只存放在云端。`signupQrUrl` 可填自己活动的二维码路径，留空时大屏隐藏二维码区域。

本地页面路径为 `/admin/` 和 `/screen/`。脚本会校验下载的 CloudBase Web SDK 2.32.0 与 SheetJS CE 0.20.3，并把模板复制到网站可下载的位置。正式部署只需把准备完毕的 `web/` 目录部署到自己的 HTTPS 静态托管。在自己的测试环境可用模板中的示例题走一遍创建赛事、报名、答题和结果展示，再导入正式题目。

## 许可证

项目源码与模板采用 [MIT 许可证](LICENSE)。微信、CloudBase 和 SheetJS 依赖适用各自的条款和许可证。
