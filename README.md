# DSH Archive Manager / DSH 归档会话管理器

An independently maintained Web plugin for DeepSeek Harness (DSH). It adds **Settings → Archived Sessions** for searching, restoring, exporting, and safely deleting archived sessions.

这是一个独立维护的 DeepSeek Harness（DSH）Web 插件。它在 **设置 → 已归档会话** 中提供搜索、恢复、导出和安全删除功能。

## Requirements / 运行要求

- DSH `0.1.0-rc.8`, Web profile
- Node.js 22 or later / Node.js 22 或更高版本
- Local DSH storage using the standard rc.8 session persistence service / 使用 rc.8 标准会话持久化服务的本地 DSH 存储

## Install / 安装

```bash
dsh plugin --profile web add https://github.com/tempuspatia/dsh-archive-manager.git
```

Restart the Web profile after installation, then open **Settings → Archived Sessions**.

安装后重启 Web profile，然后打开 **设置 → 已归档会话**。

## Use / 使用

- Search by session title, workspace name, workspace ID, or session ID. / 可按会话标题、工作区名称、工作区 ID 或会话 ID 搜索。
- **Restore** returns a session to the normal sidebar without altering its log. / **恢复**会将会话放回普通侧边栏，不会更改会话日志。
- **Export** downloads a ZIP containing only the selected archived sessions and a manifest. / **导出**会下载仅包含选中归档会话及清单的 ZIP。
- **Delete** requires an exact-count confirmation. Deletion is permanent and cannot be undone. / **删除**需要确认精确数量。删除是永久操作，不可撤销。

If DSH cannot safely retire a live session, deletion remains pending and is retried on the next boot. The plugin does not bypass the DSH lifecycle.

如果 DSH 无法安全停用正在运行的会话，删除会保持待处理状态，并在下次启动时重试。插件不会绕过 DSH 生命周期。

## Privacy and safety / 隐私与安全

During ordinary UI use, the browser receives only session ID, title, creation time, workspace ID/name, and archive status; it never receives raw filesystem paths, messages, tool output, credentials, or raw logs. Export is the explicit exception: after you choose a local destination, the selected backend-owned raw logs are streamed directly into that file through the browser without buffering the complete ZIP in memory. All routes are loopback-local and namespaced under `/plugins/dsh-archive-manager/`.

在普通界面操作中，浏览器仅会收到会话 ID、标题、创建时间、工作区 ID/名称和归档状态；它不会收到原始文件系统路径、消息、工具输出、凭据或原始日志。导出是明确的例外：选择本地保存位置后，选中会话由后端持有的原始日志会通过浏览器直接流式写入该文件，不会在内存中缓冲完整 ZIP。所有路由仅在本机使用，并位于 `/plugins/dsh-archive-manager/` 命名空间下。

Export a backup before permanently deleting important sessions. / 永久删除重要会话前，请先导出备份。

## Upgrade / 升级

```bash
dsh plugin --profile web update dsh-archive-manager
```

Restart the Web profile after upgrading. / 升级后请重启 Web profile。

## Uninstall / 卸载

```bash
dsh plugin --profile web remove dsh-archive-manager
```

Uninstalling the plugin does not delete archived sessions or exported ZIP files. / 卸载插件不会删除已归档会话或已导出的 ZIP 文件。

## Development / 开发

```bash
npm ci
npm run lint
npm test
npm run validate:package
```

See [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md). Licensed under the [MIT License](LICENSE).

贡献方式见 [CONTRIBUTING.md](CONTRIBUTING.md)，安全报告方式见 [SECURITY.md](SECURITY.md)。本项目使用 [MIT 许可证](LICENSE)。
