# 组合优化

组合优化页在「策略研究 → 组合优化」，地址 `/research/optimize`。页面从本机已发布的 A 股日线读取收益矩阵，调用一次求解接口得到组合权重、年化指标和有效前沿。页面只读：不写策略账本，不修改数据源和更新计划，也不提交实盘交易。

## 标的池与数据来源

标的池由 `GET /api/custom/pbcio/portfolio/symbols?source=tushare` 从 ResearchStore manifest 的 `daily` 数据集派生，按字典序返回，页面不硬编码标的清单。标的池加载失败时配置区显示错误；池为空时不显示选择区。

可选范围是 manifest 中该来源已有发布日线的标的。请求里出现池外标的时，接口返回 `available=false`，原因写明第一个缺失标的和池大小。

收益按复权价计算：`close × adj_factor`，没有 `adj_factor` 的标的（例如指数）直接用 `close`；各标的按日期交集对齐，再用对齐后的复权价算日比例收益。对齐后至少要 60 个共同收益日，不足时接口返回 `available=false`。

窗口按自然日回溯：截止日取请求当天，起始日为截止日减去 `window_days`。页面提供近 1 年（250 日）、近 3 年（1095 日）、近 5 年（1825 日）三档，默认近 3 年。窗口内的数据按实际交易日对齐，不补交易日。

## 页面参数

| 参数 | 页面取值 | 说明 |
| :--- | :--- | :--- |
| 标的 | 多选 | 至少 2 个，最多 50 个；少于 2 个时运行按钮禁用 |
| 方法 | `max-sharpe`、`frontier` | `max-sharpe` 求最大夏普组合；`frontier` 求有效前沿点 |
| 模式 | `max-sharpe`、`min-vol` | 只在 `frontier` 方法下可选；`max-sharpe` 方法固定为 `max-sharpe` |
| 窗口 | 250、1095、1825 日 | 自然日回溯，见上一节 |
| 无风险利率 | 默认 4.50% | 输入百分数，提交时换算成小数；允许 -5%~20% |

页面没有暴露 HTTP 接口支持的 `risk-parity`、`mean-cvar` 方法，也没有权重上下限和风险预算输入，见第 5 节。

## 运行与结果

点击「运行优化」后，页面向 `POST /api/custom/pbcio/portfolio/optimize` 提交一次请求，入参为标的列表、方法、模式、窗口和无风险利率。

成功时结果分四块：

- 四张指标卡：最优夏普（夏普比，附年化收益和年化波动）、最小波动（年化波动，附年化收益和夏普）、有效前沿（前沿点数量和波动、收益范围）、标的池（可选标的数，附观察日和方法）。
- 有效前沿图：横轴年化波动，纵轴年化收益，标注最优夏普点和最小波动点。前沿点少于 2 个时不画缩略图。
- 权重分配表：按权重从高到低列出标的和权重，末行合计。权重和为 1，不允许做空；当前组合对应请求里的 `mode` 点。
- 来源与覆盖：回显接口返回的 `note`，包括收益口径（`daily[source]` 复权比例收益）、窗口起止、对齐后有效交易日数、年化 252 交易日、无风险利率和权重约束；另列标的池大小与窗口起止。

「导出权重 CSV」在来源与覆盖区右侧，导出当前组合的权重。文件名为 `portfolio-weights.csv`，表头为「标的,权重」，权重保留 6 位小数，UTF-8 带 BOM，便于表格软件直接打开。没有结果时按钮不可用。

## 空态与错误

接口把结构性入参错误和数据不足分开处理：

- 结构性错误返回 422，例如标的少于 2 个、超过 50 个、存在重复标的、窗口超出 90~3650 日、无风险利率超出 -5%~20%、`weight_min` 大于 `weight_max`、`risk_budget` 与 `risk-parity` 不匹配。页面显示「组合优化请求未通过校验」和入参提示。
- 数据不足、标的不在池、求解未收敛或约束不可行返回 HTTP 200 和 `available=false`，页面的结果区整块隐藏，原位只显示 `reason` 一行。原因按接口原文显示，不改写成通用文案。

页面不补造结果。运行中按钮禁用；请求失败时清空上一次结果并显示错误。

## 页面与 HTTP API 的差异

页面只开放 `max-sharpe` 和 `frontier` 两个方法。HTTP 接口还支持 `risk-parity`、`mean-cvar`，请求模型还接受：

- `constraints.weight_min`、`constraints.weight_max`：逐标的权重上下限，`max-sharpe`、`frontier` 方法下生效。
- `constraints.risk_budget`：风险预算数组，只在 `risk-parity` 方法下生效，长度必须等于标的数，且全部为正数。
- `cvar_confidence`：CVaR 置信度，默认 0.95，范围 0.80~0.99，只在 `mean-cvar` 方法下使用。

求解和响应编排在独立模块中实现，结果只返回给本次请求。页面和接口都只读 ResearchStore 已发布的 parquet，不新增数据源请求，也不触发同步。

## 维护者参考

| 内容 | 位置 |
| :--- | :--- |
| 页面组件 | `frontend/src/custom/pbcio/Optimize.tsx:115-388` |
| 路由与导航 | `frontend/src/custom/pbcio/extension.tsx:30`、`:44` |
| HTTP 接口 | `backend/app/custom/pbcio/routes.py:419`（优化）、`:425`（标的池） |
| 请求模型与响应编排 | `backend/app/custom/pbcio/opt_api.py:40-81`、`:205-354` |
| 数据入口 | `backend/app/custom/pbcio/opt_data.py:22-35`、`:83-123` |
| 求解器 | `backend/app/custom/pbcio/opt_optimizer.py`、`opt_service.py` |
| 前端类型 | `frontend/src/lib/pbcioTypes.ts:893-946` |
| 测试 | `frontend/src/custom/pbcio/Optimize.test.tsx`；`backend/tests/test_pbcio_opt_api.py`、`test_pbcio_opt_core.py` |
