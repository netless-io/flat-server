# Isolated RTC audit tests

Run `./node_modules/.bin/ava --config scripts/ava-rtc-audit.config.cjs` from flat-server.

The dedicated AVA configuration preloads synthetic provider configuration before Registry is imported. It does not read local YAML or actual provider credentials. The fixtures contain two Agora revisions sharing an application and one OpenFlat profile, so migration tests exercise both same-application and cross-provider paths.

Result: 34 tests passed across migration, binding integrity, channel fencing, recording-provider separation, playback URLs and readiness. TypeScript checks passed. An earlier invocation used an unsupported CLI require flag; the dedicated config replaces that invocation and ensures the fixtures are actually installed.
