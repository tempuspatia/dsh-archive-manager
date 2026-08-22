# Contributing / 贡献指南

Thank you for helping improve DSH Archive Manager. Bug reports, compatibility findings, tests, documentation, and focused code changes are welcome.

感谢你帮助改进 DSH 归档会话管理器。欢迎提交缺陷报告、兼容性发现、测试、文档和聚焦的代码修改。

## Before opening an issue / 提交 Issue 之前

- Search existing issues first. / 请先搜索现有 Issue。
- Include the DSH version, Node version, operating system, and reproducible steps. / 请提供 DSH 版本、Node 版本、操作系统和可复现步骤。
- Remove session content, credentials, personal data, and raw storage paths from reports. / 请从报告中删除会话内容、凭据、个人数据和原始存储路径。
- Report vulnerabilities privately as described in [SECURITY.md](SECURITY.md). / 安全漏洞请按 [SECURITY.md](SECURITY.md) 私密报告。

## Pull requests / Pull Request

1. Fork the repository and create a focused branch.
2. Add a failing test before changing behavior, then implement the smallest passing change.
3. Keep the browser response projection free of messages, tool output, credentials, raw logs, and filesystem paths.
4. Run the verification commands below.
5. Explain the user-visible change and any rc.8 compatibility assumptions in the pull request.

1. Fork 仓库并创建聚焦的分支。
2. 改变行为前先添加失败测试，再实现最小通过修改。
3. 浏览器响应不得包含消息、工具输出、凭据、原始日志或文件系统路径。
4. 运行以下验证命令。
5. 在 Pull Request 中说明用户可见变更和 rc.8 兼容性假设。

```bash
npm ci
npm run lint
npm test
npm run validate:package
```

By contributing, you agree that your contribution is licensed under the repository's MIT License.

提交贡献即表示你同意该贡献按本仓库的 MIT 许可证授权。
