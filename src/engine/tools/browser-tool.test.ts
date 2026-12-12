import { afterEach, describe, expect, it } from 'vitest';

import {
  createBrowserFetchTool,
  isBrowserAvailable,
  renderPage,
  resolveChromePath,
  shutdownBrowser,
  type BrowserFetchParams,
} from './browser-tool.js';
import type { ToolExecutionContext } from './types.js';

afterEach(async () => {
  await shutdownBrowser();
  delete process.env.LOOMCRAFT_BROWSER_ENABLED;
  delete process.env.LOOMCRAFT_CHROME_PATH;
});

function fakeContext(): ToolExecutionContext {
  return {
    turnId: 'turn_1',
    step: 1,
    accountId: 'acc_1',
    username: 'tester',
    agentId: 'agent_1',
    isSuperAdmin: false,
    permissions: new Set(['agent:chat']),
    workspaceDir: '/tmp/ws',
    signal: new AbortController().signal,
  };
}

interface FakePageConfig {
  status?: number;
  contentType?: string;
  title?: string;
  html?: string;
  finalUrl?: string;
  gotoError?: Error;
}

interface RouteCall {
  url: string;
  action: 'abort' | 'continue';
}

function createFakeBrowser(config: FakePageConfig = {}) {
  const routeCalls: RouteCall[] = [];
  let routeHandler: ((route: any) => Promise<void>) | null = null;
  let contextClosed = 0;
  let launchCount = 0;

  const page = {
    on: () => page,
    goto: async () => {
      if (config.gotoError) throw config.gotoError;
      return {
        status: () => config.status ?? 200,
        headers: () => ({ 'content-type': config.contentType ?? 'text/html; charset=utf-8' }),
      };
    },
    waitForLoadState: async () => undefined,
    waitForSelector: async () => undefined,
    title: async () => config.title ?? '',
    url: () => config.finalUrl ?? 'https://example.com/final',
    evaluate: async (fn: unknown) => {
      // The fake never executes the DOM extractor; it just answers with the canned HTML.
      void fn;
      return config.html ?? '';
    },
  };

  const context = {
    route: async (_pattern: string, handler: (route: any) => Promise<void>) => {
      routeHandler = handler;
    },
    newPage: async () => page,
    close: async () => {
      contextClosed += 1;
    },
  };

  const browser = {
    on: () => browser,
    newContext: async () => context,
    close: async () => undefined,
    isConnected: () => true,
  };

  return {
    launcher: async () => {
      launchCount += 1;
      return browser as any;
    },
    routeCalls,
    stats: () => ({ launchCount, contextClosed }),
    dispatchRoute: async (url: string) => {
      if (!routeHandler) throw new Error('route handler not installed');
      await routeHandler({
        request: () => ({ url: () => url }),
        abort: async () => {
          routeCalls.push({ url, action: 'abort' });
        },
        continue: async () => {
          routeCalls.push({ url, action: 'continue' });
        },
      });
    },
  };
}

async function run(
  params: Partial<BrowserFetchParams>,
  fake: ReturnType<typeof createFakeBrowser>,
) {
  const tool = createBrowserFetchTool({ launch: fake.launcher });
  return tool.execute({ url: 'https://example.com/article', ...params }, fakeContext());
}

describe('browser_fetch 渲染', () => {
  it('把渲染后的 DOM 转成 Markdown 并去掉脚本样式', async () => {
    const fake = createFakeBrowser({
      title: '示例文章',
      html: '<h1>标题</h1><script>var leak=1;</script><p>正文段落</p><style>.a{}</style>',
    });
    const result = await run({}, fake);
    expect(result.ok).toBe(true);
    const data = result.data as Record<string, any>;
    expect(data.render).toBe('browser');
    expect(data.title).toBe('示例文章');
    expect(data.url).toBe('https://example.com/final');
    expect(data.markdown).toContain('标题');
    expect(data.markdown).toContain('正文段落');
    expect(data.markdown).not.toContain('var leak');
    expect(data.markdown).not.toContain('.a{}');
    expect(data.truncated).toBe(false);
  });

  it('超过 max_chars 时截断并置 truncated', async () => {
    const fake = createFakeBrowser({ html: `<p>${'长'.repeat(400)}</p>` });
    const result = await run({ max_chars: 120 }, fake);
    const data = result.data as Record<string, any>;
    expect(data.truncated).toBe(true);
    expect(String(data.markdown).length).toBe(120);
    expect(data.chars).toBe(120);
  });

  it('返回 404 时给出 HTTP_STATUS 而不是空正文', async () => {
    const fake = createFakeBrowser({ status: 404 });
    const result = await run({}, fake);
    expect(result.ok).toBe(false);
    expect(result.code).toBe('HTTP_STATUS');
  });

  it('非 HTML 内容类型直接拒绝', async () => {
    const fake = createFakeBrowser({ contentType: 'application/pdf' });
    const result = await run({}, fake);
    expect(result.ok).toBe(false);
    expect(result.code).toBe('UNSUPPORTED_CONTENT');
  });

  it('每次抓取都关闭 context，避免页面泄漏', async () => {
    const fake = createFakeBrowser({ html: '<p>x</p>' });
    await run({}, fake);
    expect(fake.stats().contextClosed).toBe(1);
  });
});

describe('browser_fetch 浏览器生命周期', () => {
  it('多次抓取复用同一个浏览器实例', async () => {
    const fake = createFakeBrowser({ html: '<p>x</p>' });
    await run({}, fake);
    await run({}, fake);
    await run({}, fake);
    expect(fake.stats().launchCount).toBe(1);
  });

  it('Chrome 不存在时返回 CHROME_NOT_FOUND', async () => {
    const tool = createBrowserFetchTool({
      launch: async () => {
        throw new Error("Chromium distribution 'chrome' is not found");
      },
    });
    const result = await tool.execute({ url: 'https://example.com' }, fakeContext());
    expect(result.ok).toBe(false);
    expect(result.code).toBe('CHROME_NOT_FOUND');
  });

  it('启动失败后不会污染单例，下一次还能重试', async () => {
    let attempts = 0;
    const fake = createFakeBrowser({ html: '<p>ok</p>' });
    const tool = createBrowserFetchTool({
      launch: async () => {
        attempts += 1;
        if (attempts === 1) throw new Error('boom');
        return fake.launcher();
      },
    });
    const first = await tool.execute({ url: 'https://example.com' }, fakeContext());
    const second = await tool.execute({ url: 'https://example.com' }, fakeContext());
    expect(first.ok).toBe(false);
    expect(first.code).toBe('RENDER_FAILED');
    expect(second.ok).toBe(true);
    expect(attempts).toBe(2);
  });
});

describe('browser_fetch 安全边界', () => {
  it('目标落在私网时拒绝，且不启动浏览器', async () => {
    const fake = createFakeBrowser({ html: '<p>x</p>' });
    const tool = createBrowserFetchTool({ launch: fake.launcher });
    const result = await tool.execute({ url: 'http://169.254.169.254/latest/meta-data' }, fakeContext());
    expect(result.ok).toBe(false);
    expect(result.code).toBe('BLOCKED_PRIVATE_ADDRESS');
    expect(fake.stats().launchCount).toBe(0);
  });

  it('页面内的私网子资源被 abort，公网与 data: 放行', async () => {
    const fake = createFakeBrowser({ html: '<p>x</p>' });
    await run({}, fake);
    await fake.dispatchRoute('http://169.254.169.254/latest/meta-data');
    await fake.dispatchRoute('http://10.0.0.5/internal.png');
    await fake.dispatchRoute('https://cdn.example.com/a.js');
    await fake.dispatchRoute('data:image/png;base64,AAA');

    const aborted = fake.routeCalls.filter((call) => call.action === 'abort');
    const continued = fake.routeCalls.filter((call) => call.action === 'continue');
    expect(aborted).toHaveLength(2);
    expect(continued).toHaveLength(2);
  });

  it('非 http(s) 协议的主文档直接拒绝', async () => {
    const fake = createFakeBrowser({ html: '<p>x</p>' });
    const tool = createBrowserFetchTool({ launch: fake.launcher });
    const result = await tool.execute({ url: 'file:///etc/passwd' }, fakeContext());
    expect(result.ok).toBe(false);
    expect(result.code).toBe('BLOCKED_PRIVATE_ADDRESS');
  });
});

describe('browser_fetch 可用性探测', () => {
  it('LOOMCRAFT_BROWSER_ENABLED=false 时强制关闭', () => {
    process.env.LOOMCRAFT_BROWSER_ENABLED = 'false';
    expect(isBrowserAvailable()).toBe(false);
  });

  it('LOOMCRAFT_CHROME_PATH 优先于平台默认路径', () => {
    process.env.LOOMCRAFT_CHROME_PATH = '/opt/custom/chrome';
    expect(resolveChromePath()).toBe('/opt/custom/chrome');
  });
});

describe('browser_fetch 真实渲染（手动）', () => {
  // 需要本机 Chrome 与网络；用 LOOMCRAFT_BROWSER_TEST=1 显式开启。
  it.skipIf(process.env.LOOMCRAFT_BROWSER_TEST !== '1')('抓取一个 JS 渲染页面', async () => {
    const result = await renderPage({ url: 'https://quotes.toscrape.com/js/', settleMs: 500 });
    expect(result.status).toBe(200);
    expect(result.markdown.length).toBeGreaterThan(200);
  }, 40_000);
});
