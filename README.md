# Cursor 模型 Token 用量看板

本地查看 Cursor 各模型的 token 用量、占 Cursor 总用量的比例，并把 Grok Bot 单独统计（不计入 Cursor 总量）。

官网用量页主要展示总额度。这个项目优先读取 `query-billing-items`；如果当前账号还不能用这个接口，就改读按时间范围查询的用量明细，CSV 导出只作为最后兜底。

## 启动

需要 Node.js 22 或更高版本。

```bat
start.bat
```

或：

```bat
node server.js
```

浏览器打开 [http://127.0.0.1:3780](http://127.0.0.1:3780)。

## 登录

启动后会优先读取本机已登录的 Cursor 会话：

- 登录库：`%APPDATA%\Cursor\User\globalStorage\state.vscdb`
- 若 token 为 `cursor-safe-storage` 密文，会用当前 Windows 用户的 DPAPI 密钥解密

自动读取失败时，在页面粘贴 Cookie：

1. 打开 [https://cursor.com/dashboard/usage](https://cursor.com/dashboard/usage) 并确认已登录
2. 按 F12 打开开发者工具
3. 进入 Application → Cookies → `https://cursor.com`
4. 复制 `WorkosCursorSessionToken` 的值，粘贴到页面

会话只保存在本机 `data/session.json`，不会写进代码。

## 发布到 Grok Bot Apps

线上运行时由平台注入 `PORT`，服务会监听 `0.0.0.0`。Cursor 会话不要写进仓库或页面。Apps 面板不能绑定以 `CURSOR_` 开头的密钥名，因此线上密钥使用 `WORKOS_CURSOR_SESSION_TOKEN`，值为 cursor.com 的 `WorkosCursorSessionToken`。本地或其他运行时仍可使用 `CURSOR_SESSION_COOKIE`。线上页面不再提供粘贴 Cookie，用量数据会用该密钥实时读取。

## 统计规则

- Cursor 总量只统计 `product=cursor`，以及没有 product 的旧记录
- 各模型用量占比 = 该模型 token / Cursor 总量
- 订阅已用 / 剩余读取官网当前账期百分比
- 时间范围支持当天、近七天、近三十天、自定义和当前账期；当天 / 近七天 / 近三十天按本地日历日计算
- 页面上的 token 以 M 为单位显示，1M = 1,000,000 token
- 页面上下分开显示 Cursor 和 Grok Bot
- Cursor 时间段用量图跟随所选范围：当天按小时，跨天范围按天
- 各模型占订阅总额度、占订阅总余量：始终按当前账期各模型消耗权重，把官网已用百分比拆到模型；切换时间范围只改变 token 统计范围
- `product=grok-bot` 单独统计，不进入 Cursor 总量，也不计入这项订阅余量
- Grok Bot 使用独立周周期：从 `get-sand-usage-status` 读取本周已用百分比和下次更新时间，再按该周周期汇总实时 token
- Grok Bot 拉起且记为 Cursor 产品的 Cloud Agent，按官网规则计入 Cursor
- 改版前的页面备份在 `backup/ui-before-split-2026-12-29/`，需要恢复旧左右布局时把其中的页面文件拷回 `public/`

## 说明

这些是官网未公开接口，字段以后可能变化。套餐额度按消耗计算，同样 token 数在不同模型上占用的额度不同。
