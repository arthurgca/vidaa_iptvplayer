# Changelog

All notable changes to this project are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

`package.json` holds the version. Bump it with `npm version patch|minor|major`,
which also creates the git commit and tag. Add the release section here first,
so the tagged commit already carries its notes.

## [Unreleased]

### Added

- On first use in a VIDAA TV browser, the app offers to install itself in the TV's app list, so it opens from the Apps menu; **Settings → General → TV app** installs it later. Browsers without VIDAA's launcher bridges are unaffected. Each check and attempt shows a step-by-step log on screen and is kept on the server at `/api/install-log`.
- XMLTV guides may be gzip-compressed (`.xml.gz`); the server detects them from their content.
- Playback goes through a pass-through proxy: provider credentials and hosts stay on the server, seeking uses `Range`/`206`, HLS manifests are rewritten to opaque same-origin URIs, and the provider connection closes as soon as the TV leaves a stream.
- In Auto live format, a channel that fails before it starts playing is retried once in the other format (MPEG-TS ↔ HLS).
- Error and end-of-playback choices are reachable with the remote (Left/Right, then OK).
- Channel up/down works for live channels opened from Home, Favorites, or Recent.
- `npm run check:css` and `npm run bench:scale` verify Chromium 69 CSS compatibility and large-catalog performance.
- Live TV, movies, and series have remote-accessible Previous/Next catalog pages with result ranges. Filters reset pagination, and returning from playback or details restores the catalog page and focused item.
- The player now offers persistent Auto, 16:9, 4:3, Zoom, and Stretch aspect-ratio modes, selectable from the overlay or TV remote.
- Movie and episode detail screens offer resume and start-over actions. Series show watched episodes and a continuation shortcut.
- Series playback supports automatic continuation across seasons, a next-episode action, and a persistent per-device autoplay toggle.
- A remote-controlled playback options panel selects available native or HLS audio languages and subtitles.
- Live TV now opens a paged, searchable TV guide with three-hour windows, programme descriptions, and provider/XMLTV schedule data.
- Favorites can be reordered or removed, and individual recently watched entries can be removed.

### Changed

- Large provider catalogs and XMLTV files are streamed and indexed in time slices; the server keeps answering while they load, and memory stays bounded (see `npm run bench:scale`).
- API responses and hashed assets are gzip-compressed; hashed assets are cached for a year as immutable. A Content-Security-Policy restricts the UI to this server and the TV's own local services (VIDAA's bridges call `localhost`); violations are recorded in `/api/install-log`.
- The startup bundle is smaller: language dictionaries, Settings, and the TV guide load on demand.
- Layout no longer uses flexbox `gap` or `aspect-ratio`, which VIDAA's Chromium 69 ignores.
- Long category pickers and episode lists keep a bounded number of focus targets mounted.
- Playback recovers from temporary network failures and stalls with three bounded retries, retaining the VOD position. Progress is also saved on pause and completion.
- Library writes are serialized to keep simultaneous history and favorite updates from colliding on disk.
- Directional navigation now follows the actual positions of controls before
  consulting list indexes, prevents grid row wrapping, and keeps button focus
  registrations stable across rerenders.

### Removed

- Demo Mode (`DEMO_MODE`) and its sample catalog; tests use local provider fixtures instead.
- Unindexed legacy catalog routes (`/api/xtream/live-categories`, `/api/xtream/live-streams`, `/api/xtream/vod`, `/api/xtream/series`, `/api/xtream/streams/live`).

## [1.2.2] - 2026-08-26

### Fixed

- Repeated movies, series, and provider categories now keep distinct card and
  focus identities, so every visible occurrence remains selectable.

## [1.2.1] - 2026-08-26

### Fixed

- Clearing content now keeps catalogs empty until IPTV data is explicitly
  refreshed or the provider configuration changes.
- Remote-control navigation now uses the on-screen position of controls as a
  fallback, enabling left/right movement through mixed menu layouts such as
  Settings.

## [1.2.0] - 2026-08-26

### Added

- Settings now has separately confirmed actions to clear content information
  while retaining the provider setup, or to clear everything including saved
  provider credentials.

## [1.1.0] - 2026-08-26

### Added

- Project versioning: `package.json` is the single source of truth, the version is
  reported by `/health` and `/api/status`, injected into the web bundle at build
  time, and shown at the bottom of Settings. A TV serving a stale cached bundle is
  called out there as an app/server version mismatch.
- A wall clock on the home screen.

### Changed

- The interface is now resolution independent: every dimension derives from one
  root font size that tracks the viewport, so 853x480, 1280x720 and 1920x1080 all
  render the same proportional layout.
- The viewport meta tag matches the VIDAA web-app guide
  (`width=device-width, height=device-height`).
- A 5% overscan safe area is applied to screens, dialogs, the player overlay and
  the channel browse bar.
- Typography raised to a floor of roughly 18px at 1080p, with a clearer hierarchy.
- Focus is far more obvious: accent ring, offset halo and a lit surface. An active
  list item no longer outranks the focused one.
- Percentage-height panels replaced with flex and grid tracks, so no screen scrolls
  the page and only lists scroll.
- Settings scrolls the form rather than the screen, which keeps the action row
  inside the safe area at 720p and below.
- Cheaper painting: no large-blur shadows, and transitions reduced to a single
  90ms focus transform.

### Removed

- The `max-width: 1100px` and `min-width: 3000px` breakpoints, which existed only
  to patch specific resolutions.

## [1.0.0] - 2026-08-24

### Added

- Xtream Codes provider integration for live channels, movies and series, with a
  demo mode that needs no provider.
- XMLTV electronic programme guide with channel matching, now/next and refresh.
- HLS and MPEG-TS playback with resume, a seekable progress bar and remote media
  keys.
- A channel browse bar in the player showing now and next per channel.
- Favorites and recently watched, stored on the server.
- Explicit D-pad focus navigation covering every screen, including search fields.
- English and Portuguese translations, with a language choice on first run.
- Docker image and hosted deployment for the VIDAA web-app model.

[Unreleased]: https://github.com/arthurgca/vidaa-iptv/compare/v1.1.0...HEAD
[1.1.0]: https://github.com/arthurgca/vidaa-iptv/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/arthurgca/vidaa-iptv/releases/tag/v1.0.0
