# DSH_Plugins

自建 DeepSeek Harness 插件索引仓库：**每个插件一个路径**，路径内的 `index.json` 就是符合 DSH 插件市场索引格式 1 的索引源；根目录的 `index.json` 汇总全部插件。

## 插件列表

| 插件 | 索引源（单插件） | 说明 |
| --- | --- | --- |
| `dsh-bidding-archive` | `https://raw.githubusercontent.com/zhangtao1215/DSH_Plugins/main/dsh-bidding-archive/index.json` | 31 省招投标公告采集，原文 HTML/PDF/附件存档 + xlsx/csv/sqlite + NAS 备份 |

汇总索引（所有插件一个地址）：

```
https://raw.githubusercontent.com/zhangtao1215/DSH_Plugins/main/index.json
```

## 安装

1. **Plugins → Discover → Index sources**（插件 → 发现 → 索引源）
2. 添加上面的索引地址
3. 搜索插件名安装

> Raw 地址必须带分支：`.../DSH_Plugins/main/...`。GitHub Raw 访问不畅时可用 jsDelivr：
> `https://cdn.jsdelivr.net/gh/zhangtao1215/DSH_Plugins@main/<插件名>/index.json`

使用可视化插件市场（dshmarket）时，在 **插件市场 → 设置 → Add catalog** 里填对应插件的 `plugins.json`：

```
https://raw.githubusercontent.com/zhangtao1215/DSH_Plugins/main/dsh-bidding-archive/plugins.json
```

## 目录结构

```
.
├── index.json                     # 汇总索引（由 scripts/aggregate.mjs 生成）
├── dsh-bidding-archive/
│   ├── index.json                 # 单插件索引（版本钉在具体 commit）
│   └── plugins.json               # dshmarket 目录格式
└── scripts/
    └── aggregate.mjs              # 合并各插件索引
```

## 新增一个插件

```sh
# 在插件自己的仓库里生成索引，输出到本仓库的 <插件名>/ 目录
node scripts/build-index.mjs --out-dir ../DSH_Plugins/<插件名>

# 回到本仓库汇总
node scripts/aggregate.mjs
git add . && git commit -m "add: <插件名>" && git push
```

单插件索引把版本钉在具体 commit 上，插件发新版后需要重新执行上面的生成命令并更新本仓库。
