# 喰导 (CanDao) — Claude 项目指引

项目结构、技术栈、数据库表、构建测试命令与关键约束统一维护在 [AGENTS.md](AGENTS.md) 中，避免多份文档漂移。

**开始任务前**：先阅读 [AGENTS.md](AGENTS.md)，并结合 [package.json](package.json) 与实际源码确认细节。需要深入了解数据库表结构、IPC 频道与模块设计时，再查阅 [ARCHITECTURE.md](ARCHITECTURE.md)。

> 注意：[docs/](docs/) 与 [dev-logs/](dev-logs/)（停留在 2026-06-06）为历史记录，部分描述已过时，请以当前源码为准。

## 行为准则

**Tradeoff:** 谨慎优先于速度；简单任务可自行判断。

### 1. Think Before Coding
- 不做隐式假设；不确定或存在歧义时明确提问。
- 有多种方案或更简单的实现时主动说明权衡。

### 2. Simplicity First
- 只实现被要求的功能，不添加猜测性的抽象、配置项或无谓的兜底。
- 避免过度设计，能用更少代码清晰解决就简化。

### 3. Surgical Changes
- 只修改与当前任务直接相关的文件与代码行，不顺手重构无关代码或改动已有未提交变更。
- 清理因本次改动产生的无用 import/变量/函数，但不要擅自删除既有死代码。

### 4. Goal-Driven Execution
- 把任务转化为可验证的目标，改完后按影响范围运行 `npm run typecheck`、`npm test`、`npm run build` 验证。
- Git 提交信息格式：`类型: 描述`（`feat` / `fix` / `refactor` / `docs` / `style` / `test` / `chore`）。
