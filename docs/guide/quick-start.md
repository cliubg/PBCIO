# 安装与首次运行（本地 Web）

PBCIO 当前主线是本地 Web 服务加浏览器访问。源码 Web 是首次运行入口，Releases 制品仅供历史/平台核对。首次运行先确认代码版本和数据目录，再启动服务、配置来源并同步第一批历史。macOS DMG、签名、公证、Gatekeeper 和 PyInstaller 属于后续低优先级桌面包装 backlog。使用前请按实际用途核对[许可与数据权益](./licenses.md)，历史制品见[版本与下载](./releases.md)。

只想先看使用说明和版本记录时，直接打开[公开说明网站](https://cliubg.github.io/pbcio-panel/)，不需要安装环境。要从源码跑起本机工作台，按下面步骤操作。

## 1. 准备环境与代码

源码运行需要 Python 3.11 或以上、Node.js 20 或以上、uv 和 pnpm 9。依赖说明见 [uv 安装](https://docs.astral.sh/uv/getting-started/installation/)和 [pnpm 安装](https://pnpm.io/installation)。前端与说明站都在 `package.json` 的 `packageManager` 中锁定 pnpm 9.10.0，版本不符时按 pnpm 安装说明准备 9.x；`pnpm --version` 可核对当前版本。

### 首选：下载源码 ZIP

ZIP 不依赖 Git，体积比完整克隆小。打开终端，在准备存放代码的目录运行：

```bash
curl -L -o pbcio-panel-main.zip https://codeload.github.com/cliubg/pbcio-panel/zip/refs/heads/main
unzip pbcio-panel-main.zip
cd pbcio-panel-main
cat PBCIO_VERSION
```

`cat` 输出的是本次源码的产品版本，后续判断版本时以它为准。实测参考（2026-12-13，macOS，本机网络）：`main` ZIP 约 28.6 MB、下载约 5 秒；解压后约 35 MB。ZIP 不含 `.git`，不影响构建和启动，只是说明站不显示「最近提交」时间。

要核对某个正式版本而不是 `main` 最新源码时，把 URL 换成对应 tag 的 ZIP，例如：

```bash
curl -L -o pbcio-panel-0.2.40.zip https://codeload.github.com/cliubg/pbcio-panel/zip/refs/tags/v0.2.40
unzip pbcio-panel-0.2.40.zip
```

tag 号以[版本与下载](./releases.md)为准；解压出的目录名会带版本号，进入该目录继续。

### 已有 Git 仓库或需要提交历史时

```bash
git clone --depth 1 --single-branch https://github.com/cliubg/pbcio-panel.git pbcio-panel
cd pbcio-panel
git rev-parse --short HEAD
cat PBCIO_VERSION
```

`--depth 1` 只取当前快照，实测约 74 MB、约 5 秒；不指定时会拉取全部历史，弱网下可能长时间无进展或中断。需要完整历史时，在克隆后运行 `git fetch --unshallow`。

本机已有的 PBCIO 仓库如果配置了部分克隆（`remote.origin.promisor=true`、`partialclonefilter=blob:none`），不要再用 `git clone --local` 或 `--shared` 从它复制「干净副本」：本地克隆会回填缺失对象，可能报 `early EOF`、`fetch-pack: invalid index-pack output` 或 `possible repository corruption`。更新已有仓库用 `git pull --ff-only`；需要干净副本时优先用上面的 ZIP。

源码 Web 是首次运行入口；[本仓库 Releases](https://github.com/cliubg/pbcio-panel/releases)中的制品仅供历史/平台核对。不要从上游 TSP 的下载地址安装后期待出现 PBCIO 定制功能。

## 2. 安装依赖并构建界面

在仓库目录依次运行：

```bash
cd frontend
pnpm install --frozen-lockfile
pnpm build
cd ../backend
uv sync --frozen --no-default-groups
```

后端托管刚构建的界面，浏览器只需访问一个地址。这里从锁文件安装工作台依赖，密钥在启动后按来源配置。实测参考（2026-12-13，本机缓存命中）：`pnpm install` 约 3 秒，`pnpm build` 约 30 秒（含类型检查）；`uv sync` 约 20 秒。首次安装需要联网下载依赖，耗时取决于网络。

macOS 候选镜像、DMG、签名和公证属于后续低优先级桌面包装 backlog，可按[构建和验证](./development.md#构建和验证)保留为候选流程，不是首次运行前置条件。

## 3. 指定独立数据目录并启动

在 `backend` 目录运行：

```bash
DATA_DIR="$HOME/pbcio-data" uv run --no-sync python -m uvicorn app.main:app --host 127.0.0.1 --port 3018
```

服务启动后打开 [http://127.0.0.1:3018](http://127.0.0.1:3018)。首次启动会初始化数据目录，终端出现监听地址后即可访问。终端关闭前按 Ctrl-C 可结束此次源码服务。端口已占用时先核对已有实例；改用空闲端口即可，避免结束正在使用的工具。开发调试的前后端双端口方式见[运行配置](./configuration.md)。

空数据目录会打开首次配置向导。阅读使用须知及各组件许可后，点击「我已了解，继续」。首次样本研究不需要配置 AI，也不强制先配置 Key；公开历史示例可查看。后端内置的离线样本 API 已接入「数据管理 → 样例数据」入口页，可直接查看样例数据集清单并进入样例研究。如果先体验下方美国国债示例，在下一步点「稍后再说」，然后从总览进入数据源设置。

如果你已有旧桌面版，先到「设置 → 关于」核对实际后台和数据根，再决定是否升级。不要用空目录覆盖已有目录。旧桌面与浏览器共用的升级步骤见[升级、备份与恢复](./maintenance.md)。

## 4. 配置来源并看到第一批结果

1. 打开「设置 → 数据源」。如需配置公开来源，可选「美国财政部」，启用后点击「保存配置」，再点击「测试连接」。该来源取这段数据无需 Key。
2. 在「同步数据」选择「债券收益率」，指定代码 `UST.US`，勾选「补齐指定历史区间」，选择最近一个已经完整发布的月份。提交后检查结果。来源会返回该范围内实际存在的交易日收益率曲线。数据来自[美国财政部每日国债平价收益率](https://home.treasury.gov/resource-center/data-chart-center/interest-rates/TextView)。
3. 数据发布后点「套用」，选债券收益率和 `UST.US`，预览并确认。已有可用历史的来源，也可以直接从这一步开始。
4. 到「资产研究 → 债券」选美国国债，查看同一日期区间及十年期，核对来源和图表。确认结果后，可按需要设置日常更新计划。

连接测试只验证一个有限请求，不会自动发布全市场数据。空数据目录首次显示暂无历史是正常状态；完整操作见[配置与管理数据源](./data-sources.md)。

## 5. 本机预览说明网站

说明站与工作台使用同一套文档，可选。在 `docs` 目录运行：

```bash
cd docs
pnpm install --frozen-lockfile
pnpm build
pnpm check
pnpm preview
```

`pnpm build` 生成静态站点到 `docs/.vitepress/dist`。`pnpm check` 校验站内链接、锚点和资源，通过时输出 `Checked N HTML pages and M local links, assets, and section anchors.`，数量随页面与链接增减变化。`pnpm preview` 启动本地预览，打开终端显示的地址，默认 [http://127.0.0.1:4173/pbcio-panel/](http://127.0.0.1:4173/pbcio-panel/)，按 Ctrl-C 结束。

实测参考（2026-12-13，`main`）：`install` 约 2 秒（依赖已缓存）、`build` 约 4 秒、`check` 约 1 秒。首次 `install` 需要联网下载 vitepress 依赖，时间取决于网络。公开站 [https://cliubg.github.io/pbcio-panel/](https://cliubg.github.io/pbcio-panel/) 随正式发布更新，本机预览对应工作区源码。

## 6. 验证运行的是预期系统

「设置 → 关于」应显示产品版本、上游基线和构建信息。也可以打开 [运行身份接口](http://127.0.0.1:3018/api/custom/pbcio/runtime)核对。浏览器刷新后应仍能看到刚保存的配置和已同步历史。

安装遇到问题时，先保留终端错误和所用版本，再按[常见问题](./faq.md)排查。公开提问前隐藏 Key、账户、实际持仓和私有路径。
