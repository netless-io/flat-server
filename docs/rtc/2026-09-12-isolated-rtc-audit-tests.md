# Isolated RTC audit tests

Run `./node_modules/.bin/ava --config scripts/ava-rtc-audit.config.cjs` from flat-server.

The dedicated AVA configuration preloads synthetic provider configuration before Registry is imported. It does not read local YAML or actual provider credentials. The fixtures contain two Agora revisions sharing an application and one OpenFlat profile, so migration tests exercise both same-application and cross-provider paths.

Result: 34 tests passed across migration, binding integrity, channel fencing, recording-provider separation, playback URLs and readiness. TypeScript checks passed. An earlier invocation used an unsupported CLI require flag; the dedicated config replaces that invocation and ensures the fixtures are actually installed.

## 2026-12-09 Flat Server QA candidate

Owner Codex, Flat Server module. [Published candidate](https://github.com/netless-io/flat-server/commit/462c3f1ac323e70a24bd1795d07c45a60d1f11b7) on `codex/qa-flat-server-20261209` was verified with `git ls-remote`. It starts at remote `feature/rtc-business-control-plane` `83aced3602d8a763b3f74dcaf16b4e3549d52a23` and carries the scoped room, RTC, recording, cloud compatibility and migration source changes from the local candidate `5802be4a06f0ee828e6f91b57603b839127fb98e`. The public QA branch carries the same configuration tree and workflow definitions as its verified remote parent. [Branch comparison](https://github.com/netless-io/flat-server/compare/feature/rtc-business-control-plane...codex/qa-flat-server-20261209). PR, main merge and deployment pending.

Fresh database bootstrap now includes the recorded channel on each room recording. The schema generator preserves the explicit ASCII binary collation used to compare recording resource IDs. The additive recording snapshot migration remains the upgrade path for existing databases. Historical rows with an empty snapshot retain the legacy room ID filename convention. Backfill rotated channels only from verified historical recording facts.

| Check | Result | Environment and evidence |
| --- | --- | --- |
| `./node_modules/.bin/ava --config scripts/ava-rtc-audit.config.cjs` | PASS | 35 tests on Node 22.22.3, synthetic profiles, isolated checkout. |
| `./node_modules/.bin/tsc --noEmit --incremental false --pretty false` | PASS | Same checkout and dependencies. |
| `yarn build` | PASS | Webpack 5.73.0, production bundle compilation. |
| `./node_modules/.bin/ts-node --transpile-only scripts/migration/generate-current-schema.ts \| diff -u scripts/migration/2026-07-29_current-schema/schema.sql -` | PASS | Generated and checked-in schema match. |
| Fresh schema and recording upgrade | PASS | MySQL 8.0.46 with an isolated Unix socket and synthetic rows. The previous empty schema returned an unknown column for `recording_channel_name`. The candidate supports channel snapshot read/write and case-sensitive resource lookup. Applying the additive upgrade twice preserves an existing recording and its empty legacy channel fallback. |
| Full app suite, QA service, production-scale data rehearsal | NOT_RUN | Requires a provisioned QA stack and an approved sanitized snapshot. |

The phone format validator already matches the legacy mainline implementation for the installed library major version. Account-freeze coverage and the choice between the differing legacy join rate policies remain pending. For the data rehearsal, obtain the approved sanitized legacy schema and sample. Record the exact UTC cutoff, retained room/user/recurrence/recording dependencies and source-to-target counts. Exercise initial and incremental sync twice, including repeated events, and keep the source read-only. Validate new and historical replay links and any required historical account mapping before enabling new writes. Preserve the pre-rehearsal snapshot for rollback.

Next, confirm the legacy behavior decisions, prepare the sanitized QA snapshot, and run the integrated join and replay flows against the matching Billing candidate.
