# research_core

PBCIO 独立研究能力内核的第一块可复用模块：资讯抓取、统一模型、去重存储与引用检索。

## 当前能力

- `CLSTelegraphProvider`：财联社电报公开接口适配器，输出标题、来源、发布时间、原文链接、摘要、标签和引用字段。
- `RssNewsProvider`：通用 RSS 2.0 与 Atom 适配器，可接官方 RSS、RSSHub 路由或其他公开资讯源。
- `NewsStore`：SQLite 本地库，按来源标识去重，支持按关键词或来源检索，输出带来源、时间、链接的引用。
- `python -m app.custom.research_core`：独立命令行入口，不启动 PBCIO，也不依赖本机 skill 或本机私有数据。

## 独立运行

```bash
cd backend
python -m app.custom.research_core fetch --provider cls --limit 20 --db data/news.db
python -m app.custom.research_core fetch --provider rss --source "欧洲央行" \
  --url https://www.ecb.europa.eu/rss/press.html --db data/news.db
python -m app.custom.research_core search --query 港股 --db data/news.db
```

PBCIO 后端、HTTP 服务或单独交付给同事的命令行工具都可以调用同一套 `research_core`，只需配置各自的数据库路径和来源地址。

## 依赖与边界

- 运行只需 Python 3.11+ 标准库；若环境缺少系统根证书，会优先用已安装的 `certifi`。
- 只抓取公开可访问来源，不绕过付费墙。
- 每条资讯必须保留来源、原文链接、发布时间和抓取时间；没有发布时间时留空，不编造。
- 不依赖 PBCIO FastAPI、前端、本机 skill 目录或用户私有文件。
