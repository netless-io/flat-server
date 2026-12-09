# Agora录制保留频道名快照

代码走查发现：显式provider迁移/频道轮换会修改RTC频道名，但旧回放使用业务roomUUID拼接文件名。这与Agora按cname生成文件名的行为不一致。

新增 room_records.recording_channel_name（默认空字符串），在start时保存实际cname，info查询返回给内部解析器。上传目录仍使用业务roomUUID，文件名使用该段频道快照；不依赖房间当前频道。空值旧记录保留原roomUUID文件名规则。

验证：新增测试在旧代码失败，修复后通过；隔离配置下35项迁移/回放测试、类型检查及ESLint通过。本地MySQL新增字段迁移连续执行两次成功；查询发现当前本地没有缺少快照的旧迁移录像。

部署前需执行 scripts/migration/2026-09-12_recording-channel-snapshot/migration.sql。本地启动脚本自动执行。其他环境若已经产生过迁移/轮换后的旧录像，应根据可信迁移记录补齐频道快照；不能把房间当前频道批量写入所有历史记录。
