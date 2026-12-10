# Isolated RTC audit tests

## 2026-12-10 Forced-upgrade resource preservation rehearsal

Owner Codex integration. QA branch `codex/qa-flat-server-20261209`, test commit
`3feb8f67569d2f0808228dab8b4830204774266f`. The historical-room fixture imports
original room, periodic and whiteboard identifiers. It includes one series
requiring the known legacy profile mapping and one with an existing binding.
The original Agora recording channel and object reference remain on their record.

On an isolated native MySQL 8.0 instance,
`python3 scripts/migration/rehearse-historical-room-slice.py` passed 14
assertions in two rounds, plus refusal to replace a pinned profile with the
new default and refusal to migrate an orphan recording. After the attempted
profile change, both historical binding chains still matched the originals.

The approved cutover requires a forced app upgrade and a new sign-in session
for every user. Keep stable user and room identities and original resource
bindings. Verify the new stack rejects old signed login tickets and accepts
the new ones in both auth services before cutover. Real accounts, real media
objects, historical replay policy migration and QA deployment remain pending.
This change only adds synthetic evidence. Reverting it affects the test
fixture only. The old service, production configuration and formal main
remain untouched. Next run the checks against an approved sanitized snapshot.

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

## 2026-12-09 Historical room migration rehearsal

Owner Codex, Flat Server module. The [synthetic rehearsal](https://github.com/netless-io/flat-server/commit/6c96efc1d7e657b04a2266c50821f277c20a6e1c) was pushed and verified on `codex/qa-flat-server-20261209`. [Branch comparison](https://github.com/netless-io/flat-server/compare/feature/rtc-business-control-plane...codex/qa-flat-server-20261209). The PR, main merge and deployment are pending. This stage adds a QA runner and runbook, with no changes to the production migration scripts or compatibility rules.

| Check | Result | Evidence |
| --- | --- | --- |
| `python3 scripts/migration/rehearse-historical-room-slice.py` | PASS | MySQL 8.0.46, fresh temporary database and private Unix socket. Six checks passed on each of two migration passes. Covered before-window and boundary rooms, an overlapping room, a template older than its retained instance, user relations, tombstones and original recording references. An orphan recording was rejected by the existing profile migration. |
| Flat history evidence | PASS | The retained participant received one `legacy_room_user_backfill` session across retries. The removed participant, outsider and deleted room produced no history session. |
| Actual legacy schema import, incremental capture, Billing replay authorization and media playback | NOT_RUN | Requires the approved sanitized source sample, the selected export window and historical mapping, plus the integrated QA stack. |

The fixture treats the sample window as a half-open UTC interval and tests a class spanning its lower bound. Future appointments are represented outside that sample history slice. The real selection and the handling of future bookings require confirmation from the source operator. Rehearsal writes are confined to the temporary MySQL database, which is removed after the process exits. The original candidate and source database remain read-only during the rehearsal. An approved snapshot and source-to-target manifest are required before any isolated rehearsal with actual exported records.

Next, obtain the masked schema and rows plus approved historical references. Use the matching Flat Server and Billing QA builds to verify allowed and denied replay requests and compare imported records against the source manifest. The legacy blacklist and join-rate policies are still awaiting confirmation.
