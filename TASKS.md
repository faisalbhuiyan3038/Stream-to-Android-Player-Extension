# TASKS — merging vid-downloader into Stream to Android Player (2.0)

> Started 2026-11-29. Source: the user's own extension at `E:\Programming\vid-downloader` (minified build only). Reformatted reference copy is kept outside the repo; ported functions name their origin (`vid-downloader bg:<line> <name>()`). Engine A = this extension's downloader (first), Engine B = vid-downloader's ffmpeg-wasm (fallback; selectable on the download page, remembered).

## Progress notes
- 2026-11-29/30 Phase 1: root cause of the reported 404 reproduced (unit + Chromium `/expiring-hls/` route: old bundle never produced a file), fixed by time-ordered fetching across tracks + playlist refresh (`refresh`) + master token (`addMissingQuery`, `src/url-query.mjs`) + `src/fetch-robust.mjs` + the gap prompt (`onMissing`). Unit 157/157, Chromium download subset 31/31.
- 2026-11-30 Phase 2: `downloads` permission; `src/save-file.mjs` (`saveBlob`, `downloadSafeName`, `showDownload`), background `onDeterminingFilename` for our own blob downloads, popup **Download** tab with "Ask where to save" (off). `tests/e2e/real-download-check.js`: real profile → file in the download folder, right name, no dialog. Measured: with Chromium's own "Ask where to save each file" preference on, Chromium still asks for extension downloads (vid-downloader makes the same call); the folder option avoids it everywhere.

- 2026-11-30 Phase 3: `detect.js` (classic script, `globalThis.DetectRules`: `classify` = bg:5923 Xd, `sniff` = Fw, `responseMeta`, `normalizeUrl` = F, `extraHeaders` = PS/NS, `hlsEncryption` = Ds, `mpdProtection`). `classifyUrl` asks it first (content type beats the skip list; segments rejected; small direct files dropped, `minFileSizeKB` 200; generic answers sniffed by `sniffAndAdd`/`fetchHead`, 2 at a time, 40 per tab); `<video>` (media) requests keep this extension's rule; bare `.ts` keeps `isSegmentOf`. Extra request headers (x-*, Authorization with "Forward cookies") replayed by the tab and analysis rules. DRM/AES badge, size badge. Frame origins (`sub_frame` requests) for service-worker attribution. Unit 163/163; Chromium full run 85 pass / 5 fail → 3 fixed (2 known website-audio env failures remain); Firefox 17/18 (drag flake).

### Phase 1: Engine A robustness and the 404 fix
- [x] 1.1 **Reproduce the 404 first.**
  - Add test-server routes:
    - `/expiring-hls/`: master, a video playlist and a separate audio playlist. Segment `?exp=` tokens expire N s after the playlist is served.
    - `/flaky-hls/`: segments that return 404 once.
  - Write a Chromium download test and a `downloader.test.mjs` unit test. Both must fail on the current code.
- [x] 1.2 **Interleaved scheduling.** One pool over all jobs' segments, ordered by start time, with init segments first (`src/downloader.mjs`).
- [x] 1.3 **New `src/fetch-robust.mjs`**, ported from vid-downloader's jsfetch (wasm.mjs:807) and `P()` bg:1725.
  - Retries:
    - 408, 425, 429, 5xx and network errors are retried with backoff.
    - `Retry-After` is honoured.
    - 404/410 are retried twice.
  - Timeouts: one per attempt, plus a stall watchdog.
  - Range handling:
    - `Content-Range` is checked on 206 responses.
    - A server that ignores Range gets a slice of the full body.
    - A cut-off body resumes from the byte it stopped at.
  - Credentials: `include`, falling back to `omit` on a TypeError.
  - Basic auth in the URL becomes an `Authorization` header.
  - A shared rate gate pauses on 429/503 and puts the track on a 61 s cooldown (bg:8343). The pause/ramp logic in `src/stream-cache.mjs` is moved here so both use one copy.
- [x] 1.4 **URL refresh on expiry.**
  - A failed ref triggers a re-fetch of its media playlist (`refreshRefs(job)`, built in `src/download.js`).
  - The ref is matched to the new playlist by index or start time and retried. The AES IV keeps its original sequence number.
- [x] 1.5 **Master-token propagation.**
  - On a 4xx, the failed URL is retried with the master URL's query parameters added. This ports `Co` bg:4297 and `dn` bg:438, plus the `sc` host policy table.
  - The same applies in `background.js analyzeStream`.
- [x] 1.6 **Honest partial instead of an abort.**
  - Failed pieces become gaps. The page asks: "N of M pieces failed (≈12 s missing): Save anyway / Retry failed / Try engine B".
  - It also checks that the file's duration is no more than max(2 s, 5 %) short of the expected duration (`Ea`/`jv` bg:7900-7940).
- [~] 1.7 (master-token retry done in `src/stream-cache.mjs`; URL refresh for the players moves to 6.1) **The player cache gets the same changes** (1.3–1.5) in `src/stream-cache.mjs`.
- [ ] 1.8 (moved after 5.1: compare Engine A and Engine B on the same fixtures in one harness; no ffmpeg on this machine) **File-size investigation.**
  - Load vid-downloader unpacked in Playwright Chromium next to this extension.
  - Download the same fixtures (fMP4 HLS, MPEG-TS, separate audio, AES) with both, and compare with ffprobe: streams, bitrates and box overhead.
  - Fix Engine A's cause. Candidates: the variant or audio picked, a duplicated track, transmux overhead, or fragment layout.
  - If the local fixtures show no difference, ask the user for ffprobe output of one pair of files.

### Phase 2: Save without asking (`downloads` permission)
- [x] 2.1 **Save with the `downloads` API.** Add `downloads` to both manifests.
  - The download page saves through `downloads.download({url: blobUrl, filename, saveAs:false, conflictAction:'uniquify'})`.
  - On Chrome, `onDeterminingFilename` forces the name (bg:7359).
  - Fallback is the existing `<a download>`: when the API is missing (Firefox for Android without it) or the call is refused.
- [~] 2.2 (completion tracked: "Show file" / broke-off message; segments are kept until the tab closes so "Save again" keeps working) **Track the save to completion** with `downloads.onChanged` / `search`.
  - Then delete the segments and IndexedDB database at once. This fixes the known issue "segments stay until the tab closes".
  - An interrupted save keeps the data for 10 min with **Save again** (export recovery, bg:7461).
- [x] 2.3 **Setting "Ask where to save"** (default off = never ask), plus the reviewer note in `permission-justification.md`.
  - Known limit: Vivaldi private windows still ask; the folder option stays for that.

### Phase 3: Detection port (generic)
- [x] 3.1 **Classifier `Xd`** (bg:5923) replaces the core of `classifyUrl`.
  - Content type wins over the extension skip list. Today `get.php` served as `application/vnd.apple.mpegurl` is missed.
  - Ported as is: the extension/MIME tables `et`/`Kd`/`jd`, the segment rejection (`Wd`, `Ew`, `kw`, `zd`, `video/mp2t`) and the FB live-DASH rule.
  - Kept from this extension: custom patterns first, the bare-`.ts` + `isSegmentOf` rule, embedded URLs and `isUsableStatus`.
- [x] 3.2 **Content sniffer `Fw`** (bg:5974): fetch 4 KB through `addAnalysisRule`, check text and binary magic, with UTF-16 and cp1252 retries. Rate-limited per tab.
- [x] 3.3 **Response metadata.**
  - Content-Disposition filename, `Content-Range` total, `accept-ranges`.
  - `minFileSizeFilter` setting, default 200 KB, direct files only.
  - `extendDetection` setting.
- [~] 3.4 (normalisation done; POST-body capture/replay belongs to the site handlers it serves (loadvid, codedamn) → Phase 4) **URL normalisation `F()`** (bg:245) for dedup. Plus POST-body capture and replay (`onBeforeRequest` requestBody, `mvd_id`).
- [x] 3.5 **Header capture `PS`/`NS`** (bg:9345): authorization, accept*, sec-fetch-*, sec-ch-ua*, x-*. Replayed by the tab rule, the analysis rule, both engines and the native host.
  - Credentials follow "Forward cookies", relabelled "Forward cookies and login headers".
- [x] 3.6 **DRM and encryption flags at detection.**
  - HLS uses `Ds` (bg:4355); DASH uses `td` with ContentProtection and the UUID table (bg:4662).
  - Shown as a badge. Download explains the refusal for real DRM.
  - Ported for later phases: ClearKey `Xu` (bg:4556), I-frame/EXT-X-MAP gaps noted.
- [x] 3.7 **Requests from service workers and frames.**
  - Port `Bo` (bg:9169) and the frame-origin map `Pt`, filled from `webNavigation.onCommitted`/`getAllFrames`. This adds the `webNavigation` permission, with no new warning beyond `tabs`.
  - Plus the per-tab navigation sequence for stale work.
- [~] 3.8 (size badge for direct files, DRM/AES badge; fps/codec details not added yet) **Labels.**
  - Keep this extension's quality and size labels.
  - From vid-downloader, add only fps, codec and channel details where this extension has none.
  - Don't port its size estimate, which the user found wrong.

### Phase 4: Site handlers, keys, de-obfuscation, inline manifests
- [ ] 4.1 **Inline manifests.**
  - A stream can carry `manifestContent`, stored in `storage.session` by stream id, with relative URIs made absolute (`no` bg:1170).
  - The players and the download page load it as `sap-inline:<id>`: a Shaka scheme plugin and an hls.js playlist loader.
  - Engine B gets it as an inline blob input (libav-entry:286).
- [ ] 4.2 **Content scripts.**
  - Port Telegram (perf observer, MAIN-world probe and 6-worker range download), Meta FB/IG, Bilibili, Vimeo, iQIYI and yasyadong (`crypto.subtle` hook, injected on `webNavigation.onCommitted`).
  - Firefox injects MAIN-world files through web-accessible `<script src>`, as vid-downloader's Telegram script does.
- [ ] 4.3 **Network parsers `xf`** (bg:6719): VK, Vimeo config, Weverse, Bilibili playurl, PikPak, Showroom, iQIYI ×2, Streamate, vidlove, anidap, rou PNG-hidden m3u8, TwitCasting, CNTV. Plus the mp4-proxy unwrap and the Abyss/tokivid iframe extractors.
- [ ] 4.4 **Key endpoints** (codedamn, AV01, Chorki KMS, MuchoHentai, Reely).
  - The site key helpers `Kl`/`zl`/`Vl`/`hs`/`As`/Codedamn are ported, along with page-context key fetch `du`/`Eg` (keys become `data:` key URIs) and ClearKey.
- [ ] 4.5 **HLS rewrite chain `Ns`/`_s`/`Fs`** (bg:4095-4260): amirhoseintrade, shortdizilab, Kinescope, NePu, `enc2:`, TLDVCONF, DPlayer config, Fastplay `x-sp`, doppiocdn MOUFLON, mmcdn live-edge refresh (`xl`), bingebang XOR `.txt`.
- [ ] 4.6 **Segment byte transforms** shared by both engines and the players' loaders:
  - XOR-0xFF TS
  - the PNG wrapper skip
  - Aliyun private VOD (libav-entry:146-396)
  - Suno AES-CTR
- [ ] 4.7 **Engine A honours the new stream data**: custom key/IV, `manifestContent`, transforms and rewrites.

### Phase 5: Engine B (ffmpeg-wasm)
- [ ] 5.1 **Vendor and run the wasm.**
  - Vendor `libav-mvd.mjs`, `libav-6.8.8.0-mvd.wasm.{mjs,wasm}` into `vendor/libav-mvd/`, listed in `EXTENSION_FILES`, stage `FILES` and the release `PREBUILT`.
  - Add `'wasm-unsafe-eval'` to the extension_pages CSP in both manifests.
  - Port `libav-entry.js` and `wasm-worker.js` into `src/engine-b/` as a dedicated worker of the download page.
- [ ] 5.2 **Job builder.**
  - ffmpeg arguments: `Ld`/`Rd`/`Ed`/`Md`, the `aw` codec arguments, `kd` keys and `-append_query`.
  - Track mapping, the container choice tables (`sn`/`xe`/`_t`/`bi`/`eo`/`cd`) and inline inputs.
- [ ] 5.3 **Progress and errors.**
  - Progress is parsed from stderr (bg:7739).
  - Error classification: 403 cooldown, `cf-mitigated`, quota.
  - Stop is graceful (`q`, then abort after 15 s).
  - Partial-result honesty.
- [ ] 5.4 **Output.**
  - OPFS output with a sweep for leftover files, then saved through the Phase 2 path.
  - Or streamed into the "Save straight to a folder" handle.
- [ ] 5.5 **Download-page engine choice.**
  - An "Engine: A (fast, parallel) / B (ffmpeg)" selector, remembered in `storage.local`.
  - Automatic A→B fallback when A refuses (unsupported segment format, codec change, live) or fails after Phase 1 retries.
  - A player's cache Save always uses A, the cache-reuse path.
- [ ] 5.6 **Extract actions.** Extract audio (best/copy, mp3 via lame, m4a via aac; `audioContainerPreference`), extract subtitles and subtitle conversion (iQIYI XML → VTT).

### Phase 6: Streaming adaptation (players stay this extension's)
- [ ] 6.1 **The players and the player cache honour Phase 4 data**: inline manifests, custom keys, byte transforms, query propagation and live-edge refresh.
  - hls.js gets a `pLoader`/`fLoader` and a key loader.
  - Shaka gets the scheme plugin plus request and response filters.
- [ ] 6.2 **Ported sites play in all three players.** Each site handler gets a fixture-based test.

### Phase 7: Live recording
- [ ] 7.1 Live streams go to Engine B (ffmpeg HLS/DASH live, max reloads, MPD refresh on a live-edge 404), with Record/Stop on the download page.
  - Container setting: `liveRecordingContainerPreference`, mkv / fmp4 / mp4 (bg:4967, 5221).
- [ ] 7.2 Engine A keeps refusing live and hands it to B with a message.

### Phase 8: Conveniences
- [ ] 8.1 **Preselection on the download page.** Preferred resolution (`km` bg:1072) and audio language (`Em` bg:1050, the `Ft` language table).
- [ ] 8.2 **Download queue.** `maxConcurrentDownloads`, default 3; the background opens queued download pages.
- [ ] 8.3 **Shortcut "Download latest on this tab"** (`wp` bg:8113): `downloadLatestMediaTypes`, `skipDownloadedLatestMedia`.
- [ ] 8.4 **Smart naming.**
  - Port the rules engine (bg:4740-4881) and the `smart-naming/` editor page, linked from the popup.
  - `cleanPageTitle` remains the default when no rule matches.
- [ ] 8.5 **Filenames.**
  - Port the sanitizer `Pe` (bg:375): reserved names, `\p{Cf}`, a 248-byte cap. It goes into `safeFileName` / `shared.js`.
  - The `_audio`/`_subtitles` suffix setting.
- [ ] 8.6 **Settings.** vid-downloader settings with no equivalent here get popup controls (Download tab).

### Phase 9: Native host = CoApp equivalent
- [ ] 9.1 **ffmpeg download in `host.py`.** A new `ffmpeg` action in `native-host/host.py` runs native ffmpeg with Engine B's argument builder.
  - It adds the `-headers`, `-reconnect*` and timeout flags (bg:5191-5196).
  - It streams stderr progress back, and supports cancel and disk-space queries.
- [ ] 9.2 **Engine C.** When the host is installed, the download page offers it as a third engine, "C (desktop ffmpeg)".

### Phase 10: Release readiness
- [ ] 10.1 Update `PROJECT.md` (§2 map, §3 features, §6 issues), `readme.md` changelog, `store-description.md`, `permission-justification.md` (`downloads`, `webNavigation`, wasm), and the version bump to 2.0.
- [ ] 10.2 **AMO note.** The libav wasm has no build source. AMO reviewers may ask; Chrome Web Store is fine.
- [ ] 10.3 Full suites once each: unit, Chromium, mobile, incognito, Firefox. Then a manual check by the user: the 404 site, the file sizes, save without asking.

