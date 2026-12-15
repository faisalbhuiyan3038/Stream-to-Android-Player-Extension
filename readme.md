# Stream to Android Player Extension

[![GitHub release](https://img.shields.io/github/v/release/faisalbhuiyan3038/Stream-to-Android-Player-Extension)](https://github.com/faisalbhuiyan3038/Stream-to-Android-Player-Extension/releases)
[![License](https://img.shields.io/badge/license-GPL--3.0-blue.svg)](LICENSE.md)

A browser extension to detect streaming videos (HLS, DASH, MP4) and send them to your preferred media player on Android and desktop, play them in a built-in player, or save them as MP4. Supports VLC, MPV, MX Player and other players.

## Changelog
### 2.2
- **Downloaded MP4s show the right length and seek in more players**: downloads, and Save in the built-in players, are now normal MP4 files instead of fragmented ones. Before, some players (e.g. Samsung's) showed a wrong length, such as 3 seconds for a 3-minute video, and could not seek (issue #3).
- **Firefox for Android**: downloads no longer get stuck at "Putting the MP4 together…" (a 2.0 bug). Firefox itself decides there whether to ask where to save.
- The popup shows the real version number.
### 2.0
- **Play a file from this device**: popup **Streams** tab → "Play a file from this device" opens your chosen built-in player, which asks for a video (and optional subtitle files: SRT, VTT, ASS, TTML) on your PC or phone. Subtitles, resume position, speed, audio effects and keys work as for streams. MKV plays where the browser itself plays it (Chrome; Firefox 145+ with H.264/AAC).

- **Downloads that used to break off now finish**: on streams with a separate audio track, video and audio are fetched side by side, and links that expire during a long download are renewed by reading the playlist again (before, such a download could fail with "HTTP 404" half way). Short server hiccups are retried, broken connections continue where they stopped, and a piece that never loads no longer fails the whole file: the page offers **Retry failed pieces**, **Save anyway** (that stretch is left out of sound and picture alike) or **Try ffmpeg instead**.
- **Saved without asking**: finished downloads go straight into the browser's download folder, under the video's title, even when the browser is set to ask (popup **Download** tab, "Ask where to save" to get the dialog back). Chrome's own "Ask where to save each file" setting still asks; **Save straight to a folder** never does.
- **Second download engine, ffmpeg** (vid-downloader's): downloads any format (WebM, MKV, …), **records live streams** (Record, then Stop and save) and saves **audio only** (as it is, M4A or MP3). The download page picks automatically (the fast engine first, ffmpeg when it cannot do a stream), or you choose; the choice is remembered.
- **More streams found**: playlists served under odd names or types (`get.php`, `.txt`, `text/plain`) are recognised by their content; server file names name the stream; tiny files (previews, ads) are left out (popup setting); DRM / encrypted streams are marked.
- **Site support from vid-downloader**: Facebook / Instagram, Vimeo, Bilibili, iQIYI, VK, Weverse, PikPak, Showroom, TwitCasting, CNTV and more, plus the site-specific playlist fixes, keys and tricks of vid-downloader's pipeline, in the players and both download engines.
- **Popup Download tab**: download engine, preferred quality and audio language, audio-only format, live recording container, smallest file listed. A **Download the newest stream** shortcut (set a key in the browser's shortcut settings).
- **Smart naming** (from vid-downloader, off by default): name videos by your own rules per site, from parts of the page (a heading, a course name), the date, the address, with find-and-replace. Rules editor: popup **Download** tab, **Edit naming rules…**. Rules exported from vid-downloader work as they are.
- **Download queue**: at most 3 downloads at once (popup **Downloads at once**); more wait after Download and start by themselves, or press **Start now**.
- **Desktop ffmpeg** (native host 3, desktop): with the native host and ffmpeg installed, the download page can hand a stream to your computer's own ffmpeg, which saves it straight into Downloads. Streams that need vid-downloader's own ffmpeg build (custom keys) still use the browser engines.
### 1.9
- **Safer saving of big videos**: a Save from a built-in player no longer copies the already loaded video into a second store first (the MP4 is built straight from the player's copy), so it needs the video's size less free space. **Save again** on the download page, and Save in a player once the video has been saved, ask before writing another full copy (the first save happens automatically). Storage left behind by a crashed tab or browser is removed at the next browser start, or about a minute after any download page or player opens (before: only after 12 hours, and only when a download page was opened).
- **No more silent videos on sites with a separate audio track** (e.g. cinejoy, catflix): many HLS streams keep the sound in its own playlist, which only the main ("master") playlist links to the picture. The stream list now shows only that master, not its video-only and audio-only parts, and a quality picked in the list still plays, copies and downloads the master (starting at the quality you picked) instead of a quality playlist that has no sound.
- **Download page and players in incognito windows** (Chrome/Edge): ⬇️, Save in a player and the built-in players now open inside the incognito window (before, the download page showed "blocked" there). Chromium only lets an extension open its own pages in incognito tabs when it runs a separate incognito instance ("split" incognito mode), which it now does. Streams found in incognito are kept in memory only and never mixed with the normal windows' list; settings are shared.
- **Save straight to a folder** (Chrome/Edge desktop, optional, off by default): a new checkbox on the download page writes the video into a folder you choose as it downloads, instead of keeping it in the browser until it is saved. Useful in incognito windows, where the browser keeps a download in memory (a 2 GB video needs about 2 GB of RAM until saved). A temporary `<name>.parts` folder next to the file holds the pieces and is removed when it is done. Not offered when a player's Save starts the download by itself (choosing a folder needs a click).
- **The folder choice is remembered**: once you tick **Save straight to a folder** and pick a folder, the next downloads use the same folder without asking again (at most the browser's small "allow editing" prompt). **Change folder** picks another one. In incognito windows the choice lasts until you close all private windows, and it is separate from the normal windows' choice. Handy in Vivaldi, whose private windows ask where to save every normal download whatever the settings say; saving to a folder avoids that dialog.
- **mpv** (native host) now also gets the page's Origin header, which some servers check (before, mpv could start and quit at once on such streams), and cookies are passed as one header even when they contain commas.
### 1.8
- **Audio effects in all three built-in players** (Chrome and Firefox), from a new 🔊 **Audio** button in each player's control bar:
  - **Smart volume normalizer** for films with loud action and quiet dialogue: it measures loudness the way broadcast meters do (ITU BS.1770), turns loud scenes down within a fraction of a second and lifts quiet speech slowly and smoothly, without pumping up silence or background hiss. Speech gets lifted more than music or noise. Four strengths (Light / Medium / Strong / Night).
  - **Volume boost up to 200 %**, with a look-ahead limiter so nothing distorts or clips.
  - **Dialogue boost**: with 5.1 surround sound it raises the centre (voice) channel and mixes down to stereo properly; with stereo it brings centre-panned voices forward; plus a presence lift for clearer speech.
  - **Presets**: Off, Standard, Cinema, Dialogue, Night, Music, and **your own**. Moving a slider keeps the preset selected and marks it changed ("Cinema*"); then *Save to "Cinema"*, *Save as new…* under a name of your choice, or *Reset*. Your presets can be renamed and deleted, an edited built-in can be restored to its default, and they appear in the A / Alt+Shift+A cycle and the right-click menu. **Bass / Treble**, **Mono** (one earbud), a live readout of what the leveler is doing.
  - Keys: **Shift+↑ / Shift+↓** volume boost ±10 %, **A** cycles the presets. The popup's Player tab sets the preset and boost too; the last choice is used for the next video.
- **Audio effects on any website's videos and audio** (off by default; popup **Audio** tab → *Effects on websites*). Nothing is drawn over the video: the popup's Audio tab has the whole panel with a live status of the current tab, **Alt+Shift+A** switches the preset (a short note shows which, also in fullscreen), and right-clicking a video offers *Audio effects* ▸ the presets. The toolbar badge turns purple while effects run on the tab. Works with videos from other servers (the extension loads them in CORS mode, once, at the same position; a server that refuses keeps its normal audio), players inside closed shadow DOM, `<audio>` elements and embedded iframes. For DRM-protected videos and sites that process their own audio, Chrome/Edge offer *Process whole tab* in the Audio tab (tab capture: Chrome shows that the tab is shared, and the sound lags a little); Firefox has no equivalent. In Firefox the effects start at your next tap on the page after the video starts.
  - Light on the computer: nothing runs while the effects are Off, the processing (under 1 % of one CPU core, no GPU) stops while the video is paused, and it adds only ~13 ms of delay, far below anything noticeable for lip-sync.
### 1.7
- **ArtPlayer, a third built-in player** (pick it in the popup's player setting): plays HLS (hls.js), DASH (Shaka) and plain files with ArtPlayer's interface — a settings panel with quality, audio language, subtitles (on/off, choice, size) and **subtitle offset**, playback speed, aspect ratio, flip; screenshot, picture-in-picture, keyboard keys (space, ←/→ 10 s, ↑/↓ volume, F, M, C, P). On phones: double tap left/right to seek 10 s, swipe to seek, long-press for fast forward, a lock button, landscape in fullscreen, thumb-sized controls. Everything the other players do works here too: the whole video loads while you watch and Save, resume position, remembered speed and quality, converted subtitles (italics kept), page Referer/cookies.
- **The whole video loads while you watch**: the built-in players keep downloading every segment of the playing quality to the end, several at a time, also while paused or in a background tab, and keep retrying when the server fails or rate-limits (it never gives up on a segment). The player is served from that copy, so it stops waiting on the network. Nothing is drawn over the picture: a **Save** button in each player's control bar (it fades with the other controls) has a thin ring that fills as the video loads and turns into a tick when it is all in; tapping it shows the progress and speed. Save works at any time: once everything is in, the MP4 is built from what is already downloaded, with no second download; while it is still loading you choose **Whole video** (saved automatically the moment loading finishes, or straight away with the rest fetched if the storage limit kept it from finishing) or **Loaded part** (just what is downloaded so far). Plain MP4/WebM files switch to the local copy once complete and are saved as they are. Works for HLS, DASH and plain files, for films and series episodes. Settings: on/off, storage limit (automatic: 8 GB, 3 GB on phones; longer videos keep a window ahead of where you are), **Parallel downloads** (2/4/6/8, default 4: the most pieces loaded at once — it starts at 2 and adds more only while that helps; used by whole-video loading and by faster buffering) and buffer ahead. "Faster buffering" is the lighter mode used when whole-video loading is off (parallel loading of the next minutes only). With it on, one quality is played and downloaded: the one closest to your screen, or the one you picked last time (the quality menu still changes it).
- **Firefox fixes**: subtitles in the Shaka player were tiny in Firefox; they now have a readable size that grows with the screen (in both browsers), and ArtPlayer's subtitles follow the same rule (its "Subtitle size" setting scales it). The toolbar popup no longer opens at 800×600 in Firefox: it is 380 px wide on desktop and full width on phones.
- **Popup in tabs**: Streams / Player / Button / External (desktop only) / Filters, so settings are quicker to find.
### 1.6
- **Download as MP4, no setup**: the ⬇️ button (now on by default, also on Android) opens a downloader that saves HLS (incl. MPEG-TS, separate audio tracks and AES-128 encryption), DASH and plain files as one MP4 that VLC, MX Player, mpv and browsers can open and seek. Pick the quality and audio language first. The page's subtitles (and subtitle tracks listed in the stream) are put into the MP4 as subtitle tracks, and can also be saved as `.srt` files next to it. yt-dlp/ffmpeg through the native host is still available on desktop.
- **Faster buffering** in the built-in players: upcoming segments are downloaded several at a time (it ramps up only while that helps), so slow servers start and seek much faster. Settings: on/off, parallel downloads, how far ahead to buffer.
- **Built-in players on phones**: the Shaka player now uses Shaka's own touch interface (big controls, double-tap to seek ±10 s, quality / subtitles / language / speed menus, landscape in fullscreen); both players fill the screen in portrait and landscape. They remember where you stopped ("Resumed at 12:34 · Start over"), your playback speed and, in Shaka, your chosen quality.
- **Subtitles**: SRT, ASS/SSA, TTML/DFXP and YouTube subtitle files are converted for both built-in players (old non-UTF-8 files show accents correctly), and get readable labels like "English" or "Portuguese (BR)" from their file names. Vidstack now shows subtitles too, so your player choice is kept when a page has subtitles.
- **Open stream links**: optionally, going to a `.m3u8` / `.mpd` (or `.mp4`) address plays it in the built-in player.
- **Durations, qualities and variants also on protected sites**: the extension reads the playlist with the page's Referer/Origin (many video servers refuse it otherwise) and tries again if that fails, so durations show as soon as a stream is found instead of only after the video starts playing.
- **Better detection**: readable titles from the page ("Dark Matter S01E05" instead of "Watch Dark Matter Season 1 Episode 5 Online Free - Site"), used for the list, players and file names; streams inside embedded players (iframes) and requested by a page's service worker are found; error responses are ignored; stream addresses hidden in a link's query string are recognised; your own detection patterns (`m3u8 /regex/`).
- **Allow/block lists** match whole domain names (`ads.com` no longer matches `roads.com.au`) and understand `-exact.host`, `~regex` and `!exception`.
- **Cookies** reach the built-in player when "Forward cookies" is on; the player tab's Referer no longer follows it to other sites.
- **Settings apply at once**: switching the extension or a site off, "Clean names" and the button visibility change open pages immediately, without reloading them.
- **Release build**: `npm run release` (or `release:chrome` / `release:firefox`) makes a minified copy in `dist/<browser>/` and a zip in `releases/`.
- Tests: phone-emulation tests, real HLS test media, download/merge tests; CI runs the browser tests on Windows.
### 1.5
- **Referer / User-Agent forwarding**: the page's headers are sent along with the stream to the built-in players (Referer/Origin rewrite), mpv/VLC (native host, `--referrer`, `--user-agent`, VLC HTTP) and optionally cookies (off by default).
- **Subtitles**: `.vtt` / `.srt` files and `<track>` elements are detected, shown as a `CC n` badge and loaded in the Shaka player (press `C` to cycle). They are also passed to mpv/VLC (`--sub-file`) and to VLC on Android.
- **Quality picker**: master HLS playlists are parsed; the real resolution is shown and you can send a specific variant (1080p, 720p, ...) to any action. Duration is now also read for master playlists and `.mpd` manifests.
- **Android**: choose the player (VLC, MX Player, MX Player Pro, mpv-android or the system chooser), bigger touch targets, tap action setting.
- **Popup stream list**, toolbar badge with the stream count, context menu on links/videos, `Alt+Shift+P` shortcut (desktop), notifications instead of `alert()` for errors.
- **Native host v2**: no more generated `.bat` for the normal path (arguments are passed safely as a list), argument templates (`{url} {referer} {ua} {title} {cookie} {sub}`), download with yt-dlp / ffmpeg, a "Test native host" button, `install.sh` for Linux/macOS.
- DASH links opened in the Vidstack player are now handed to Shaka (Vidstack 0.6 cannot play DASH).
- Fixes: streams requested while a page loads are no longer lost, stale streams no longer survive a navigation, `.ts` segments that belong to a detected playlist are hidden (standalone `.ts` streams are still listed), the stream button now also appears when the page script loads late.
- Tests: unit, native host and browser (Chromium + Firefox) tests, GitHub Actions workflow, cross-platform packaging.
- **Floating button**: drag it anywhere (long-press on touch); it snaps to a side edge, remembers the spot per site, and the menu opens towards the side with room. Popup: corner picker, *Reset button position*, and visibility *Always / Fade when idle / Hidden*. It also hides while a video is fullscreen.
- **Protocol handler**: links are now percent-encoded (lc://https%3A%2F%2F...) so browsers cannot mangle them; a ready-made handler for Windows/Linux and a setup guide are in [docs/PROTOCOL_HANDLER.md](docs/PROTOCOL_HANDLER.md), which also explains how to switch on VLC's web interface. **Native Messaging is now the default method.**
### 1.4
- Fix Native Host Messaging not launching streams or python script.
- Fix icons not appearing in some websites.
- Instantly apply popup settings. No need to reload page.
### 1.3
- Added Desktop support.
- Add web video player, copy URL, and ability to open in external video player features to desktop.
- Native Host messaging requires additional setup. Stay tuned for instructions.
### 1.2
- Fixed overheating, high resource usage issues.
- Added better styling.
- Added popup UI to configure settings.
- Streams show duration (if found).
### 1.1
- Added multiple streaming detection methods
- Successfully detects streams from sites that were not detected in 1.0
### 1.0
- Initial release
- Detects streaming videos from many sites successfuly.
- Fails in few sites.

## Features
### **Stream Detection**
- Detects streaming formats: **M3U8 (HLS), MP4, DASH (MPD), MPEG-TS, WebM, H.264/AVC, H.265/HEVC**. 
- Extracts video sources from `<video>` and `<source>` tags.
- Filters non-video URLs (e.g., `data:`, `blob:`).
- Supports **quality detection** (e.g., 1080p, 4K) via URL patterns.

### **Player Support**
- **Android**: VLC, MX Player, and other players via **Web Share API**.
- **Desktop**: VLC, MPV, and other players via:
  - **Native Messaging** (browser-to-app communication).
  - **Protocol Handlers** (e.g., `vlc://`, `mpv://`).
  - **VLC HTTP Interface** (remote control).
- **In-Browser Playback**: three players to choose from — Shaka Player (HLS/DASH/MP4, touch-friendly), ArtPlayer (HLS/DASH/MP4, subtitle offset and size, screenshot, phone gestures) and Vidstack — which load the whole video while you watch (then save it without downloading again), with subtitles, resume and **audio effects** (smart volume normalizer for quiet dialogue, volume boost up to 200 %, dialogue boost, Cinema / Dialogue / Night presets).
- **Download**: save HLS / DASH / MP4 as one MP4 file in the browser (desktop and Android), or with yt-dlp / ffmpeg through the native host (desktop).

### **Platform Support**
- **Android**: Firefox for Android (intents to VLC / MX Player / mpv, share sheet, built-in player, downloads).
- **Desktop**: Windows (tested), Linux and macOS (native host installer included, not tested).
- **Browsers**: Chrome / Chromium and Firefox are tested; other Chromium browsers (Edge, Brave) should work but are not tested.

### **UI/UX**
- **Toolbar Icon**: Quick access to extension settings.
- **Popup UI** (tabs: Streams, Player, Button, External, Filters):
  - Toggle extension on/off.
  - Configure **whitelists/blacklists** for domains.
  - Set **maximum stream count** (e.g., limit to 5 streams).
  - Customize **default actions** (e.g., "Share" on Android, "Copy" on Desktop).
- **Stream Menu**:
  - Displays detected streams with **quality badges** (e.g., "1080p").
  - Shows **duration** (if available).
  - Supports **keyboard shortcuts** (e.g., fullscreen).
- **Notifications**: Alerts for errors (e.g., failed player launches).

### **Customization**
- **Player Preferences**: Choose VLC, MPV, or custom player paths.
- **Keyboard Shortcuts**: Fullscreen, play/pause, volume control (in-browser player).
- **Advanced Options**:
  - **Subtitles**: WebVTT, SRT, ASS/SSA, TTML and YouTube XML in both built-in players; passed to mpv/VLC on desktop and to VLC on Android.
  - **Quality Selection**: real resolutions read from HLS/DASH manifests; send or download a specific quality.
  - **Detection**: allow/block lists (`example.com`, `-exact.host`, `~regex`, `!exception`) and custom patterns (`m3u8 /regex/flags`).

## Installation
1. **Browser Extension**:
   - Download the latest release from [Firefox Store](https://addons.mozilla.org/en-US/firefox/addon/stream-to-android-player/).

2. **Native Host Setup** (desktop, optional — only to open streams in VLC/mpv directly or download with yt-dlp; the built-in player and downloader need no setup):
   - Download the **Native Host** zip from [GitHub Releases](https://github.com/faisalbhuiyan3038/Stream-to-Android-Player-Extension/releases/tag/native-host-v2.0.0).
   - Follow the setup instructions below for your OS.

## Usage
1. Navigate to a webpage with a streaming video.
2. Click the extension icon in the toolbar.
3. Select the detected stream from the list.
4. Choose your preferred media player from the sharing menu (Android) or let the native host open it directly (desktop).

## Native Host Setup
The native host is required to open streams directly in VLC, MPV, or other players on desktop.

### Windows
1. Download the **Native Host** zip from [GitHub Releases](https://github.com/faisalbhuiyan3038/Stream-to-Android-Player-Extension/releases/tag/native-host-v2.0.0).
2. Extract the zip file.
3. Run `native-host\install.bat` (no administrator rights needed; it only writes to your user registry). For Chrome/Edge/Brave pass or enter the extension ID shown in `chrome://extensions`.
4. Restart your browser, then choose *Native Messaging* under *External Player Integration* in the popup and press *Test native host*.

### Linux / macOS
Run `native-host/install.sh [chromium-extension-id]` (needs `python3`). Not covered by the automated browser tests yet.

### Optional arguments and downloads
In the popup you can set the player path, an argument template and a download folder. With *Download with: yt-dlp / ffmpeg*, the download button needs `yt-dlp` (preferred) or `ffmpeg` on your PATH; the default built-in downloader needs nothing. The built-in downloader keeps segments in the browser's storage on disk (IndexedDB) while it works, not in memory, so long videos are fine; it needs free space of about twice the video's size until the file is saved.

### Supported Players
- **VLC**: Works out of the box.
- **MPV**: Works out of the box.
- **Other Players**: May work if they support the same command-line arguments as VLC/MPV.

## Troubleshooting
### **Extension Issues**
- **Extension icon not appearing**:
  - Ensure the extension is loaded correctly in **Developer Mode**.
  - Refresh the webpage or restart the browser.

- **Streams not detected**:
  - The website may use a **non-standard format** (e.g., DRM-protected streams).
  - Check the extension popup for **error logs**.
  - Try **whitelisting** the domain in settings.

- **Popup UI not responding**:
  - Disable and re-enable the extension.
  - Clear browser cache and reload.

### **Player Issues**
- **Android (Web Share API)**:
  - Ensure **VLC/MX Player** is installed.
  - Grant **storage permissions** to the player app.
  - Restart the browser if sharing fails.

- **Desktop (Native Host)**:
  - Ensure the **native host is installed** (check `chrome://extensions` or `about:addons`).
  - Verify **browser permissions** for native messaging.
  - Restart the browser and system if needed.

- **VLC/MPV not launching**:
  - Check if the **player path is correct** in extension settings.
  - Ensure **protocol handlers** (e.g., `vlc://`) are registered.
  - For **VLC HTTP Interface**, verify the password in settings.

- **In-Browser Playback**:
  - Try another built-in player (Shaka Player / ArtPlayer / Vidstack) in settings.
  - Check for **CORS errors** in the browser console.

## License
This project is licensed under the **GNU General Public License v3.0 or later**. See the [LICENSE.md](LICENSE.md) file for details.
