# Changelog

All notable changes to this project will be documented in this file. See [standard-version](https://github.com/conventional-changelog/standard-version) for commit guidelines.

## [1.2.0](https://github.com/simeonradivoev/electron-dam/compare/v1.1.1...v1.2.0) (2026-12-20)


### Features

* add filtering to the bundles page ([7f75d3c](https://github.com/simeonradivoev/electron-dam/commit/7f75d3c6406a27a866441943d62662c4e6e255ee))
* add local MCP server so agents can find assets ([f782d2e](https://github.com/simeonradivoev/electron-dam/commit/f782d2e7b15aba08bd209692efd1f040411f1d24))
* add tested migrations that keep existing libraries safe ([2dad217](https://github.com/simeonradivoev/electron-dam/commit/2dad217b2486e2c31543ced571d8fe1fd2c8c4b9))
* find and remove duplicates, and open large libraries faster ([8d7367d](https://github.com/simeonradivoev/electron-dam/commit/8d7367d374223c369fa90c6f6a837e19216e9f7f))
* find sounds in search and tag them without Ollama ([ffa23ec](https://github.com/simeonradivoev/electron-dam/commit/ffa23ec18a7ad9f3f0b40207fd8560bef0fff820))
* import from itch.io and Unity packages, and download archives ([3aea476](https://github.com/simeonradivoev/electron-dam/commit/3aea47618d518119e53adb8c18036bceeca10f0e))
* import owned Fab and Unity Asset Store assets ([0a6b942](https://github.com/simeonradivoev/electron-dam/commit/0a6b942b0901362c6292e07a732b1ab754f93069))
* keep sounds and other files in collections, also through MCP ([30ea72d](https://github.com/simeonradivoev/electron-dam/commit/30ea72dfe34dabe0cc0c4faca2fddbb7f957f90f))
* let agents list folders and limit matches, with shorter responses ([2851a37](https://github.com/simeonradivoev/electron-dam/commit/2851a37f3c62618bcf5e3184f34fa0b49a745690))
* list similar sounds and songs, and find sounds better by description ([f4ebc69](https://github.com/simeonradivoev/electron-dam/commit/f4ebc691cfd05257fc26936a632136a14931ca02))
* preview 3D animations ([4aa2b4a](https://github.com/simeonradivoev/electron-dam/commit/4aa2b4a678cf6b8ad5e640384827e48db9496087))
* search sounds by what they sound like ([4aeb913](https://github.com/simeonradivoev/electron-dam/commit/4aeb9131e3fee57dd92d55368dbae7322ef06334))
* show processed sounds and what sound search hears in them ([9ba733e](https://github.com/simeonradivoev/electron-dam/commit/9ba733e284080c0048d34cdb992643edf7439d9d))
* show similar sounds as tiles, drag files into other apps, and select all near-identical sounds ([43ac4c8](https://github.com/simeonradivoev/electron-dam/commit/43ac4c81bf2bc572d2c3abcf95417ab389a6f799))


### Bug Fixes

* feed the audio tagger correct samples ([c1931db](https://github.com/simeonradivoev/electron-dam/commit/c1931dba17122f5b8f4ba46ef9c3f4ef47416386))
* fix bundle export, thumbnail cache and project path handling ([0884290](https://github.com/simeonradivoev/electron-dam/commit/088429010d628ceec9bd7f84764c65f670de8ee6))
* keep the order, scroll position and selection of the explorer tree ([c931fe5](https://github.com/simeonradivoev/electron-dam/commit/c931fe5c6ee72182195fb92309493cfceca1e293))
* reuse the search index between launches and show what is being loaded ([fd3ca35](https://github.com/simeonradivoev/electron-dam/commit/fd3ca353032dad00c30620b886eabf566c4b5562))
* save audio previews in projects without thumbnails ([913db78](https://github.com/simeonradivoev/electron-dam/commit/913db78e509a4d07d9287a8cd172df2824cd7519))
* search crashing in untagged projects and missing parts of names ([ea16a40](https://github.com/simeonradivoev/electron-dam/commit/ea16a40d52959cf49e2ac5fe18d2c7a6de094259))
* update only the assets that changed in the saved search index ([19f343c](https://github.com/simeonradivoev/electron-dam/commit/19f343caf73fdcbfa14fc27acf6b2af86bc9336d))

### [1.1.1](https://github.com/simeonradivoev/electron-dam/compare/v1.1.0...v1.1.1) (2026-05-19)


### Bug Fixes

* Fixed preview for archive files in sub-paths ([a24d0d5](https://github.com/simeonradivoev/electron-dam/commit/a24d0d5e46472a8573ab5f9e9c9f670c6de824d6)), closes [#9](https://github.com/simeonradivoev/electron-dam/issues/9)
* replaced missing uuid method ([deb6e0b](https://github.com/simeonradivoev/electron-dam/commit/deb6e0bf02b29c1ad6848f7d793d14af5e9e89f0)), closes [#10](https://github.com/simeonradivoev/electron-dam/issues/10)

## [1.1.0](https://github.com/simeonradivoev/electron-dam/compare/v1.0.7...v1.1.0) (2026-01-21)


### Features

* Added support for video files ([b4b6fbc](https://github.com/simeonradivoev/electron-dam/commit/b4b6fbcb73a2d9b5b6283f5485e7de52f785ccf5))
* Implemented importing of bundles from sources like Humble Bundle ([44f19b8](https://github.com/simeonradivoev/electron-dam/commit/44f19b843f9e5a61b5ad51f8551914ca8a681f96))
* Implemented logins and bundle importers (only Humble Bundles for now) ([6718758](https://github.com/simeonradivoev/electron-dam/commit/6718758ddfa78f67ce6340de158d5c957e4b7258))
* moved to threepipe for 3D viewer ([c5fcb7a](https://github.com/simeonradivoev/electron-dam/commit/c5fcb7ab3d0d65a706ebcf12782ce6e82b1a11a2))


### Bug Fixes

* Fixed empty query not allowing for search ([6d66a86](https://github.com/simeonradivoev/electron-dam/commit/6d66a860bcbc64bc8d970b6a4ea1ab35f57aa0c7))
* Fixed update notification ([a3d8921](https://github.com/simeonradivoev/electron-dam/commit/a3d89218f07b586edd90c4175b713481d90abbdf))

### [1.0.7](https://github.com/simeonradivoev/electron-dam/compare/v1.0.6...v1.0.7) (2026-01-14)


### Bug Fixes

* moved to conventional-changelog-reader-action ([1a431cd](https://github.com/simeonradivoev/electron-dam/commit/1a431cd3dd0f762ddbcb0838af71d773a52ce69f))

### [1.0.6](https://github.com/simeonradivoev/electron-dam/compare/v1.0.5...v1.0.6) (2026-01-14)


### Bug Fixes

* fixed npx step with npm ([2dc3ca8](https://github.com/simeonradivoev/electron-dam/commit/2dc3ca88cafb433593b522e2d902f7cd12d99479))

### [1.0.5](https://github.com/simeonradivoev/electron-dam/compare/v1.0.4...v1.0.5) (2026-01-14)


### Bug Fixes

* moved build action to shell ([65f31c7](https://github.com/simeonradivoev/electron-dam/commit/65f31c7a77dc109675448a2dcef1c7dba940e956))

### [1.0.4](https://github.com/simeonradivoev/electron-dam/compare/v1.0.3...v1.0.4) (2026-01-14)


### Bug Fixes

* Fixed the build action yet again ([da1f047](https://github.com/simeonradivoev/electron-dam/commit/da1f047d5afc56b3209b261464d09b4ace7f2764))

### [1.0.3](https://github.com/simeonradivoev/electron-dam/compare/v1.0.1...v1.0.3) (2026-01-14)


### Bug Fixes

* fixed build step brackets ([de64313](https://github.com/simeonradivoev/electron-dam/commit/de64313d1c843f6b0d96f9a5acb16017924341ce))
* Made sure auto update works and added changelog generation to Github actions ([c8ba2be](https://github.com/simeonradivoev/electron-dam/commit/c8ba2be1b6d8efaf23f6d758a93c3b02dfa92dea))

### [1.0.2](https://github.com/simeonradivoev/electron-dam/compare/v1.0.1...v1.0.2) (2026-01-13)


### Bug Fixes

* Made sure auto update works and added changelog generation to Github actions ([c8ba2be](https://github.com/simeonradivoev/electron-dam/commit/c8ba2be1b6d8efaf23f6d758a93c3b02dfa92dea))

### [1.0.1](https://github.com/simeonradivoev/electron-dam/compare/v1.0.0...v1.0.1) (2026-01-13)


### Bug Fixes

* made github actions build trigger only on tags ([94a93b0](https://github.com/simeonradivoev/electron-dam/commit/94a93b0c863657a71ae1b4464556e8ae770de9e0))

## 1.0.0 (2026-01-13)


### ⚠ BREAKING CHANGES

* **bundles:** convertBundleToLocal now throws errors instead of returning false

### Features

* added more automation ([393c479](https://github.com/simeonradivoev/electron-dam/commit/393c479229b79157714fedb2cc757c5c2bcb28c3))
* added search index caching ([1d0e9f3](https://github.com/simeonradivoev/electron-dam/commit/1d0e9f3121de35565cf54f86863553201cd07c53))
* **bundles:** add drag-and-drop move with toaster notifications ([e05c4fb](https://github.com/simeonradivoev/electron-dam/commit/e05c4fb4c8f7af409169bf4fe47c384aa79a32d1))
* First steps of a massive overhaul ([1b7d614](https://github.com/simeonradivoev/electron-dam/commit/1b7d614e97599790cb0a087d5fc105e5cf5a769f))
* Implement task management system with UI integration ([927ac75](https://github.com/simeonradivoev/electron-dam/commit/927ac75d090a533edb59c4ea59a04375d4e4de4e))
* Implemented general settings ([5c03717](https://github.com/simeonradivoev/electron-dam/commit/5c0371752f71a6c7721a89eacaadcec39c7e1b8a))
* Implemented migrations and fixed some metadata generation ([1465d7a](https://github.com/simeonradivoev/electron-dam/commit/1465d7af8b9a236e8f4143f392e5c953db0c220f))
* Updated dependencies ([8e3b7f5](https://github.com/simeonradivoev/electron-dam/commit/8e3b7f5957c8758eca36ca676a0bfb418fdfec2e))


### Bug Fixes

* declared assimpjs as module ([c49dc84](https://github.com/simeonradivoev/electron-dam/commit/c49dc8400fa27ec3f700eeaa4f25b99c1f44ea0e))
* Encoding URL to handle spaces correctly ([effd4d9](https://github.com/simeonradivoev/electron-dam/commit/effd4d95a12ba94f92dd454b086b65769a125661))
* Fixed a bunch of lint issues and moved audio-decode package to app package config ([94583ce](https://github.com/simeonradivoev/electron-dam/commit/94583ce97dc5d9054be65aa61547967497c8df06))
* fixed dark theme inconsistencies and made search use navigation ([be3e890](https://github.com/simeonradivoev/electron-dam/commit/be3e890652b88719bcbb277a2a4411dcc2c9cb28))
* Fixed model importing ([2721e7f](https://github.com/simeonradivoev/electron-dam/commit/2721e7f2a446058f263817f08a37b9c4dafdb1c1))
* fixed navigation events ([5b984c3](https://github.com/simeonradivoev/electron-dam/commit/5b984c3e8ba4825026aeb379a4ac846863039f1b))
* Fixed problem with asset loader ([f7eb311](https://github.com/simeonradivoev/electron-dam/commit/f7eb311193693460a0abe2c139d26f1f9a5271df))
* fixed some dark mode issues ([e6692bf](https://github.com/simeonradivoev/electron-dam/commit/e6692bfae9eeee0c73ce3d2747333bc2b67ae9cf))
* Fixed some type issues and added LFS to actions ([4ccca8d](https://github.com/simeonradivoev/electron-dam/commit/4ccca8d8d7e5c48d228e72fcfafd3129e3f81ae2))

## [1.0.0-alpha]

### Added

- **Headless Tree**: Implemented headless tree for better performance of large libraries
- **Virtualized Lists**: Made most grids and lists virtualized to improve performance by a large margin
- **Orama**: Implemented dedicated asset searching with semantic support
- **Semantic Generation**: Added ollama support as well as transformers.js for AI generating semantic descriptions and tags.
- **More Feedback** Added more feedback on tasks and errors
- **Move to... Context Menu**: Added context menu option to move bundles to a selected directory
- **Background Task Manager**: Implemented a system to manage and track long-running background tasks
- **Tasks Tab**: Added a new sidebar tab to view and manage active background tasks
- **Compressed Support**: Added initial support for zip files and importing their contents
- **Improved Thumbnail Caching**: Added caching support for thumbnails
- **Improved UI**: Improved some aspects of the UI
- **Semantic Import**: Added support for AI extraction of details from webpage description that is missing open metadata
- **State Saving**: Added lots of users state saving, so they get back right to what they were doing before

### Changed

- **New Metadata**: Moved to file based metadata for more reliable storage and migration support.

## [0.1.0] - 2025-03-07

### Added

- Audio player has more functionality and polish
- Double clicking an audio file should auto play it
- Folders now show grid preview of their contents
- Scrolling to selected files should work better
- Bundle preview should now remember its scroll position
- Added a basic home screen

### Changed

- Virtual bundles now have a rounded thumbnail


### Fixed

- Changing the project directory should not crash the app
- Breadcrumb navigation should now select and navigate to folders


## [0.0.1] - 2023-10-25

### Added

- Initial Release
