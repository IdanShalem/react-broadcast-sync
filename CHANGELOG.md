## [2.9.2](https://github.com/IdanShalem/react-broadcast-sync/compare/v2.9.1...v2.9.2) (2026-12-28)


### Bug Fixes

* avoid tearing down BroadcastChannel on runtime option changes ([#95](https://github.com/IdanShalem/react-broadcast-sync/issues/95)) ([fd4228d](https://github.com/IdanShalem/react-broadcast-sync/commit/fd4228db6e9c4af22bc6e7c3ca5c79a522f02d0b))
* drop dead channel in manual mode and reset recovery attempts on reconnect ([#94](https://github.com/IdanShalem/react-broadcast-sync/issues/94)) ([1cf0ad2](https://github.com/IdanShalem/react-broadcast-sync/commit/1cf0ad27345f3cc0403241c4f9ed29fadadea209))
* emit .cjs bundle, order exports.types first, and guard process access ([#97](https://github.com/IdanShalem/react-broadcast-sync/issues/97)) ([eba08e7](https://github.com/IdanShalem/react-broadcast-sync/commit/eba08e7fb5c02f86749491911f4a633b31edb167))
* remove sticky batching error state after send failures ([#93](https://github.com/IdanShalem/react-broadcast-sync/issues/93)) ([d24ad4a](https://github.com/IdanShalem/react-broadcast-sync/commit/d24ad4a8922ba90d9e1fa2b33108bac267fdd11a))
* restart tab presence session on bfcache pageshow ([#98](https://github.com/IdanShalem/react-broadcast-sync/issues/98)) ([cf4ca22](https://github.com/IdanShalem/react-broadcast-sync/commit/cf4ca22a4c0cd31c696fbc31f267ce1bab67d278))
* skip idle cleanup re-renders and support dynamic cleanupDebounceMs ([#96](https://github.com/IdanShalem/react-broadcast-sync/issues/96)) ([a1cd6a7](https://github.com/IdanShalem/react-broadcast-sync/commit/a1cd6a7a31ae7c4776af9fa2d8a84174199d5140))

## [2.9.1](https://github.com/IdanShalem/react-broadcast-sync/compare/v2.9.0...v2.9.1) (2026-12-23)


### Bug Fixes

* measure history response caps in UTF-8 bytes, not UTF-16 length ([822edcd](https://github.com/IdanShalem/react-broadcast-sync/commit/822edcdb67d10a401e034f1dffaa277c48e363af))

# [2.9.0](https://github.com/IdanShalem/react-broadcast-sync/compare/v2.8.0...v2.9.0) (2026-12-08)


### Features

* opt-in delivery acknowledgement (ACK/retry queue) ([#85](https://github.com/IdanShalem/react-broadcast-sync/issues/85)) ([f2608bc](https://github.com/IdanShalem/react-broadcast-sync/commit/f2608bca96ca76ad51ae860078a9d12c7394b45f))

# [2.8.0](https://github.com/IdanShalem/react-broadcast-sync/compare/v2.7.0...v2.8.0) (2026-12-01)


### Features

* add useTabPresence hook for live tab presence ([#84](https://github.com/IdanShalem/react-broadcast-sync/issues/84)) ([440f396](https://github.com/IdanShalem/react-broadcast-sync/commit/440f396d1fe862415e5fed262c56c1d342ca6d55)), closes [#72](https://github.com/IdanShalem/react-broadcast-sync/issues/72)

# [2.7.0](https://github.com/IdanShalem/react-broadcast-sync/compare/v2.6.0...v2.7.0) (2026-11-18)


### Features

* add promise-returning sendMessage that resolves on channel handoff ([#82](https://github.com/IdanShalem/react-broadcast-sync/issues/82)) ([00611aa](https://github.com/IdanShalem/react-broadcast-sync/commit/00611aa876c9133ac75df6bb2c9dda8ef14418e6)), closes [#71](https://github.com/IdanShalem/react-broadcast-sync/issues/71)

# [2.6.0](https://github.com/IdanShalem/react-broadcast-sync/compare/v2.5.1...v2.6.0) (2026-11-16)


### Features

* recover and resync useSyncedState after a provable channel close ([#81](https://github.com/IdanShalem/react-broadcast-sync/issues/81)) ([9994ae3](https://github.com/IdanShalem/react-broadcast-sync/commit/9994ae361d84b19502617ad4093443b49020164e)), closes [#73](https://github.com/IdanShalem/react-broadcast-sync/issues/73)

## [2.5.1](https://github.com/IdanShalem/react-broadcast-sync/compare/v2.5.0...v2.5.1) (2026-11-14)


### Bug Fixes

* match every filter in clearReceivedMessages and keep filtered clears replay-safe ([#80](https://github.com/IdanShalem/react-broadcast-sync/issues/80)) ([d7a1206](https://github.com/IdanShalem/react-broadcast-sync/commit/d7a12067f82d70adfcca131bb70cb887801d512f))

# [2.5.0](https://github.com/IdanShalem/react-broadcast-sync/compare/v2.4.0...v2.5.0) (2026-10-30)


### Features

* opt-in typed channels via per-channel message map generics ([#75](https://github.com/IdanShalem/react-broadcast-sync/issues/75)) ([dc43f10](https://github.com/IdanShalem/react-broadcast-sync/commit/dc43f109fcf1207ec7a8cbee159cf1ee5804b1eb)), closes [#70](https://github.com/IdanShalem/react-broadcast-sync/issues/70)

# [2.4.0](https://github.com/IdanShalem/react-broadcast-sync/compare/v2.3.0...v2.4.0) (2026-10-21)


### Features

* explicit reconnect() + automatic recovery on provable channel closure ([#69](https://github.com/IdanShalem/react-broadcast-sync/issues/69)) ([e98fa84](https://github.com/IdanShalem/react-broadcast-sync/commit/e98fa84abab1ec808bc6bfaeea7bdada651214f5)), closes [#2](https://github.com/IdanShalem/react-broadcast-sync/issues/2)

# [2.3.0](https://github.com/IdanShalem/react-broadcast-sync/compare/v2.2.0...v2.3.0) (2026-10-16)


### Features

* requestHistory() - bounded display-only history replay for new tabs ([#67](https://github.com/IdanShalem/react-broadcast-sync/issues/67)) ([b80cbe3](https://github.com/IdanShalem/react-broadcast-sync/commit/b80cbe3c26b641eb210e755d0b3142971d5f8081)), closes [#11](https://github.com/IdanShalem/react-broadcast-sync/issues/11)

# [2.2.0](https://github.com/IdanShalem/react-broadcast-sync/compare/v2.1.6...v2.2.0) (2026-10-12)


### Features

* add versioned current-state hook with React 16.8 compatibility ([3088643](https://github.com/IdanShalem/react-broadcast-sync/commit/308864387cdeafc5b3fa34e16c71b1085da65de7))

## [2.1.6](https://github.com/IdanShalem/react-broadcast-sync/compare/v2.1.5...v2.1.6) (2026-10-11)


### Bug Fixes

* recover ping state when sending fails ([#57](https://github.com/IdanShalem/react-broadcast-sync/issues/57)) ([f0a5524](https://github.com/IdanShalem/react-broadcast-sync/commit/f0a552460cd7c434e9b17a56e2685b50b3b5945c))

## [2.1.5](https://github.com/IdanShalem/react-broadcast-sync/compare/v2.1.4...v2.1.5) (2026-10-10)


### Bug Fixes

* flush queued messages before closing their channel ([#54](https://github.com/IdanShalem/react-broadcast-sync/issues/54)) ([aa0dca1](https://github.com/IdanShalem/react-broadcast-sync/commit/aa0dca1319b531acbf7e509feadac59e70fa851e))

## [2.1.4](https://github.com/IdanShalem/react-broadcast-sync/compare/v2.1.3...v2.1.4) (2026-10-10)


### Bug Fixes

* support Unicode channel names and namespaces ([#51](https://github.com/IdanShalem/react-broadcast-sync/issues/51)) ([545b7ee](https://github.com/IdanShalem/react-broadcast-sync/commit/545b7eeb9f15ab0d94013f9d2bb27b8c1b2e34fd))

## [2.1.3](https://github.com/IdanShalem/react-broadcast-sync/compare/v2.1.2...v2.1.3) (2026-10-08)


### Bug Fixes

* remove library telemetry; add docs and demo analytics ([#46](https://github.com/IdanShalem/react-broadcast-sync/issues/46)) ([4ac9fde](https://github.com/IdanShalem/react-broadcast-sync/commit/4ac9fde548cd082209a1ce2428123f1f9b0e3f6e))

## [2.1.2](https://github.com/IdanShalem/react-broadcast-sync/compare/v2.1.1...v2.1.2) (2026-10-06)


### Bug Fixes

* support non-Latin-1 source names in message ID generation ([a65e434](https://github.com/IdanShalem/react-broadcast-sync/commit/a65e434c4449e1955e82b5b56dfb4bcebafae16d))

## [2.1.1](https://github.com/IdanShalem/react-broadcast-sync/compare/v2.1.0...v2.1.1) (2026-10-04)


### Bug Fixes

* complete late-tab counter recipe and explain consistency limits ([e67486e](https://github.com/IdanShalem/react-broadcast-sync/commit/e67486eee7b2a0740d2046c7568053792f90f633))

# [2.1.0](https://github.com/IdanShalem/react-broadcast-sync/compare/v2.0.0...v2.1.0) (2026-10-03)


### Features

* add consumer agent skill and ship it in the package ([ef0d8c3](https://github.com/IdanShalem/react-broadcast-sync/commit/ef0d8c38ea135ae54ec3870e01540d13b5abe0b5))

# [2.0.0](https://github.com/IdanShalem/react-broadcast-sync/compare/v1.11.2...v2.0.0) (2026-10-01)


* fix!: make usage telemetry opt-in by default ([2ef905f](https://github.com/IdanShalem/react-broadcast-sync/commit/2ef905fbff326f527fea087d49d0fcf08700d6fb))


### BREAKING CHANGES

* usage telemetry is now off by default. Pass
`telemetry: true` on the hook or provider to opt in.

## [1.11.2](https://github.com/IdanShalem/react-broadcast-sync/compare/v1.11.1...v1.11.2) (2026-09-24)


### Bug Fixes

* **release:** keep the Mixpanel token in the published bundle ([af3b268](https://github.com/IdanShalem/react-broadcast-sync/commit/af3b268c703f79f1c378d3842b7fd4970bf134e2))

## [1.11.1](https://github.com/IdanShalem/react-broadcast-sync/compare/v1.11.0...v1.11.1) (2026-03-23)


### Bug Fixes

* **telemetry:** use EU Mixpanel endpoint (api-eu.mixpanel.com) ([4ad999d](https://github.com/IdanShalem/react-broadcast-sync/commit/4ad999dae4de01079eb8f7ccc250b6318b64fea4))

# [1.11.0](https://github.com/IdanShalem/react-broadcast-sync/compare/v1.10.0...v1.11.0) (2026-03-23)


### Features

* **telemetry:** make telemetry opt-out with full legal disclosure ([2d755c0](https://github.com/IdanShalem/react-broadcast-sync/commit/2d755c094ce996b8dab51365923dde79fad4606f))

# [1.10.0](https://github.com/IdanShalem/react-broadcast-sync/compare/v1.9.0...v1.10.0) (2026-03-23)


### Features

* **telemetry:** add anonymous usage analytics via Mixpanel ([532ffb2](https://github.com/IdanShalem/react-broadcast-sync/commit/532ffb2446608751d2c229dfd2f9d874f408a66e))

# [1.9.0](https://github.com/IdanShalem/react-broadcast-sync/compare/v1.8.0...v1.9.0) (2026-03-09)


### Features

* **provider:** add options prop to BroadcastProvider ([98fdbd4](https://github.com/IdanShalem/react-broadcast-sync/commit/98fdbd4623a892a88db8d3f2027fbd972bd37932))

# [1.8.0](https://github.com/IdanShalem/react-broadcast-sync/compare/v1.7.1...v1.8.0) (2026-02-23)


### Features

* added onMessage callbacks support ([8885993](https://github.com/IdanShalem/react-broadcast-sync/commit/88859936d8c22058cf180c2a365511fa24820846))

## [1.7.1](https://github.com/IdanShalem/react-broadcast-sync/compare/v1.7.0...v1.7.1) (2026-02-23)


### Bug Fixes

* add files field to exclude demo and src from npm publish ([60fec48](https://github.com/IdanShalem/react-broadcast-sync/commit/60fec48cff299d9cb3cca3f7c97f6fbbc9789bb3))

# [1.7.0](https://github.com/IdanShalem/react-broadcast-sync/compare/v1.6.0...v1.7.0) (2026-02-23)


### Features

* add on message with per-type ([f61219d](https://github.com/IdanShalem/react-broadcast-sync/commit/f61219d2eacdc2c68462234176da5a7e73386882))
* add onMessage callbacks with per-type handler map ([06cc19f](https://github.com/IdanShalem/react-broadcast-sync/commit/06cc19fe2eedde60c3ef80be597eda35ec034717))

# [1.6.0](https://github.com/IdanShalem/react-broadcast-sync/compare/v1.5.1...v1.6.0) (2025-09-03)


### Features

* improve error messaging for debug mode ([3a1016f](https://github.com/IdanShalem/react-broadcast-sync/commit/3a1016f45244f412eaa96d8ca8310b5ca72cd73a))

## [1.5.1](https://github.com/IdanShalem/react-broadcast-sync/compare/v1.5.0...v1.5.1) (2025-07-03)


### Bug Fixes

* added readme for batching ([568a52c](https://github.com/IdanShalem/react-broadcast-sync/commit/568a52c4d23443a1e4c2a0c2ab10a6c618c68529))

# [1.5.0](https://github.com/IdanShalem/react-broadcast-sync/compare/v1.4.0...v1.5.0) (2025-07-03)


### Features

* batch messages with delay ([6dde9fa](https://github.com/IdanShalem/react-broadcast-sync/commit/6dde9fa441e2f5fc4745c00fdbabdf48f697d58b))

# [1.4.0](https://github.com/IdanShalem/react-broadcast-sync/compare/v1.3.0...v1.4.0) (2025-06-29)


### Features

* ping for other sources ([794631a](https://github.com/IdanShalem/react-broadcast-sync/commit/794631ae118da61dd888b18ca3d960ae4869498d))

# [1.3.0](https://github.com/IdanShalem/react-broadcast-sync/compare/v1.2.1...v1.3.0) (2025-06-16)


### Features

* added getLatestMessage and closeChannel methods ([2ca0c32](https://github.com/IdanShalem/react-broadcast-sync/commit/2ca0c320c6558fd4205a8965d364d49c07609e97))

## [1.2.1](https://github.com/IdanShalem/react-broadcast-sync/compare/v1.2.0...v1.2.1) (2025-06-11)


### Bug Fixes

* added unit testing for same tab scenarios ([5e3df1d](https://github.com/IdanShalem/react-broadcast-sync/commit/5e3df1deab456565a09f0dfda84b21b526f157ba))

# [1.2.0](https://github.com/IdanShalem/react-broadcast-sync/compare/v1.1.4...v1.2.0) (2025-06-08)


### Features

* clearReceivedMessages and clearSentMessages improved logic ([92916d8](https://github.com/IdanShalem/react-broadcast-sync/commit/92916d80f3a79cadb2f34c11f3f9759f6d74f8b2))

## [1.1.4](https://github.com/IdanShalem/react-broadcast-sync/compare/v1.1.3...v1.1.4) (2025-06-03)


### Bug Fixes

* removed icon ([3488a8d](https://github.com/IdanShalem/react-broadcast-sync/commit/3488a8d9526e5561f5ffdd14dfcce5ebb20c6838))

## [1.1.3](https://github.com/IdanShalem/react-broadcast-sync/compare/v1.1.2...v1.1.3) (2025-06-03)


### Bug Fixes

* updated readme ([621d73b](https://github.com/IdanShalem/react-broadcast-sync/commit/621d73bc93c0b5538faf158e97a06696a8ad1f0e))

## [1.1.2](https://github.com/IdanShalem/react-broadcast-sync/compare/v1.1.1...v1.1.2) (2025-06-03)


### Bug Fixes

* added demo gif presentation ([23781aa](https://github.com/IdanShalem/react-broadcast-sync/commit/23781aa4b61ab30ae9c37fd2b017446bc9cf039e))

## [1.1.1](https://github.com/IdanShalem/react-broadcast-sync/compare/v1.1.0...v1.1.1) (2025-06-03)


### Bug Fixes

* fixed sync problem in counter demo app ([481bda7](https://github.com/IdanShalem/react-broadcast-sync/commit/481bda79f55b3b902861877d4446bc4adaa76941))

# [1.1.0](https://github.com/IdanShalem/react-broadcast-sync/compare/v1.0.0...v1.1.0) (2025-06-03)


### Features

* added demo app deployment ([755bee2](https://github.com/IdanShalem/react-broadcast-sync/commit/755bee2c11bafcaa0653917bae8e288500f6dec6))

# 1.0.0 (2025-05-30)


### Bug Fixes

* update favicon path and remove duplicate link ([c6bb7d8](https://github.com/IdanShalem/react-broadcast-sync/commit/c6bb7d85f09e36eb2e3c5da71485c247bd29ba37))
* updated readme and fixed ci ([56d76d0](https://github.com/IdanShalem/react-broadcast-sync/commit/56d76d0ee342cce9e29968e9fb8b0fe9ee8b89fd))


### Features

* demo app ([0717637](https://github.com/IdanShalem/react-broadcast-sync/commit/07176372544f2c29ad184d8107fc176881397e5b))
* fix ci flow ([3dfd575](https://github.com/IdanShalem/react-broadcast-sync/commit/3dfd575db288b2f1923859ccc2acc3d52de4c70c))
