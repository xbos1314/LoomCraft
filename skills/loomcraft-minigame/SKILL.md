---
name: loomcraft-minigame
description: |
  织机智造 AI 小游戏创作技能。当用户要求创建、迭代或优化 HTML5 互动小游戏时使用。
  通过 loomcraft_miniprogram 工具传入 kind="minigame" 初始化项目，集成 LoomGame SDK 排行榜与云存档。
---

# 织机智造 · AI 小游戏创作技能

## 核心规范

1. 创建小游戏时必须调用 `loomcraft_miniprogram` 且设置 `action="create"`、`kind="minigame"`、`templateName="canvas-2d"`（或 `phaser-2d` / `three-3d`）。
2. 所有小游戏运行态入口为 `/minigame/{appId}/`，平台内置 **LoomGame SDK** 保留接口前缀为 `/api/minigame/{appId}/sdk/*`：
   - 获取当前玩家：`GET /api/minigame/{appId}/sdk/me`
   - 读取排行榜：`GET /api/minigame/{appId}/sdk/leaderboard?limit=20`
   - 提交分数：`POST /api/minigame/{appId}/sdk/leaderboard` (`{ score, player_name, meta }`)
   - 读取/保存云存档：`GET / POST /api/minigame/{appId}/sdk/save?slot=default`
3. 交互与画布要求：
   - 同时支持**移动端触屏（pointer/touch）**与**桌面端键盘/鼠标**；
   - Canvas 必须按 `devicePixelRatio` 适配高清屏，禁止硬编码溢出屏幕的固定宽高；
   - 必须提供清晰的「开始界面 → 实时计分 HUD → 结算与排行榜 → 再来一局」闭环。
4. 构建与发布：
   - 修改 `app/` 源码后必须调用 `loomcraft_miniprogram.validate_project` 与 `loomcraft_miniprogram.build`；
   - 构建完成后生成开发预览态，用户可在 Web 端「项目管理」中点击「提交发布」或「直接发布」，并配置公开访问或指定角色授权访问。
