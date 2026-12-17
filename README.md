# DSH_Plugins

自建 DeepSeek Harness 插件索引仓库：**每个插件一个路径**，路径内的 `index.json` 就是符合 DSH 插件市场索引格式 1 的索引源；根目录的 `index.json` 汇总全部插件。

## 插件列表

| 插件 | 索引源 | 说明 |
| --- | --- | --- |
| `dsh-bidding-archive` | `https://raw.githubusercontent.com/zhangtao1215/DSH_Plugins/main/dsh-bidding-archive/index.json`（兼容旧地址，含全部插件） | 31 省招投标公告采集，原文 HTML/PDF/附件存档 + xlsx/csv/sqlite + NAS 备份 |
| `dsh-studymate-zhiwei` | `https://raw.githubusercontent.com/zhangtao1215/DSH_Plugins/main/dsh-studymate-zhiwei/index.json` | 指定知微板块/栏目/专题，把 StudyMate 课程转成课程文章：自动创建章节，带学习进度卡，自动生成覆盖章节学习内容的测验题与答案 |

汇总索引（所有插件一个地址，推荐新用户使用）：

```
https://raw.githubusercontent.com/zhangtao1215/DSH_Plugins/main/index.json
```

> 旧地址 `dsh-bidding-archive/index.json` 仍可用，并已改为同样汇总全部插件，方便已经添加过它的用户直接看到新插件。

## 安装

1. **Plugins → Discover → Index sources**（插件 → 发现 → 索引源）
2. 添加上面的索引地址
3. 搜索插件名安装

> Raw 地址必须带分支：`.../DSH_Plugins/main/...`。GitHub Raw 访问不畅时可用 jsDelivr：
> `https://cdn.jsdelivr.net/gh/zhangtao1215/DSH_Plugins@main/<插件名>/index.json`


## 目录结构

```
.
├── index.json                     # 汇总索引（由 scripts/aggregate.mjs 生成）
├── dsh-bidding-archive/
│   ├── package.json               # 插件源码（整包）
│   ├── src/ …
│   └── index.json                 # 单插件索引（版本钉在 commit，带 path:/dsh-bidding-archive）
└── scripts/
    └── aggregate.mjs              # 合并各插件索引
```

## 新增一个插件

```sh
# 在插件自己的仓库里生成索引，输出到本仓库的 <插件名>/ 目录
node scripts/build-index.mjs --out-dir ../DSH_Plugins/<插件名> --repo-dir <插件名>

# 回到本仓库汇总
node scripts/aggregate.mjs
git add . && git commit -m "add: <插件名>" && git push
```

单插件索引把版本钉在具体 commit 上，插件发新版后需要重新执行上面的生成命令并更新本仓库。
