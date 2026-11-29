# 鹦鹉论坛

一个给班级用的聊天网站，仿即时通讯软件界面。纯前端 HTML / CSS / JavaScript，后端自建（PostgreSQL + PostgREST + 文件服务 + 写代理）。

> 入口页面：`index.html`（登录 / 注册），登录后进入 `chat.html`。

## 功能

- 总群、群聊、私聊，支持图片、视频、B 站链接、链接识别、@提醒、#定向悄悄话
- 消息撤回、文件互传（5 通道，单文件 ≤20MB，密码保护，3 天过期）
- 注册审批、身份分级（普通用户 / 开发者 / 管理员 / 大管理）、禁言管理
- 金币系统：签到、每日小游戏、金币商店、股票小游戏、羽毛抽奖
- 工单建议、个人主页、头像框 / 聊天气泡、自定义 CSS、暗色主题
- 麻雀输入法（无中文输入法的环境可用）、站内新消息弹窗

## 目录结构

```
index.html        登录 / 注册入口
chat.html         聊天主界面
admin.html        管理后台
transfer.html     独立文件互传页
js/               前端逻辑（config.js / cloud.js / chat.js 等）
css/              样式
js/config.example.js  配置模板
```

根目录下的 `*.js` / `*.css` 是早期副本，网页实际只引用 `js/` 和 `css/` 子目录。

## 本地运行

1. 复制 `js/config.example.js` 为 `js/config.js`，填入你自己的后端地址和写密钥
2. 后端需要兼容 PostgREST 的 `/rest/v1/` 和 `/storage/v1/object/` 接口
3. 用任意静态服务器打开 `index.html`（不能直接双击，浏览器对 file:// 有限制）：

```bash
python -m http.server 8080
```

然后访问 `http://localhost:8080`。

## 后端

数据库表结构、部署步骤见 `Supabase接入指南.md` 和 `自建服务器部署说明.md`。
写代理 `api-server.js` 处理所有 INSERT / UPDATE / DELETE，前端只持有 SELECT 权限。

## 安全说明

- `js/config.js` 含写密钥，已通过 `.gitignore` 排除，**不要提交真实密钥**
- 写密钥仅能挡住随手请求，前端可见，真正的鉴权应放在服务端
- 本站是班级内部玩具项目，不要填入任何真实账号或隐私数据

## 许可

仅供学习交流。
