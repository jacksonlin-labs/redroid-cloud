# Platform PostgreSQL 备份与恢复

本手册只适用于 Platform API 自有 PostgreSQL。它不读取或修改 Controller SQLite、STF
RethinkDB、Docker/ADB 事实源。发布 migration 前必须先停止 Platform 写流量，并保留当前
故障副本；应用回滚默认保留向后兼容 schema，不自动执行下列灾难恢复步骤。

## 1. 创建并校验备份

调用方必须显式提供源连接和目标文件；备份文件应写入受限目录并按组织策略加密、保留：

```bash
pg_dump "$DATABASE_URL" \
  --format=custom \
  --no-owner \
  --file=/secure/path/redroid-platform-YYYYMMDDTHHMMSSZ.dump
pg_restore --list /secure/path/redroid-platform-YYYYMMDDTHHMMSSZ.dump
sha256sum /secure/path/redroid-platform-YYYYMMDDTHHMMSSZ.dump
```

`pg_restore --list` 成功只证明 archive 可读，不等于恢复验证完成。

## 2. 恢复到全新隔离数据库

不得覆盖活动数据库。创建一个不存在的新库，在相同 PostgreSQL major 版本恢复：

```bash
createdb "$RESTORE_DATABASE_NAME"
pg_restore \
  --dbname="$RESTORE_DATABASE_URL" \
  --exit-on-error \
  --no-owner \
  /secure/path/redroid-platform-YYYYMMDDTHHMMSSZ.dump
```

恢复后至少比较：

```sql
SELECT count(*) FROM drizzle.__drizzle_migrations;
SELECT count(*) FROM permissions;
SELECT count(*) FROM roles;
SELECT count(*) FROM menus;
SELECT count(*) FROM users;
SELECT count(*) FROM web_sessions;
SELECT count(*) FROM platform_audit_events;
SELECT count(*) FROM audit_outbox;
SELECT count(*) FROM information_schema.tables
WHERE table_schema = 'public' AND table_name ILIKE '%quota%';
```

同时运行 Platform API 的真实 PostgreSQL integration test。审计与 outbox 应逐事件配对，
session/token/CSRF 和 login rate-limit key 只能以 hash 形式存在。

## 3. Migration 与回滚

- 空库和 previous→latest 都必须运行 `pnpm --filter @redroid/platform-api db:migrate`；
- `0002_phase1_auth_hardening.sql` 只增加共享哈希登录限流桶；
- `migrations/rollback/*` 仅供停写、已备份的灾难恢复；
- rollback 会拒绝跨越任何后续 Drizzle ledger，并在成功后删除自身 ledger；
- 先在恢复库演练 rollback→重新 migrate，再考虑生产变更；不要自动 drop `pgcrypto`。

恢复证据应记录 PostgreSQL/pg_dump/pg_restore 版本、archive hash、源/恢复计数、migration
ledger、操作人、时间和隔离库清理结果。连接串和管理员口令不得写入报告或 Git。
