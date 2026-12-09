# 我的数据库：Locus 参考集成

## 参考来源

- 仓库：`git@github.com:sao-coding/locus.git`
- 本地检出：`refs/locus`
- 参考版本：Locus `0.3.2`
- 参考栈：Windows、Rust、GPUI

Locus 是可流式渲染大结果集的数据库客户端，覆盖 MySQL / MariaDB、PostgreSQL、SQLite、Redis、Oracle 与 SQL Server。它本身是 Windows GPUI 应用，因此不能直接作为 macOS Electron 进程运行。

本工具采用“产品模型复用、macOS 原生桥接”的方式集成：保留工作区、连接、查询、对象、历史、导入导出、服务器管理和受保护写入等能力，由 Node 服务连接数据库，由 React 页面呈现界面。

## 菜单映射

| “我的数据库”菜单 | 参考能力 | macOS 实现 |
| --- | --- | --- |
| 概览 | 工作区、Space、最近活动 | 连接、收藏、历史与参考版本概览 |
| 连接 | 连接配置、环境、密码保存 | SQLite / PostgreSQL / MySQL / Redis；macOS 钥匙串 |
| 查询 | SQL 编辑器、执行、结果网格 | SQL / Redis 命令执行、结果表格、耗时、收藏与导出 |
| 对象 | 表、视图、索引、关系 | SQLite / PostgreSQL / MySQL 元数据与 Redis 键浏览 |
| 历史与收藏 | 查询历史、保存查询 | 本机 JSONL 历史与 JSON 收藏 |
| 导入导出 | CSV / Excel / 多种结果格式 | CSV 导入；CSV / JSON / Markdown / SQL 导出 |
| 服务器管理 | 会话、变量、活动 | SQLite 状态、PostgreSQL / MySQL 会话、Redis INFO |
| 设置 | 行数上限、超时、安全 | 返回行数、查询超时、历史保留与生产保护 |

## 数据位置

默认配置目录：

```text
~/.config/device-operate/
├── database-connections.json
├── database-history.jsonl
├── database-audit.jsonl
├── database-saved-queries.json
├── database-settings.json
└── my-database.sqlite
```

- `my-database.sqlite` 是内置“本机数据库”，可以直接查询，也可以放入自己的 SQLite 数据库后新增连接。
- 远程连接密码通过 `security` 写入 macOS 钥匙串，API 不返回密码内容。
- 查询历史只记录语句、连接、耗时、行数和错误，不记录结果数据。

## 写入保护

生产环境连接始终标记为只读。修改语句需要先调用临时解锁：

```text
POST /api/database/connections/:id/unlock  {"minutes": 15}
POST /api/database/connections/:id/lock
```

每次解锁和实际写入都会追加到 `database-audit.jsonl`。只读判断覆盖 `INSERT`、`UPDATE`、`DELETE`、DDL、Redis 写命令，并将 `EXPLAIN ANALYZE` 和带修改 CTE 的语句按写语句处理。

## API

```text
GET    /api/database/overview
GET    /api/database/connections
POST   /api/database/connections
PATCH  /api/database/connections/:id
DELETE /api/database/connections/:id
POST   /api/database/connections/:id/test
POST   /api/database/connections/:id/unlock
POST   /api/database/connections/:id/lock
POST   /api/database/query
GET    /api/database/history
DELETE /api/database/history
GET    /api/database/saved
POST   /api/database/saved
DELETE /api/database/saved/:id
GET    /api/database/settings
PATCH  /api/database/settings
GET    /api/database/objects
GET    /api/database/object
GET    /api/database/administration
POST   /api/database/import-csv
```

## 验证

```bash
node --test test/database-service.test.js
npm test
npm run build
```

服务测试覆盖 SQL 只读识别、CSV 解析、SQLite 查询、对象结构、查询历史、生产只读解锁、收藏与 CSV 导入。
