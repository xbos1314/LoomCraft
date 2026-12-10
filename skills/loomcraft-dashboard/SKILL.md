---
name: loomcraft-dashboard
description: |
  织机智造 AI 可视化数据大屏创作技能。当用户提供文本数据、Markdown 表格、CSV 或 Excel (.xlsx/.xls) 文件，并要求创建、分析、迭代或发布可视化大屏（数据大屏 / BI 看板 / 指挥大屏）时使用。
  通过 loomcraft_miniprogram 工具传入 kind="dashboard" 初始化 LoomDataV 大屏基座（内置 Vue 3 + Apache ECharts 5 与柱状图、折线图、雷达图、饼图/玫瑰图、仪表盘、漏斗图、散点图、热力图、组合图、矩形树图、桑基图、轮播排行表等丰富组件），完成数据解析、代码编写、DataV 静态规范门禁校验、构建与发布（支持私有、公开与访问口令）。
---

# 织机智造 · AI 可视化大屏创作技能（LoomDataV）

## 核心工作流

### 1. 解析用户数据（文本 / CSV / Excel）
- 若用户上传了 `.xlsx` / `.xls` / `.csv` / `.tsv` 文件，或直接在对话中粘贴了表格/文本数据：
  - **方式 A（推荐，直接工具调用）**：调用 `loomcraft_miniprogram`：
    - 新建时直接传 `action="create"`, `kind="dashboard"`, `dataset_file_path="/path/to/file.xlsx"`（或 `dataset_text="原始数据文本"`），系统会自动解析 Excel/CSV/文本并同步写入 `data/dataset.json` 与 `app/src/data/dataset.json`。
    - 已有大屏项目更新数据时调用 `action="parse_dataset"`, `app_id="db_xxx"`, `dataset_file_path="..."`（或 `dataset_text="..."`），会返回字段结构（`columns`：字段名、推断类型、min/max/sum/avg）与前 20 行样例。
  - **方式 B（命令行脚本）**：也可执行 `node skills/loomcraft-dashboard/scripts/parse-dataset.mjs <inputPath> [outputJsonPath]` 查看字段统计与样例数据。

### 2. 初始化大屏基座
- 调用 `loomcraft_miniprogram`：
  - `action: "create"`
  - `kind: "dashboard"`
  - `name: "大屏业务标题"`
  - `templateName: "datav-pro"`
  - `category: "数据大屏"`（或具体领域如 `销售经营` / `运营监控` / `财务分析` / `供应链`）
- 创建后返回 `app_id`（前缀 `db_`）、项目目录 `project_dir`、预览路径 `/preview/dashboard/{app_id}/` 与正式访问路径 `/dashboard/{app_id}/`。

### 3. 编写大屏可视化代码（内置 LoomDataV + Apache ECharts 5）
项目 `app/src/components/datav/` 已预置完整大屏组件库与 11 种 ECharts 图表预设工厂，可直接 `import` 使用：

- **容器与布局组件**：
  - `ScreenShell`：自带顶部大屏标题栏、实时时钟、深浅主题切换、全屏按钮与科技网格背景的响应式大屏舞台。
  - `PanelBox`：四角科技装饰边框容器（`title`、`subtitle`、`#extra` 插槽）。
  - `KpiTicker`：渐变指标卡（`label`、`value`、`prefix`、`unit`、`delta`、`trend`、`progress`）。
  - `EChartCard`：内置 `ResizeObserver` 自适应重绘的 ECharts 画布组件（`:option="..."`、`height="..."`）。
  - `ScrollBoard`：自动轮播排行榜表格（支持鼠标悬停暂停与前三名徽标高亮）。
  - `StatBarList`：胶囊进度排行列表。

- **图表预设工厂（`app/src/components/datav/ChartPresets.js`）**：
  - `createBarOption({ categories, series | values, horizontal, stacked, unit })`：柱状图 / 堆叠柱状图 / 横向条形图
  - `createLineOption({ categories, series | values, smooth, area, unit })`：折线图 / 渐变面积趋势图
  - `createPieOption({ data, ring, rose, name })`：饼图 / 环形图 / 南丁格尔玫瑰图
  - `createRadarOption({ indicators, series })`：多维雷达图
  - `createGaugeOption({ value, name, min, max, unit })`：仪表盘 / 达成率进度环
  - `createFunnelOption({ data, name })`：转化漏斗图
  - `createScatterOption({ series, xName, yName })`：散点图 / 气泡分布图
  - `createHeatmapOption({ xCategories, yCategories, data, min, max })`：矩阵热力图
  - `createComboOption({ categories, barSeries, lineSeries, leftUnit, rightUnit })`：柱状+折线双 Y 轴组合图
  - `createTreemapOption({ data, name })`：层级矩形树图
  - `createSankeyOption({ nodes, links })`：节点流向桑基图

- **设计准则**：
  - 严格使用用户提供的**真实数据**进行聚合、排行、趋势、占比与多维评估，绝不使用 `Lorem ipsum` 或 `TODO:` 占位符。
  - 根据数据特征精选至少 **4～6 个互补图表**（例如：顶部 4 张 KPI 卡 + 柱状图 + 折线趋势图 + 饼图/玫瑰图 + 雷达图/仪表盘 + 明细轮播榜），并支持交互筛选（如按分类/时间维度切换）。
  - 将整理后的业务数据持久化写入 `app/src/data/dataset.json` 与 `data/dataset.json`。
  - 禁止引入任何外部 `http/https` CDN 脚本或样式表（全部通过 Vite 本地打包）。

### 4. 大屏专用静态规范门禁（8 项）→ 构建 → 就绪
1. 调用 `loomcraft_miniprogram(action="validate_project", app_id="db_xxx")`，通过大屏专用 8 项静态门禁校验：
   - Vite 相对路径 `base: './'`
   - 打包产物相对资源路径
   - Apache ECharts 依赖与图表调用检查
   - 至少 2 种以上可视化图表/大屏组件
   - 响应式屏幕视口适配（`ScreenShell` / `ResizeObserver`）
   - 零外部 CDN 离线安全检查
   - 真实数据集 JSON 校验与无占位符检查
   - 后端 `server/index.js` 规范与无裸 `/api` 调用
2. 调用 `loomcraft_miniprogram(action="build", app_id="db_xxx")` 完成依赖安装与 Vite 打包。
3. 调用 `loomcraft_miniprogram(action="set_ready", app_id="db_xxx", summary="...")` 推送结果卡片至当前会话，右侧预览区将自动展示大屏实时效果。

### 5. 发布与访问权限（私有 / 公开 / 口令访问）
- 构建完成后，用户可在 Web 端「项目管理中心」对大屏执行发布，并自由设置访问策略：
  - **私有访问（`private`）**：仅创建者与管理员可见；
  - **公开访问（`public`）**：任何人通过 `/dashboard/{app_id}/` 链接或发现广场直接访问；
  - **访问口令（`passcode`）**：设置访问口令后，凭口令解锁访问（适合客户汇报与内部分享）；
  - **角色授权（`authorized`）**：按平台 RBAC 角色授权访问。
