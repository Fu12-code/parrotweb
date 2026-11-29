# 鹦鹉论坛 · Supabase 接入指南

> Supabase 是国外开源免费云数据库。**注册只要邮箱，不用身份证实名**，
> 免费版永不过期、API 请求不限次数。全流程约 10 分钟。

---

## 第一步：注册账号（不用实名）

1. 打开 https://supabase.com ，点右上角 **Start your project**
2. 选 **Continue with Email**（用邮箱注册；QQ邮箱可以）
   - 也可以选 **Continue with GitHub**，如果你有 GitHub 账号会更方便
3. 填邮箱、密码 → 去邮箱点验证链接 → 登录

> 注意：supabase.com 是国外网站，国内一般能直接打开，
> 个别网络环境如果打不开，换个网络（比如用手机热点）再试。

## 第二步：创建项目

1. 登录后点 **New project**（新建项目）
2. 填写：
   - **Name**：随便起，比如 `parrot-forum`
   - **Database Password**：设一个数据库密码（记不记都行，我们用不到）
   - **Region**：选 **Northeast Asia (Tokyo)** 或 **Singapore**（离中国近，速度快）
3. 点 **Create new project**，等 1~2 分钟建好

## 第三步：建表（复制粘贴一次搞定）

1. 左侧栏点 **SQL Editor**（图标像一个终端）
2. 把下面整段 SQL 全部复制，粘贴进编辑器：

```sql
-- 用户表
create table users (
  id uuid primary key default gen_random_uuid(),
  username text not null unique,
  password text not null,
  avatar text,
  role text default 'user',          -- v1.5 等级：user/developer/admin/super_admin
  is_admin boolean default false,
  banned boolean default false,
  mute_until bigint,
  created_at bigint default 0
);

-- 消息表
create table messages (
  id uuid primary key default gen_random_uuid(),
  chat_id text not null,
  sender_id text not null,
  sender_name text not null,
  sender_avatar text,
  content text not null,
  type text default 'text',
  created_at timestamptz default now()
);

-- 配置表（存管理员密钥）
create table config (
  id uuid primary key default gen_random_uuid(),
  key text unique,
  value text
);

-- 开启行级安全 + 允许匿名读写（本项目是班级玩具，全放行）
alter table users enable row level security;
alter table messages enable row level security;
alter table config enable row level security;

create policy "allow all" on users for all using (true) with check (true);
create policy "allow all" on messages for all using (true) with check (true);
create policy "allow all" on config for all using (true) with check (true);

-- 授权给匿名角色（2026年5月后新建的项目必须显式授权）
grant all on users to anon, authenticated;
grant all on messages to anon, authenticated;
grant all on config to anon, authenticated;
```

> **注意**：上面是全新项目的完整建表 SQL（已含 v1.5 的 role 字段，见下方「旧项目升级」）。

3. 点右下角 **Run**（或按 Ctrl+Enter），显示 `Success. No rows returned` 就成功了

## 第四步：拿密钥，填进代码

1. 左侧栏点 **Project Settings**（齿轮图标）→ **API**
2. 复制两个值：
   - **Project URL**：形如 `https://abcd1234.supabase.co`
   - **anon public**：以 `eyJ` 开头的很长一串
3. 打开项目里的 `js/config.js`，填进去：

```js
const CLOUD_CONFIG = {
  SUPABASE_URL: 'https://abcd1234.supabase.co',  // ← 换成你的
  SUPABASE_ANON_KEY: 'eyJhbGciOi...',            // ← 换成你的
};
```

4. 保存，刷新浏览器页面。顶部不再显示红色提示条 = 配置成功

## 第五步：上传到艾可秀

1. 把整个项目重新打包（或者用我打好的 zip，先填完 config.js 再打包）
2. 拖到艾可秀上传，链接发给同学

---

## 常见问题

**Q：顶部红条提示"云端服务尚未配置"？**
A：`js/config.js` 里的两个值没填或填错了。

**Q：提示 401 / 403 认证失败？**
A：anon 密钥复制错了，重新复制；或者建表 SQL 没执行成功，回第三步重跑。

**Q：提示 404 找不到数据表？**
A：建表 SQL 没执行，回第三步。

**Q：网站打不开、一直转圈？**
A：Supabase 在国外，国内访问偶尔慢。刷新试试，或换网络。

**Q：免费版有什么限制？**
A：数据库 500MB（存几百万条文字消息没问题）、API 请求次数不限。
唯一注意：**项目 7 天没人访问会自动暂停**——你们天天有人聊天就不会触发；
真暂停了，登录 supabase.com 点一下 Restore 就恢复。

**Q：管理员密钥是什么？**
A：默认 `xiaobu2024`，登录后在「成员管理」里可以改，改完存云端全设备生效。

---

## 旧项目升级（v1.5 等级制度）

**已经建过库的老项目**，不用重建，只需在 **SQL Editor** 里粘贴执行下面这段升级 SQL：

```sql
-- v1.5 升级：给用户表加 role（身份）字段
-- role 取值：user（普通用户）/ developer（开发者）/ admin（管理员）/ super_admin（大管理）

-- 1. 加字段（幂等：已存在就跳过，不会报错）
alter table users add column if not exists role text default 'user';

-- 2. 把原来的管理员账号升级为大管理（is_admin 是旧字段，现在用它识别老管理员）
update users set role = 'super_admin' where is_admin = true and role = 'user';
```

点 **Run**，提示 `Success` 即可。升级后：
- 所有老用户默认是普通用户（灰色）
- 原来的管理员自动变成大管理（金色），可在成员管理页给别人调身份
- 身份调整即时生效，所有设备下次刷新（约 10~30 秒）就能看到新颜色

---

## 旧项目升级（v2.7 在线状态）

**已经建过库的老项目**，要在 **SQL Editor** 里再执行一段升级 SQL，给用户表加"心跳时间戳"列，在线功能才能用：

```sql
-- v2.7 升级：给用户表加 last_seen_at（在线状态心跳时间戳）
-- 每个在线用户每 10 秒往这里写一次当前时间，别人渲染列表时比一下就算在线/离线
alter table users add column if not exists last_seen_at bigint default 0;
```

点 **Run**，提示 `Success` 即可。升级后：
- 老用户这一列默认 0，刷新前显示"离线"，等他下次打开聊天页发心跳后变"在线"
- 没执行这段也不报错：在线功能会显示所有人离线，其他功能不受影响

---

## 旧项目升级（v3.1 换头像）

**已经建过库的老项目**，要支持「换头像」功能，需要做两件事：加一个字段 + 建一个存图片的桶。

### 1. 加 avatar_url 字段

在 **SQL Editor** 里执行：

```sql
-- v3.1 升级：给用户表加 avatar_url（头像图片的公开 URL）
-- 有值就显示图片头像，空值就用原来的颜色方块+首字母
alter table users add column if not exists avatar_url text;
```

### 2. 建 avatars 存储桶

头像图片存在 Supabase Storage 里，需要新建一个**公开可读**的桶：

1. 左侧栏点 **Storage**（图标像一个文件夹/盒子）
2. 点 **New bucket**（新建桶）
3. **Name** 填：`avatars`（必须一模一样，代码里写死了这个名字）
4. **Public bucket** 打开（这样图片 URL 才能直接访问）
5. 点 **Create bucket**

> 文件互传功能用的 `file-transfer` 桶也是这么建的。如果你当初建过，
> 说明 Storage 已经配好匿名上传/下载策略；`avatars` 桶建好后默认继承同样的公开策略即可用。

**如果上传头像时提示 401/403 权限不足**，说明 Storage 的匿名策略没配好，在 SQL Editor 里补执行这一段（给 avatars 桶开匿名读写）：

```sql
-- 给 avatars 桶开匿名上传/读取（班级玩具全放行）
insert into storage.buckets (id, name, public) values ('avatars', 'avatars', true)
  on conflict (id) do update set public = true;

create policy "avatars 公开读" on storage.objects
  for select using (bucket_id = 'avatars');
create policy "avatars 匿名上传" on storage.objects
  for insert with check (bucket_id = 'avatars');
```

点 **Run** 后重试即可。

点完这些，换头像功能就能用了。没执行也不报错——上传头像会失败并提示，其他功能不受影响。

---

## 旧项目升级（v3.2 金币 + 工单 + 签到）

**已经建过库的老项目**，要支持「金币 / 工单 / 签到」，需要加一个工单表和两个用户字段。在 **SQL Editor** 里执行：

```sql
-- v3.2 升级：金币 + 工单 + 签到

-- 1. 用户表加金币余额 和 上次签到日期
alter table users add column if not exists coins integer default 0;
alter table users add column if not exists last_sign_date text;

-- 2. 工单表（更新建议）
create table if not exists tickets (
  id uuid primary key default gen_random_uuid(),
  content text not null,
  author_id text not null,
  author_name text not null,
  status text default 'pending',  -- pending(待处理) / adopted(已采纳)
  created_at timestamptz default now()
);

-- 3. 开启工单表的行级安全 + 匿名读写（跟其他表一样全放行）
alter table tickets enable row level security;
create policy "allow all" on tickets for all using (true) with check (true);
grant all on tickets to anon, authenticated;
```

点 **Run**，提示 `Success` 即可。没执行也不报错——工单、签到、金币会功能失败并提示，其他功能不受影响。

---

## 旧项目升级（v3.4 文件通道补齐字段）

如果**文件上传失败**，提示类似：

```
保存文件信息失败: Could not find the 'uploader_id' column of 'file_channels' in the schema cache
```

说明 `file_channels` 表的字段没建齐（或当初就漏建了）。在 SQL Editor 执行：

```sql
-- v3.4 升级：补齐 file_channels 表的字段
-- 代码上传文件时 PATCH 会写：file_name, file_token, file_type, file_size, password,
-- uploader_id, uploader_name, uploaded_at（缺一个就报错）
alter table file_channels add column if not exists file_name text;
alter table file_channels add column if not exists file_token text;
alter table file_channels add column if not exists file_type text;
alter table file_channels add column if not exists file_size bigint;
alter table file_channels add column if not exists password text;
alter table file_channels add column if not exists uploader_id text;
alter table file_channels add column if not exists uploader_name text;
alter table file_channels add column if not exists uploaded_at timestamptz;

-- 如果是新建的 file_channels 表，还要补 RLS（不然可能读写被拒）：
alter table file_channels enable row level security;
create policy "allow all" on file_channels for all using (true) with check (true);
grant all on file_channels to anon, authenticated;
```

点 **Run**，全部 Success 即可。

**说明：** 接入指南最早建表只写了 users / messages / config 三张，file_channels 当时是单独建的（很可能漏字段）。以后建新表记得字段对齐代码 PATCH 的列。

---

## 旧项目升级（v3.6 金币商店 + v3.7 股票）

**已经建过库的老项目**，在 **SQL Editor** 里执行这段，给用户表加商店和股票字段：

```sql
-- v3.6 升级：金币商店（头像框 + 一日管理员）
alter table users add column if not exists avatar_frame text;
alter table users add column if not exists admin_expire_at bigint default 0;

-- v3.7 升级：股票持股数
alter table users add column if not exists stock_count integer default 0;

-- v3.7 升级：金币改成支持小数（股价有小数，成交额精确到一位小数）
alter table users alter column coins type numeric(10,1);

-- v3.8 升级：已拥有的头像框列表（买过的框可反复切换佩戴，不再覆盖丢失）
alter table users add column if not exists owned_frames text;

-- v3.9 升级：改名卡数量（改名消耗 1 张）
alter table users add column if not exists rename_cards integer default 0;

-- v3.9 升级：定向悄悄话（#用户名，只有发送者/目标/管理员可见）
alter table messages add column if not exists visible_to text;

-- ====== v3.9 升级：群聊（两张新表） ======
create table if not exists groups (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  owner_id text not null,
  invite_code text unique,
  created_at bigint default 0
);

create table if not exists group_members (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null,
  user_id text not null,
  unique (group_id, user_id)
);

alter table groups enable row level security;
alter table group_members enable row level security;

create policy "allow all" on groups for all using (true) with check (true);
create policy "allow all" on group_members for all using (true) with check (true);

grant all on groups to anon, authenticated;
grant all on group_members to anon, authenticated;
```

点 **Run**，提示 Success 即可。

**说明：**
- `avatar_frame`：当前**佩戴**的头像框 id（gold / rainbow / flame / ocean / forest / star），空 = 无框
- `owned_frames`：**已拥有**的头像框 id 列表（逗号分隔字符串，如 `gold,flame`），买过的框永久保留，可随时切换佩戴、不重复扣金币
- `admin_expire_at`：一日管理员到期时间戳（毫秒），0 = 未购买或已过期；未过期时拥有聊天内管理权限（删消息/删工单），但**不能采纳工单、不能进 admin 面板**
- `stock_count`：持有的股票股数（v3.7）；股价存 config 表的 `stock_price` / `stock_date` 两行，前端自动初始化，无需手动建
- `coins` 从 integer 改成 numeric(10,1)：金币支持一位小数，这样股价（如 13.4）买卖时成交额能精确对上。**注意**：`alter column ... type` 如果已有大量整数数据，转换是安全的（整数自动变 x.0），但如果之前金币列没建过，先跑 v3.2 的 `coins integer` 那行再跑这行
- `groups` / `group_members`：v3.9 群聊的两张表。`groups` 存群名/群主/邀请码，`group_members` 存群成员关系（group_id + user_id，联合唯一）。群聊消息复用 `messages` 表，`chat_id` 用 `grp_<群id>` 前缀区分（和总群 `all`、私聊 `pm_xxx_yyy` 不冲突）
- `rename_cards`：改名卡数量（v3.9）。默认 0，商店 7 金币买 1 张；普通用户改名消耗 1 张，管理员/大管理免费改名不扣卡

---

## 旧项目升级（v3.10 注册审批）

**已经建过库的老项目**，要支持「注册审批」（注册后不立刻建号，需大管理批准），需要新建一张注册申请表。在 **SQL Editor** 里执行：

```sql
-- v3.10 升级：注册审批申请表
-- 注册时先写入这里（pending 待审批），大管理在管理界面批准后才真正创建用户
create table if not exists register_requests (
  id uuid primary key default gen_random_uuid(),
  username text not null,
  password text not null,
  status text default 'pending',  -- pending(待审批) / approved(已批准) / rejected(已拒绝)
  created_at bigint default 0
);

-- 开启行级安全 + 匿名读写（跟其他表一样全放行）
alter table register_requests enable row level security;
create policy "allow all" on register_requests for all using (true) with check (true);
grant all on register_requests to anon, authenticated;
```

点 **Run**，提示 Success 即可。

**说明：**
- 注册流程变成：填用户名密码 → 提交申请（写入 register_requests，pending）→ 大管理在管理界面「注册申请审批」里看到 → 点「批准」才真正创建账号（普通用户 + 20 金币）→ 对方才能登录
- 「拒绝」会直接删掉申请，对方需要重新注册
- 批准时会再次校验用户名是否已被占用（审批期间别人可能抢先注册同名），占用则自动拒绝
- 管理界面原本的「更新建议（工单）」区改成了「注册申请审批」；聊天页的「工单 Tab」仍然保留（用户提建议功能不受影响）

---

## 旧项目升级（v3.11 个人简介 + 工单撤回）

**已经建过库的老项目**，要支持「个人简介」（我的 Tab 编辑、他人主页可见，最多 100 字），需要给 users 表加一列。在 **SQL Editor** 里执行：

```sql
-- v3.11 升级：个人简介
alter table users add column if not exists bio text;
```

点 **Run**，提示 Success 即可。

**说明：**
- `bio`：个人简介文本，最多 100 字；老库没这列时前端自动按空处理，不影响其他功能
- 工单撤回：撤回的是自己提交、且未被采纳的工单，纯前端逻辑（直接 DELETE tickets 行），**无需改表**

---

## 安全说明（诚实版）

- anon 密钥是**公开密钥**，设计上就是放进前端代码的，泄露不构成威胁
- 但这也意味着：懂技术的同学理论上能绕过页面直接操作数据库
- 这是纯前端方案的天花板，班级内部玩足够了；要真安全需要后端服务
