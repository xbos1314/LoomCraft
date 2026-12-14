import { describe, expect, it, beforeAll, afterAll, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as XLSX from 'xlsx';

const serverSource = fs.readFileSync(new URL('../http/server.ts', import.meta.url), 'utf8');

/**
 * `storage.ts` 在模块求值时就执行 `path.join(resolveLoomCraftDataDir(), 'miniprogram')`，
 * 也就是说工程根目录在 import 那一刻就固定了。静态 import 会让这个测试直接读写真实的
 * `~/.loomcraft/miniprogram/`（既污染线上数据目录，也让清理逻辑有机会删到真实工程），
 * 所以这里必须在 `beforeAll` 里先改 `LOOMCRAFT_DATA_DIR`，再动态 import。
 */
type DatasetParserModule = typeof import('./dataset-parser.js');
type DashboardBaseModule = typeof import('./dashboard-base.js');
type ValidatorModule = typeof import('./validator.js');
type StorageModule = typeof import('./storage.js');

let parseDatasetFromBuffer: DatasetParserModule['parseDatasetFromBuffer'];
let parseDatasetFromText: DatasetParserModule['parseDatasetFromText'];
let initializeDashboardTemplate: DashboardBaseModule['initializeDashboardTemplate'];
let validateDashboardProject: ValidatorModule['validateDashboardProject'];
let validateMiniprogramProject: ValidatorModule['validateMiniprogramProject'];
let getMiniprogramProjectDir: StorageModule['getMiniprogramProjectDir'];

let tmpDataDir = '';
const prevDataDir = process.env.LOOMCRAFT_DATA_DIR;
const createdAppIds: string[] = [];

describe('LoomDataV 可视化大屏基座、数据解析与静态规范门禁', () => {
  beforeAll(async () => {
    tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'loomcraft-dashboard-test-'));
    process.env.LOOMCRAFT_DATA_DIR = tmpDataDir;

    ({ parseDatasetFromBuffer, parseDatasetFromText } = await import('./dataset-parser.js'));
    ({ initializeDashboardTemplate } = await import('./dashboard-base.js'));
    ({ validateDashboardProject, validateMiniprogramProject } = await import('./validator.js'));
    ({ getMiniprogramProjectDir } = await import('./storage.js'));

    // 不变量：工程根目录必须落在临时数据目录下。若哪天有人把上面的 import 改回静态写法，
    // 这里会立刻失败，而不是又悄悄往 ~/.loomcraft 里建目录。
    const expectedRoot = path.join(tmpDataDir, 'miniprogram');
    if (getMiniprogramProjectDir('probe') !== path.join(expectedRoot, 'probe')) {
      throw new Error(`工程目录未隔离到临时数据目录：${getMiniprogramProjectDir('probe')}`);
    }
  });

  afterAll(() => {
    if (prevDataDir === undefined) delete process.env.LOOMCRAFT_DATA_DIR;
    else process.env.LOOMCRAFT_DATA_DIR = prevDataDir;
    if (tmpDataDir) fs.rmSync(tmpDataDir, { recursive: true, force: true });
  });

  afterEach(() => {
    for (const appId of createdAppIds.splice(0)) {
      const dir = getMiniprogramProjectDir(appId);
      if (fs.existsSync(dir)) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it('支持解析 CSV、Markdown 表格、键值文本与真实 Excel (.xlsx) 文件并计算数值统计', () => {
    const csv = `区域,销售额,订单数,达成率\n华东,1280.5,420,96%\n华南,960.2,315,91%\n华北,810.0,260,88%`;
    const csvRes = parseDatasetFromText(csv, 'sales.csv');
    expect(csvRes.sourceFormat).toBe('csv');
    expect(csvRes.rowCount).toBe(3);
    const salesCol = csvRes.columns.find((c) => c.name === '销售额');
    expect(salesCol?.type).toBe('number');
    expect(salesCol?.sum).toBeCloseTo(3050.7, 2);

    const md = `| 部门 | 营收 | 满意度 |\n| --- | --- | --- |\n| 研发部 | 500 | 95 |\n| 市场部 | 720 | 92 |`;
    const mdRes = parseDatasetFromText(md, 'dept.md');
    expect(mdRes.sourceFormat).toBe('markdown');
    expect(mdRes.rowCount).toBe(2);

    // Real binary Excel workbook
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.json_to_sheet([
      { 月份: '2026-01', 产量: 1200, 良品率: 98.5 },
      { 月份: '2026-02', 产量: 1450, 良品率: 99.1 },
    ]);
    XLSX.utils.book_append_sheet(wb, ws, '生产月报');
    const xlsxBuf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
    const xlsxRes = parseDatasetFromBuffer(xlsxBuf, 'factory-report.xlsx');
    expect(xlsxRes.sourceFormat).toBe('xlsx');
    expect(xlsxRes.sheetName).toBe('生产月报');
    expect(xlsxRes.rowCount).toBe(2);
    expect(xlsxRes.columns.find((c) => c.name === '产量')?.sum).toBe(2650);
  });

  it('初始化 LoomDataV 基座并通过 8 项大屏专用静态规范门禁', () => {
    const appId = `db_test_${Date.now().toString(36)}`;
    createdAppIds.push(appId);

    const dataset = parseDatasetFromText(`区域,营收\n华东,360\n华南,290\n华北,220`, 'region.csv');
    const paths = initializeDashboardTemplate({
      appId,
      name: '2026 销售经营指挥大屏',
      prompt: '基于区域营收数据生成多图表大屏',
      dataset,
    });

    // Verify all core DataV base components exist
    expect(fs.existsSync(path.join(paths.appDir, 'src', 'components', 'datav', 'ScreenShell.vue'))).toBe(true);
    expect(fs.existsSync(path.join(paths.appDir, 'src', 'components', 'datav', 'PanelBox.vue'))).toBe(true);
    expect(fs.existsSync(path.join(paths.appDir, 'src', 'components', 'datav', 'EChartCard.vue'))).toBe(true);
    expect(fs.existsSync(path.join(paths.appDir, 'src', 'components', 'datav', 'ChartPresets.js'))).toBe(true);
    expect(fs.existsSync(path.join(paths.appDir, 'src', 'components', 'datav', 'ScrollBoard.vue'))).toBe(true);
    expect(fs.existsSync(path.join(paths.appDir, 'src', 'components', 'datav', 'StatBarList.vue'))).toBe(true);
    expect(fs.existsSync(path.join(paths.dataDir, 'dataset.json'))).toBe(true);

    const report = validateMiniprogramProject(appId, 'dashboard');
    expect(report.kind).toBe('dashboard');
    expect(report.ok).toBe(true);
    expect(report.errors).toHaveLength(0);
    expect(report.dashboard_checks?.echarts_integrated).toBe(true);
    expect(report.dashboard_checks?.min_charts_present).toBe(true);
    expect(report.dashboard_checks?.responsive_viewport).toBe(true);
    expect(report.dashboard_checks?.no_external_cdn).toBe(true);
    expect(report.dashboard_checks?.dataset_ready).toBe(true);
    expect(report.dashboard_checks?.detected_chart_types.length).toBeGreaterThanOrEqual(4);
  });

  it('大屏门禁能精准拦截外部 CDN 引用与裸 /api 路径违规', () => {
    const appId = `db_bad_${Date.now().toString(36)}`;
    createdAppIds.push(appId);
    const paths = initializeDashboardTemplate({ appId, name: '违规大屏测试' });

    // Inject external CDN script & naked /api call
    fs.writeFileSync(
      path.join(paths.appDir, 'index.html'),
      `<!doctype html><html><head><script src="https://cdn.example.com/echarts.min.js"></script></head><body><div id="app"></div></body></html>`,
      'utf8',
    );
    fs.appendFileSync(
      path.join(paths.appDir, 'src', 'App.vue'),
      `\n<!-- fetch('/api/hack/secret') -->\n<script>fetch('/api/hack/secret')</script>\n`,
      'utf8',
    );

    const report = validateDashboardProject(appId);
    expect(report.ok).toBe(false);
    const codes = report.errors.map((e) => e.code);
    expect(codes).toContain('dashboard_external_cdn_forbidden');
    expect(codes).toContain('naked_api_path');
  });

  it('网关已注册 /dashboard/、/preview/dashboard/ 与 /api/dashboard/ 路由', () => {
    expect(serverSource).toContain('parsedUrl.pathname.startsWith("/dashboard/")');
    expect(serverSource).toContain('parsedUrl.pathname.startsWith("/preview/dashboard/")');
    expect(serverSource).toContain('/^\\/api\\/dashboard\\/[^/]+\\/.+$/');
  });
});
