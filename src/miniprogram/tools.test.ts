import { describe, expect, it } from 'vitest';
import fs from 'node:fs';

const toolsSource = fs.readFileSync(new URL('./tools.ts', import.meta.url), 'utf8');
const handlerSource = fs.readFileSync(new URL('../http/miniprogram-handlers.ts', import.meta.url), 'utf8');
const serverSource = fs.readFileSync(new URL('../http/server.ts', import.meta.url), 'utf8');
const skillSource = fs.readFileSync(
  new URL('../../skills/loomcraft-miniprogram/SKILL.md', import.meta.url),
  'utf8',
);

describe('小程序名称/简介更新（update_profile）', () => {
  it('提供独立的 update_profile 动作，而不是复用 create', () => {
    expect(toolsSource).toContain("Type.Literal('update_profile')");
    expect(toolsSource).toContain("case 'update_profile':");
    expect(toolsSource).toContain('return await handleUpdateProfile(params);');
    expect(toolsSource).toContain('async function handleUpdateProfile');
  });

  it('只接受 app_id 与名称类字段，不会误建新项目', () => {
    const start = toolsSource.indexOf('async function handleUpdateProfile');
    expect(start).toBeGreaterThan(-1);
    const body = toolsSource.slice(start, start + 2400);

    // 必须先校验 app_id 存在且归属当前账号
    expect(body).toContain("if (!params.app_id)");
    expect(body).toContain('getMiniprogramByAppId(params.app_id)');
    expect(body).toContain('project.accountId !== accountId');

    // 只写名称类字段，不碰 sqlite_path / public_url
    expect(body).toContain('name,');
    expect(body).toContain('summary,');
    expect(body).toContain('description,');
    expect(body).not.toContain('sqlitePath');
    expect(body).not.toContain('publicUrl');

    // 至少要给一个字段
    expect(body).toContain('至少需要提供 name / summary / description 之一');
  });

  it('名称非空且长度受限', () => {
    const start = toolsSource.indexOf('async function handleUpdateProfile');
    const body = toolsSource.slice(start, start + 2400);
    expect(body).toContain('name 不能为空字符串');
    expect(body).toContain('name 长度不能超过 64');
  });
});

describe('create 防呆护栏', () => {
  it('create 收到 app_id 时直接报错并指向正确方法', () => {
    const start = toolsSource.indexOf('async function handleCreate');
    const body = toolsSource.slice(start, start + 1600);
    expect(body).toContain('if (params.app_id)');
    expect(body).toContain('action=create 不能用于修改已有项目');
    expect(body).toContain('action=update_profile');
    // 护栏必须出现在真正生成 appId 之前
    expect(body.indexOf('if (params.app_id)')).toBeLessThan(body.indexOf('const appId ='));
  });
});

describe('HTTP 端点 PATCH /api/miniprogram/{appId}/profile', () => {
  it('注册路由并落到专用 handler', () => {
    expect(serverSource).toContain(
      'parsedUrl.pathname.match(/^\\/api\\/miniprogram\\/[^/]+\\/profile$/) && req.method === "PATCH"',
    );
    expect(serverSource).toContain('await handleMiniprogramUpdateProfile(res, req, parsedUrl, ctx!)');
    expect(handlerSource).toContain('export async function handleMiniprogramUpdateProfile');
  });

  it('经网关进程内的库写入，走统一校验与留痕', () => {
    const start = handlerSource.indexOf('export async function handleMiniprogramUpdateProfile');
    expect(start).toBeGreaterThan(-1);
    const body = handlerSource.slice(start, start + 2400);
    expect(body).toContain('miniprogramDB.updateMiniprogram(appId, { name, summary, description })');
    expect(body).toContain('extractAppIdFromApiPath');
  });
});

describe('技能文档', () => {
  it('说明改名称要用 update_profile，并禁止命令行改库', () => {
    expect(skillSource).toContain('修改名称与简介（专用方法）');
    expect(skillSource).toContain('action     = "update_profile"');
    expect(skillSource).toContain('PATCH /api/miniprogram/{appId}/profile');
    expect(skillSource).toContain('禁止用 `action=create` 代替');
    expect(skillSource).toContain('禁止直接用 `sqlite3`');
    // 说明为什么不能直接改文件：绕过服务端校验与留痕
    expect(skillSource).toContain('绕过服务端的字段校验');
  });

  it('说明二进制资源要走 import_file，而不是把 base64 塞进 write_file', () => {
    expect(toolsSource).toContain("Type.Literal('import_file')");
    expect(toolsSource).toContain("case 'import_file':");
    expect(toolsSource).toContain('async function handleImportFile');
    // 工具描述必须把两条源都点明，否则智能体只会想到传一段文本
    expect(toolsSource).toContain('source=workspace');
    expect(toolsSource).toContain('source=storage');
    expect(skillSource).toContain('`import_file`');
    expect(skillSource).toContain('绝不要把二进制转 base64');
  });
});
