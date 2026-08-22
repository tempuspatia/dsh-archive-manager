# Security Policy / 安全政策

## Supported versions / 支持版本

Security fixes are provided for the latest tagged release. Version `0.1.x` targets DSH `0.1.0-rc.8` on Node 22.

安全修复适用于最新已标记版本。`0.1.x` 面向 Node 22 上的 DSH `0.1.0-rc.8`。

## Reporting a vulnerability / 报告安全漏洞

Do not open a public issue for a suspected vulnerability. Use GitHub's **Report a vulnerability** form in the repository's Security tab to submit a private vulnerability report. Include affected versions, impact, reproduction steps, and a minimal proof of concept with all credentials and personal session data removed.

如果怀疑存在安全漏洞，请不要创建公开 Issue。请在仓库的 Security 页签中使用 **Report a vulnerability** 表单提交私密漏洞报告。请包含受影响版本、影响、复现步骤和最小概念验证，并移除所有凭据和个人会话数据。

Please allow maintainers time to confirm the report and coordinate a fix before public disclosure. / 公开披露前，请给维护者留出确认报告并协调修复的时间。

## Scope / 范围

Reports involving unsafe deletion, archive-membership bypass, path traversal, raw session data disclosure, mutation-guard bypass, or export of unselected sessions are especially important.

与不安全删除、绕过归档成员校验、路径遍历、泄露原始会话数据、绕过变更保护或导出未选中会话相关的报告尤其重要。
