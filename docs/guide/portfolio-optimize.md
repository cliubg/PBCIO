# 组合优化

组合优化页在「策略研究 → 组合优化」，地址 `/research/optimize`。同一路由有两个 Tab：单资产参数优化和多资产组合优化。两个模式的数据域不同，不能混用：单资产读取本机策略引擎仓库的 `repo daily[strategy 引擎]`，多资产读取 ResearchStore manifest 的 `daily[tushare]`。页面只读：不写策略账本，不修改数据源和更新计划，也不提交实盘交易。

## 两个 Tab 如何切换

页面顶部用 Tabs 切换「单资产参数优化」和「多资产组合优化」，默认停在多资产。切换只改变页面状态，不改变路由地址；两种模式各自提交请求，结果不互相复用。

单资产模式要求先有本机策略和策略引擎仓库的历史数据；多资产模式要求标的在 ResearchStore 的 `daily[tushare]` 中已有发布日线。两套数据源不能拼在同一个请求里。

## 单资产参数优化

### 适用场景

对一个标的的某个策略做参数扫描和稳健性评估：在给定的参数空间里找出目标函数最优的参数组合，同时给出分段表现、过拟合警示和最优参数的净值曲线。结果用于研究参数稳定性，不代表该参数可以直接用于实盘。

### 页面输入

| 字段 | 说明 |
| :--- | :--- |
| 标的 | 单个标的代码，不能包含逗号；留空时不能运行 |
| 策略 | 从本机策略列表选择，必须存在 |
| 目标函数 | 取策略引擎支持的主目标，默认 `sortino` |
| 窗口 | 起始日和截止日；默认从 2022-01-01 到当天，日期按北京时间 |
| 验证段数 K | 2~6，默认 4；K 是分段验证的段数，不是回测次数 |
| 最少交易数 | 默认 30；低于门槛时结果会给出过拟合警示 |
| 参数网格 | 在「参数空间配置」里为策略参数设定取值，页面按网格展开成组合 |

页面固定展示本次使用的交易成本：`slippage 5.0 bps`、`fees 0.02%`、`holding_days 5`、`open_t+1`。成本参数随请求一起提交，结果区会回显。

### 组合数限制

单资产优化走同步 REST 接口，一次最多 500 个参数组合。页面在运行前检查组合数，超过 500 时不提交，并提示改用 `/optimize-robust/stream` 的 SSE 路径；策略引擎的硬上限是 2000 个组合。当前页面不直接发起超过 500 组合的请求。

### 请求与返回

点击「运行优化」后，页面向 `POST /api/custom/pbcio/single/optimize` 提交一次请求。入参包括标的、策略 id、参数网格、目标函数、窗口、约束（最少交易数、K 段、成本参数）和 `include_curve=true`。

成功时响应包含：

- `best_params`、`best_score`：最优参数和该参数的目标函数值。
- `results`：按目标函数排序的前 50 行，含参数、目标值、年化收益、最大回撤和交易数；`n_combinations`、`n_completed` 给出本次组合总数和完成数。
- `best_backtest`：最优参数的统计和净值曲线；曲线按初始净值 100 绘制。该项失败不影响前面的排名结果。
- `overfit_warnings`：过拟合警示列表，默认空数组。
- `note`：来源与覆盖说明，含数据域、标的、窗口、K 段、交易数门槛和成本参数。

接口把结构性错误和数据不足分开处理：结构性错误返回 422，例如参数网格为空、目标函数不在支持范围、窗口起止非法、K 段超出 2~6、策略不存在或组合数超过 500；数据不足、执行失败等返回 HTTP 200 和 `available=false`，页面把结果区整块隐藏，只显示原因一行。

### 过拟合警示

结果区在排名之后显示过拟合警示。每条警示包含代码、级别（`info`、`warn`、`high`）、说明和证据字段，页面按响应原文展示。当前代码覆盖以下 7 类：

| 代码 | 含义 |
| :--- | :--- |
| `segment_disperse` | 冠军参数在各验证段的得分极差过大：超过 0.3 记 `warn`，超过 0.6 记 `high` |
| `champion_split` | K≥3 时各段冠军不收敛，最优参数不可信 |
| `narrow_peak` | 冠军参数邻域是孤峰或孤立点，参数选择敏感 |
| `is_oos_degradation` | 全窗样本内成绩相对 K 段折外衰减超过 30% |
| `few_trades` | 参照行的 K 段合计交易数低于设定门槛，统计不可信 |
| `thin_folds` | K<3，中位和最差统计的噪声放大，建议至少 3 段 |
| `walk_degradation` | walkforward 衰减或一致性异常；当前响应没有 walkforward 字段，该码预留给后续 walkforward 接线 |

警示只提示风险，不自动剔除组合，也不改变排名。是否采用某组参数，需要结合分段证据、交易数和自己对策略的理解判断。

## 多资产组合优化

### 标的池与数据来源

标的池由 `GET /api/custom/pbcio/portfolio/symbols?source=tushare` 从 ResearchStore manifest 的 `daily` 数据集派生，按字典序返回，页面不硬编码标的清单。标的池加载失败时配置区显示错误；池为空时不显示选择区。

可选范围是 manifest 中该来源已有发布日线的标的。请求里出现池外标的时，接口返回 `available=false`，原因写明第一个缺失标的和池大小。

收益按复权价计算：`close × adj_factor`，没有 `adj_factor` 的标的（例如指数）直接用 `close`；各标的按日期交集对齐，再用对齐后的复权价算日比例收益。对齐后至少要 60 个共同收益日，不足时接口返回 `available=false`。

窗口按自然日回溯：截止日取请求当天，起始日为截止日减去 `window_days`。页面提供近 1 年（250 日）、近 3 年（1095 日）、近 5 年（1825 日）三档，默认近 3 年。窗口内的数据按实际交易日对齐，不补交易日。

### 页面参数

| 参数 | 页面取值 | 说明 |
| :--- | :--- | :--- |
| 标的 | 多选 | 至少 2 个，最多 50 个；少于 2 个时运行按钮禁用 |
| 方法 | `max-sharpe`、`frontier` | `max-sharpe` 求最大夏普组合；`frontier` 求有效前沿点 |
| 模式 | `max-sharpe`、`min-vol` | 只在 `frontier` 方法下可选；`max-sharpe` 方法固定为 `max-sharpe` |
| 窗口 | 250、1095、1825 日 | 自然日回溯，见上一节 |
| 无风险利率 | 默认 4.50% | 输入百分数，提交时换算成小数；允许 -5%~20% |

页面没有暴露 HTTP 接口支持的 `risk-parity`、`mean-cvar` 方法，也没有权重上下限和风险预算输入，见「页面与 HTTP API 的差异」。

### 运行与结果

点击「运行优化」后，页面向 `POST /api/custom/pbcio/portfolio/optimize` 提交一次请求，入参为标的列表、方法、模式、窗口和无风险利率。

成功时结果分四块：

- 四张指标卡：最优夏普（夏普比，附年化收益和年化波动）、最小波动（年化波动，附年化收益和夏普）、有效前沿（前沿点数量和波动、收益范围）、标的池（可选标的数，附观察日和方法）。
- 有效前沿图：横轴年化波动，纵轴年化收益，标注最优夏普点和最小波动点。前沿点少于 2 个时不画缩略图。
- 权重分配表：按权重从高到低列出标的和权重，末行合计。权重和为 1，不允许做空；当前组合对应请求里的 `mode` 点。
- 来源与覆盖：回显接口返回的 `note`，包括收益口径（`daily[source]` 复权比例收益）、窗口起止、对齐后有效交易日数、年化 252 交易日、无风险利率和权重约束；另列标的池大小与窗口起止。

「导出权重 CSV」在来源与覆盖区右侧，导出当前组合的权重。文件名为 `portfolio-weights.csv`，表头为「标的,权重」，权重保留 6 位小数，UTF-8 带 BOM，便于表格软件直接打开。没有结果时按钮不可用。

### 空态与错误

接口把结构性入参错误和数据不足分开处理：

- 结构性错误返回 422，例如标的少于 2 个、超过 50 个、存在重复标的、窗口超出 90~3650 日、无风险利率超出 -5%~20%、`weight_min` 大于 `weight_max`、`risk_budget` 与 `risk-parity` 不匹配。页面显示「组合优化请求未通过校验」和入参提示。
- 数据不足、标的不在池、求解未收敛或约束不可行返回 HTTP 200 和 `available=false`，页面的结果区整块隐藏，原位只显示 `reason` 一行。原因按接口原文显示，不改写成通用文案。

页面不补造结果。运行中按钮禁用；请求失败时清空上一次结果并显示错误。

## 页面与 HTTP API 的差异

### 方法和约束

页面只开放 `max-sharpe` 和 `frontier` 两个方法。HTTP 接口还支持 `risk-parity`、`mean-cvar`，请求模型还接受：

- `constraints.weight_min`、`constraints.weight_max`：逐标的权重上下限，`max-sharpe`、`frontier` 方法下生效。
- `constraints.risk_budget`：风险预算数组，只在 `risk-parity` 方法下生效，长度必须等于标的数，且全部为正数。
- `cvar_confidence`：CVaR 置信度，默认 0.95，范围 0.80~0.99，只在 `mean-cvar` 方法下使用。

### 随机组合云与资产统计

`POST /portfolio/optimize` 的成功响应还包含两个字段：

- `random_portfolios`：求解器采样的随机权重组合点，用于观察组合分布在风险—收益平面上的位置，仅作分布背景，不参与最优解选择。
- `asset_stats`：逐标的的观察数、首末日期、年化收益、年化波动和夏普；与组合指标使用同一个收益矩阵和 252 交易日年化。

当前页面结果区还没有绘制散点层和资产统计表，上述字段可以经 HTTP API 读取；页面不显示空壳占位。

### 情景回放接口

`POST /api/custom/pbcio/portfolio/scenario` 提供两类情景回放，页面暂未开放情景对比面板：

- `window`：截取历史子窗口重放，与同窗口等权基准比较。
- `shock`：在历史窗口首日对指定标的施加一次性收益冲击，与同权重、未冲击的基线比较。

请求接受 2~50 个标的、`source`（默认 `tushare`）、`window_days`（90~3650，默认 1095）、无风险利率、`weights` 或 `portfolio`（`selected`、`max_sharpe`、`min_vol` 三选一）、1~10 个情景。每个情景返回组合和基准的累计收益、最大回撤、波动率以及两者的差值；窗口越出数据范围或有效交易日少于 20 天时返回 `available=false`。

页面顶部说明条仍保留「后端在建、散点与情景未上线」的早期文案，晚于本节所述的接口状态；实际能力以页面结果区和接口返回为准。

## 维护者参考

| 内容 | 位置 |
| :--- | :--- |
| 页面组件（双 Tab、多资产结果、页面文案） | `frontend/src/custom/pbcio/Optimize.tsx:116-434`（Tab 状态 `:131-132`，Tabs `:210-217`，多资产 `:218-429`，单资产挂载 `:430`） |
| 单资产参数优化组件 | `frontend/src/custom/pbcio/SingleOptimize.tsx:1-374`（常量 `:22-26`，表单 `:155-263`，结果 `:277-374`） |
| 路由与导航 | `frontend/src/custom/pbcio/extension.tsx:31`（`/research/optimize`）、`:46`（组合优化） |
| HTTP 接口 | `backend/app/custom/pbcio/routes.py:421-442`（optimize、single、symbols、scenario） |
| 多资产请求模型与响应编排 | `backend/app/custom/pbcio/opt_api.py:224-395` |
| 单资产请求模型与响应编排 | `backend/app/custom/pbcio/opt_single.py:37-365`（过拟合码派生 `:82-183`） |
| 情景回放 | `backend/app/custom/pbcio/opt_scenario.py:33-268` |
| 数据入口 | `backend/app/custom/pbcio/opt_data.py:22-35`、`:83-123` |
| 求解器 | `backend/app/custom/pbcio/opt_optimizer.py`、`opt_service.py` |
| 前端类型 | `frontend/src/lib/pbcioTypes.ts:906-1015` |
| 测试 | `frontend/src/custom/pbcio/Optimize.test.tsx`、`SingleOptimize.test.tsx`；`backend/tests/test_pbcio_opt_api.py`、`test_pbcio_opt_single.py`、`test_pbcio_opt_scenario.py`、`test_pbcio_opt_core.py` |
