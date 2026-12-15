Permission justifications for store review (Chrome Web Store "Privacy practices" tab, addons.mozilla.org review notes).
Plain text on purpose: paste each block into the matching field. Applies to version 1.9.

==================================================
SINGLE PURPOSE
==================================================
Stream to Android Player finds the video streams (HLS .m3u8, DASH .mpd, MP4 and similar) that the page the user is viewing loads, and lets the user play them in a video player of their choice: an Android app (VLC, MX Player, mpv), a desktop player (VLC, mpv), the extension's own built-in web player, or save them as an MP4 file. Everything else (subtitles, quality choice, page title) supports that one purpose.

==================================================
PERMISSIONS
==================================================

webRequest
Used to detect video streams and subtitle files. The extension watches the network requests a page makes (request URL, response content type and status) to recognise stream playlists (.m3u8, .mpd) and video files, and reads the page's Referer, Origin and User-Agent request headers so the same values can be passed to the player (many video servers refuse requests without them). Requests are only observed; nothing is blocked or changed through webRequest.

declarativeNetRequest
Used to make the extension's own requests look like the page's. When the user opens a stream in the built-in player or downloader, a session rule limited to that player tab sets the page's Referer/Origin (and Cookie only if the user turned on "Forward cookies"). When the extension reads a stream's playlist to show its duration and qualities, a temporary rule limited to that single URL does the same and is removed right after. If the user turns on "Open stream links in the built-in player" (off by default), a redirect rule sends top-level navigations to .m3u8/.mpd (optionally .mp4) files to the built-in player page. If the user turns on "Effects on websites" for audio effects (off by default), a session rule limited to the tab where a page wants them adds "Access-Control-Allow-Origin: *" to that tab's media responses, so the page's own video can be processed by the browser's Web Audio (the extension loads that video without cookies, so only media anyone could fetch becomes readable, and only in that tab). The rule is removed when the tab closes or the user turns the effects off.

scripting
Used to find video sources in the page's DOM (<video>, <source>, <track> elements, including inside embedded player iframes) when the network requests alone are not enough, and to copy a stream URL to the clipboard when the user chooses "Copy" from the right-click menu or the keyboard shortcut.

tabs
Used to read the URL and title of the tab in which a stream was found (the title becomes the stream's display name and the downloaded file name; the URL is sent as the Referer and is used to drop streams of pages the user has left), to open the built-in player, downloader and player links in a new tab, to show the current tab's streams in the popup, and to clear a tab's list when it is closed or navigates away.

storage
Stores the user's settings, the list of streams detected per tab (cleared when the browser starts or the tab closes) and the floating button position. Data is stored locally only. (The built-in player's resume positions are kept in the extension page's own localStorage, also local. While a video plays in the built-in player, the parts of that video it has loaded are kept in the player page's own IndexedDB so it can play and save them without downloading again; that copy is deleted when the player tab closes and is never sent anywhere.)

downloads
Saves the video the user downloads with the built-in downloader page (and its optional .srt subtitle files, and a video saved from the built-in player) straight into the browser's download folder under the video's title (downloads.download with saveAs:false; a setting "Ask where to save" shows the save dialog instead), and follows that one download until the browser reports it complete or broken off, so the page can say so and offer "Show file" (downloads.show) or "Save again". onDeterminingFilename only names the extension's own downloads (others are left alone). The extension never reads or changes the user's other downloads.

notifications
Shows a notification when an action the user started fails, for example when the external player could not be launched, the native host is not installed, or a download could not start. (Used by the notify() function in background.js.)

clipboardWrite
Copies a stream URL to the clipboard when the user clicks the copy button, or chooses "Copy" from the right-click menu or keyboard shortcut (in that case the copy runs in the page, without a click inside it, which needs this permission).

contextMenus
Adds four right-click menu entries on links, videos and audio elements: "Open in external player", "Play in browser player", "Copy stream URL" and "Download video", plus "Audio effects" with the audio presets on videos and audio elements. (Not available on Firefox for Android, where the menu API does not exist; the extension checks for it.)

tabCapture (Chrome/Edge only)
Used only when the user clicks "Process whole tab" in the popup's Audio tab, which is offered when a video's audio cannot be processed on the page (DRM-protected, or the site runs its own audio processing). The tab's sound is then run through the extension's audio effects and played back; nothing is recorded, stored or sent anywhere. Chrome shows its "sharing this tab" indicator while it is on, and it stops when the user clicks "Stop", turns the effects off, or closes the tab.

offscreen (Chrome/Edge only)
The audio of "Process whole tab" (see tabCapture) is played through the extension's audio effects in an offscreen document, because the extension's service worker cannot play audio. The document is created when the user starts it and closed when no tab is processed.

nativeMessaging (optional permission, requested only when the user selects "Native Messaging" in the popup on desktop)
Talks to the optional native helper program the user installs themselves, which launches the user's desktop player (VLC, mpv) with the stream URL, or downloads the stream with yt-dlp/ffmpeg.

==================================================
HOST PERMISSION (<all_urls>)
==================================================
Videos can be on any website and are usually served from separate video servers (CDNs) whose addresses cannot be known in advance. Access to all sites is needed to: run the content script that shows the stream button/menu on any page, observe the page's requests with webRequest, read stream playlists from the video server to show duration and quality, and let the built-in player and downloader load the stream with the page's headers. The extension does nothing on a page until it loads a video; the user can disable it per site or entirely from the popup.

==================================================
REMOTE CODE
==================================================
No, the extension does not use remote code. All JavaScript, including the video players (Shaka Player, ArtPlayer, Vidstack, hls.js), is bundled in the package. The only things fetched from the network are the video streams, playlists and subtitle files the user's pages already use.

==================================================
DATA USAGE
==================================================
The extension does not collect, sell or send any user data to the developer or any third party. There are no analytics and no servers of our own.
- Stream URLs, page titles and the page's request headers stay in the browser's local extension storage and are cleared when the browser restarts or the tab closes.
- Data leaves the browser only to where the user sends it: to the video servers of the page they are watching (to play or download the stream), to the player app they chose, or to their own native helper program.
- Cookies are read and passed on only if the user turns on "Forward cookies" (off by default), and only to the player/downloader the user opens.
Data categories to tick: "Web history" and "Website content" (handled locally only, to provide the single purpose). Certify: not sold, not used for unrelated purposes, not used for creditworthiness or lending.

==================================================
NOTE FOR REVIEWERS (version 2.2)
==================================================
From version 2.2:
No new permissions in 2.2 and no manifest change other than the version. The changes are in how the built-in downloader writes MP4 files, and in saving through a normal download link on Firefox for Android, where downloads.download does not answer.

From version 2.0:
Content security policy for extension pages adds 'wasm-unsafe-eval': the download page runs ffmpeg compiled to WebAssembly (vendor/engine-b/libav, packaged with the extension; no remote code) in a worker to convert streams the JavaScript downloader cannot. New content scripts (sites/*.js) read stream addresses from the pages of a few video sites (Facebook/Instagram, Bilibili, Vimeo, iQIYI) and are injected only there; their page-world helpers are web-accessible to those sites only.
Firefox Add-ons (source code): vendor/engine-b/libav/ is libav.js 6.8.8 (ffmpeg compiled to WebAssembly) with patches, taken unchanged from the author's own extension "vid-downloader". The build scripts for that patched build are not available; the files are shipped exactly as built, are not generated from this repository, and contain no extension API calls. vendor/mvd-core.js is generated from that extension's background script by scripts/vendor-mvd.mjs (run: node scripts/vendor-mvd.mjs ../vid-downloader). All other code is built from this repository with npm ci && npm run build.
The native host (optional, desktop) gains protocol 3: it can run the user's own ffmpeg for a download the user starts on the download page; no new extension permission (nativeMessaging was already optional).
The "downloads" permission is requested again, now with call sites (src/save-file.mjs saveBlob/showDownload, background.js onDeterminingFilename): users asked for finished downloads to go straight into the download folder without a save dialog, which a plain download link cannot do.

From version 1.9:
No new permissions in 1.9 and no manifest change other than the version. The changes are in how the built-in downloader saves large videos (no second copy on disk, a confirmation before saving another copy) and in removing the extension's own leftover download storage at browser start.

From version 1.7:
No new permissions in 1.7. The only manifest change is a third built-in player page (player-art.html) added to web_accessible_resources next to the two existing player pages, so the stream button can open it like the others. All player code (including ArtPlayer) is bundled in the package.

From version 1.6:
The "downloads" permission flagged in version 1.4 has been removed: videos are saved through a normal browser download link created by the extension's download page, which needs no permission. The "notifications" permission is now used for the error alerts described above.
