# research_core

PBCIO 独立研究能力内核的第一块可复用模块：资讯抓取、统一模型、去重存储与引用检索。

## 当前能力

- `CLSTelegraphProvider`：财联社电报公开接口适配器，输出标题、来源、发布时间、原文链接、摘要、标签和引用字段。
- `RssNewsProvider`：通用 RSS 2.0 与 Atom 适配器，可接官方 RSS、RSSHub 路由或其他公开资讯源。
- `NewsStore`：SQLite 本地库，按来源标识去重，支持按关键词或来源检索，输出带来源、时间、链接的引用。
- `python -m app.research_core`：独立命令行入口，不启动 PBCIO，也不依赖本机 skill 或本机私有数据。

## 独立运行

```bash
cd backend
python -m app.research_core fetch --provider cls --limit 20 --db data/news.db
python -m app.research_core fetch --provider rss --source "欧洲央行" \
  --url https://www.ecb.europa.eu/rss/press.html --db data/news.db
python -m app.research_core search --query 港股 --db data/news.db
```

PBCIO 后端、HTTP 服务或单独交付给同事的命令行工具都可以调用同一套 `research_core`，只需配置各自的数据库路径和来源地址。

## 依赖与边界

- 运行只需 Python 3.11+ 标准库；若环境缺少系统根证书，会优先用已安装的 `certifi`。
- 只抓取公开可访问来源，不绕过付费墙。
- 每条资讯必须保留来源、原文链接、发布时间和抓取时间；没有发布时间时留空，不编造。
- 不依赖 PBCIO FastAPI、前端、本机 skill 目录或用户私有文件。


## 已提供的内核模块

- `news.py`：资讯适配器、统一模型、去重存储和引用检索。
- `knowledge.py`：Markdown 归档导入、专题词覆盖扫描。
- `framework.py`：分析框架版本库；反馈改动以草稿保存，确认后生效，可回滚；底层数据与方法口径登记为不可变基线。

PBCIO 后端已接入只读接口：`/api/custom/pbcio/research/news`、`/api/custom/pbcio/research/knowledge/coverage`、`/api/custom/pbcio/research/framework/{name}`；助手新增只读工具 `research_news_search`。写入仍通过独立命令或显式确认流程，不静默修改。
- `coverage.py`：资产类别覆盖检查；按数据管理的 dataset 和 source 实际覆盖，标记缺失与本机快照不可移植风险。
- `metrics.py`：策略和组合业绩指标（年化收益、波动、最大回撤、夏普、索提诺、卡玛、胜率）、基金窗口收益计算、权重收益贡献；缺失数据时不补零、不编造。
- `AkshareStockNewsProvider`（可选依赖 akshare）：适配东方财富个股新闻，保留文章来源、发布时间和原文链接；未安装 akshare 时明确报错，不影响必需内核。

框架命令行：`python -m app.research_core framework --db data/frameworks.db init --name 资产配置框架 --baseline-method asset_compass --baseline-version v2 --spec '{"dimensions":["动量"]}'`；支持 `propose`、`confirm`、`rollback`、`show`。
- `fund_analytics.py`：基金择时（Treynor-Mazuy 二次项回归）与五因子风格暴露回归；标注为公开净值与指数自算口径，不冒充 Wind 原口径。
