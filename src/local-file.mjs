// Playing a video file from this device in a player page (player*.html?local=1, opened by the
// popup's "Play a file from this device"). The file is picked in the player tab itself: a blob:
// URL lives only as long as the page that made it, and Firefox closes the popup when a file
// dialog opens. Playback is the browser's own <video src=blob:> (no MSE), so MKV plays wherever
// the browser plays it natively.

const SUBTITLE_EXT = /\.(srt|vtt|ass|ssa|ttml|dfxp|xml)$/i;
const MEDIA_EXT = /\.(mp4|m4v|mkv|webm|mov|ogv|ogg|avi|ts|m2ts|3gp|mp3|m4a|aac|flac|wav|opus|oga)$/i;

export function isLocalMode(loc) {
  return new URLSearchParams(loc.search || '').get('local') === '1';
}

const isSubtitle = f => SUBTITLE_EXT.test(f.name);
const isMedia = f => /^(video|audio)\//.test(f.type || '') || MEDIA_EXT.test(f.name);

// Pure: the chosen files → the first media file and the subtitle files (anything else is ignored)
export function splitFiles(files) {
  const list = Array.from(files || []);
  return {
    media: list.find(f => !isSubtitle(f) && isMedia(f)) || null,
    subtitles: list.filter(isSubtitle)
  };
}

export const baseName = name => String(name || '').replace(/\.[^.]+$/, '') || String(name || '');

// The resume position is kept per file: same name and size = same video
export const memoryKeyOf = f => `file:///${f.size}/${encodeURIComponent(f.name)}`;

// A blob: URL has no extension, so the engines are told the type. An unplayable or missing type
// becomes video/mp4: with src= the browser sniffs the real container anyway.
export function playableMime(file, canPlayType) {
  const type = file.type || '';
  return type && canPlayType(type) ? type : 'video/mp4';
}

// Shows the picker over the page; resolves with what the player needs once a media file is chosen.
export function chooseLocalFile() {
  return new Promise((resolve) => {
    const box = document.createElement('div');
    box.className = 'sap-local-picker';
    box.innerHTML = `
      <p class="sap-local-title">Play a file from this device</p>
      <label class="sap-local-button">Choose video
        <input type="file" multiple accept="video/*,audio/*,.mkv,.srt,.vtt,.ass,.ssa,.ttml,.dfxp,.xml">
      </label>
      <p class="sap-local-hint">Pick a video, and subtitle files if you have them. You can also drop them here.</p>
      <p class="sap-local-error" role="alert"></p>`;
    document.body.appendChild(box);
    const input = box.querySelector('input');
    const errorEl = box.querySelector('.sap-local-error');
    const probe = document.createElement('video');

    function take(files) {
      const { media, subtitles } = splitFiles(files);
      if (!media) {
        errorEl.textContent = 'That is not a video or audio file. Choose one (subtitle files go with it).';
        return;
      }
      document.removeEventListener('dragover', onDragOver);
      document.removeEventListener('drop', onDrop);
      box.remove();
      resolve({
        url: URL.createObjectURL(media),
        title: baseName(media.name),
        mime: playableMime(media, t => probe.canPlayType(t)),
        memoryKey: memoryKeyOf(media),
        subtitles: subtitles.map(f => ({ url: URL.createObjectURL(f), label: baseName(f.name), lang: '' }))
      });
    }
    function onDragOver(e) { e.preventDefault(); }
    function onDrop(e) {
      e.preventDefault();
      if (e.dataTransfer && e.dataTransfer.files.length) take(e.dataTransfer.files);
    }
    input.addEventListener('change', () => { if (input.files.length) take(input.files); input.value = ''; });
    document.addEventListener('dragover', onDragOver);
    document.addEventListener('drop', onDrop);
  });
}
