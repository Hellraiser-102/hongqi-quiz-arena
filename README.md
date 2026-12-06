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

## 使用和部署

在[全新微信云开发环境部署指南](docs/cloudbase.md)中配置 AppID、函数、集合权限、索引、角色口令与 Web 安全来源。报名使用昵称，大屏以昵称首字代替照片。

- 导入成功后会替换默认题库，已建赛事仍使用建立时的题库。单个工作簿最多 5 MB、500 题，每道题的题干及各选项分别最多 2,000 字符。解析后的题目数据最多 512 KiB。准备一份完整工作簿后再导入。
- 后台可停用当前默认题库。旧批次会留在服务端供既有赛事使用。
- 按后台阶段结束答题、完成收卷、揭榜和抽奖。需要下一场时使用创建比赛。重跑本场继续使用原赛事题库。

开发者可以在仓库根目录预览网页。

```sh
sh web/prepare-assets.sh
cp web/config.example.js web/config.js
python3 -m http.server 8080 --bind 127.0.0.1 --directory web
```

在 `web/config.js` 填入自己环境的 `cloudEnv` 和 `cloudRegion`。网页会直接读取该文件，口令和密钥只填在云函数环境变量中。后台路径为 `/admin/`，大屏路径为 `/screen/`。

## 自动化检查

使用 Node.js 22 或 24。从新检出的仓库运行以下命令。

```sh
npm --prefix cloudfunctions/admin ci --omit=dev --ignore-scripts
npm --prefix cloudfunctions/quiz ci --omit=dev --ignore-scripts
npm test
```

GitHub Actions 还会运行依赖审计并重新准备网页资源。真实环境需要单独执行[云端验收清单](docs/cloudbase.md#真实云端验收清单)。

## 许可证

项目源码与模板采用 [MIT 许可证](LICENSE)。微信、CloudBase 和 SheetJS 依赖适用各自的条款和许可证。
