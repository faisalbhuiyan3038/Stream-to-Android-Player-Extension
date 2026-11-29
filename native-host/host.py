#!/usr/bin/env python3
"""Native messaging host for "Stream to Android Player" (protocol version 2).

Messages are length-prefixed JSON on stdin/stdout. Supported requests:

  {"action": "ping"}
  {"action": "launch",   "command": [exe, arg, ...]}      ("command" alone also works)
  {"action": "download", "url": ..., "title": ..., "dir": ...,
                         "headers": {"referer": ..., "userAgent": ..., "cookie": ...}}

Every request gets exactly one reply: {"status": "ok" | "launched" | "error", ...}.

Version 3 adds Engine C, the download page's "desktop ffmpeg" (vid-downloader's CoApp
equivalent). It needs a long-lived port (runtime.connectNative) because the job reports back:

  {"action": "ffmpeg", "id": ..., "args": [...before the output...],
   "inlineInputs": [{"token", "content", "format"}], "filename": ..., "dir": ..., "live": bool}
      -> {"status": "started", "id", "path", "dropped": [options this ffmpeg does not know]}
      then events {"event": "progress", "id", "outTimeMs", "size", "speed"}
                  {"event": "done", "id", "code", "path", "size", "error"}
  {"action": "ffmpegStop", "id"}     ends it as ffmpeg's "q" does: the file is finished (live)
  {"action": "ffmpegCancel", "id"}   kills it and removes the partial file
  {"action": "diskSpace", "dir"}     -> {"status": "ok", "free", "total", "dir"}
A request may carry "requestId"; the reply repeats it (a port carries several requests).

The arguments come from vid-downloader's own job builder (its "coapp" target). Some of its
options exist only in its patched ffmpeg (custom AES keys, PNG-disguised segments, a query
added to every request): a stock ffmpeg does not know them, so they are left out, and a job
that cannot work without them is refused (the page then uses one of its own engines).
"""
import json
import os
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import threading
import time

VERSION = 3

DETACHED_PROCESS = 0x00000008
CREATE_NEW_CONSOLE = 0x00000010
CREATE_NEW_PROCESS_GROUP = 0x00000200
CREATE_BREAKAWAY_FROM_JOB = 0x01000000
CREATE_NO_WINDOW = 0x08000000


def get_message():
    raw_length = sys.stdin.buffer.read(4)
    if len(raw_length) == 0:
        sys.exit(0)
    message_length = struct.unpack('@I', raw_length)[0]
    message = sys.stdin.buffer.read(message_length).decode('utf-8')
    return json.loads(message)


_send_lock = threading.Lock()


def send_message(message):
    encoded = json.dumps(message).encode('utf-8')
    with _send_lock:  # ffmpeg jobs report from their own threads
        sys.stdout.buffer.write(struct.pack('@I', len(encoded)))
        sys.stdout.buffer.write(encoded)
        sys.stdout.buffer.flush()


def validate_command(cmd):
    if not isinstance(cmd, list) or not cmd or not all(isinstance(a, str) for a in cmd):
        raise ValueError('command must be a non-empty list of strings')
    if not cmd[0].strip():
        raise ValueError('command[0] (the player executable) is empty')
    return [a.replace('\x00', '') for a in cmd]


def bat_quote(arg):
    """Quote one argument for a generated .bat line.

    Inside double quotes cmd.exe treats & | < > ^ literally, so only % (variable
    expansion) and " (ends the quoting) need care. Quotes are replaced instead of
    escaped because there is no reliable escape that works for every program.
    """
    arg = re.sub(r'[\r\n]+', ' ', arg)
    arg = arg.replace('%', '%%').replace('"', "'")
    arg = re.sub(r'(\\+)$', r'\1\1', arg)  # a trailing backslash would swallow the closing quote
    return '"%s"' % arg


def build_bat_line(cmd):
    return '@start "" ' + ' '.join(bat_quote(a) for a in cmd) + '\n'


def launch_via_scheduler(cmd):
    """Windows fallback when the host's job object forbids breaking away.

    A one-shot scheduled task runs through the Task Scheduler service, completely
    outside the browser's process tree, so the program gets a visible window.
    """
    bat_path = os.path.join(tempfile.gettempdir(), 'stream_player_launch.bat')
    with open(bat_path, 'w', encoding='utf-8') as f:
        f.write(build_bat_line(cmd))
    run_opts = dict(
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        creationflags=CREATE_NO_WINDOW,
    )
    task_name = 'StreamPlayerLaunch'
    subprocess.run(['schtasks', '/create', '/tn', task_name, '/tr', '"%s"' % bat_path,
                    '/sc', 'once', '/st', '00:00', '/f'], check=True, **run_opts)
    subprocess.run(['schtasks', '/run', '/tn', task_name], check=True, **run_opts)


def launch(cmd, console=False):
    """Start `cmd` detached from the browser. Arguments are passed as an argv list."""
    cmd = validate_command(cmd)
    if os.name == 'nt':
        flags = CREATE_NEW_PROCESS_GROUP | (CREATE_NEW_CONSOLE if console else DETACHED_PROCESS)
        try:
            subprocess.Popen(
                cmd,
                creationflags=flags | CREATE_BREAKAWAY_FROM_JOB,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                close_fds=True,
            )
            return 'direct'
        except FileNotFoundError:
            raise
        except OSError:
            # The browser's job object does not allow breakaway
            launch_via_scheduler(cmd)
            return 'scheduler'
    subprocess.Popen(
        cmd,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        start_new_session=True,
    )
    return 'direct'


def which(*names):
    for name in names:
        found = shutil.which(name)
        if found:
            return found
    return None


def safe_filename(name):
    name = re.sub(r'[<>:"/\\|?*\x00-\x1f]', '_', name or '').strip(' .')
    return (name or 'stream')[:120]


def default_download_dir():
    return os.path.join(os.path.expanduser('~'), 'Downloads')


def build_download_command(msg):
    """Returns (command, output_description). Prefers yt-dlp, falls back to ffmpeg."""
    url = msg.get('url')
    if not isinstance(url, str) or not url.startswith(('http://', 'https://')):
        raise ValueError('download needs an http(s) url')
    headers = msg.get('headers') or {}
    out_dir = msg.get('dir') or default_download_dir()
    os.makedirs(out_dir, exist_ok=True)
    title = safe_filename(msg.get('title'))

    ytdlp = which('yt-dlp', 'yt-dlp.exe')
    if ytdlp:
        cmd = [ytdlp, '--no-playlist']
        if headers.get('referer'):
            cmd += ['--referer', headers['referer']]
        if headers.get('userAgent'):
            cmd += ['--user-agent', headers['userAgent']]
        if headers.get('cookie'):
            cmd += ['--add-header', 'Cookie:' + headers['cookie']]
        template = os.path.join(out_dir, title.replace('%', '%%') + '.%(ext)s')
        return cmd + ['-o', template, url], 'yt-dlp'

    ffmpeg = which('ffmpeg', 'ffmpeg.exe')
    if ffmpeg:
        header_lines = ''
        if headers.get('referer'):
            header_lines += 'Referer: %s\r\n' % headers['referer']
        if headers.get('userAgent'):
            header_lines += 'User-Agent: %s\r\n' % headers['userAgent']
        if headers.get('cookie'):
            header_lines += 'Cookie: %s\r\n' % headers['cookie']
        cmd = [ffmpeg]
        if header_lines:
            cmd += ['-headers', header_lines]
        return cmd + ['-i', url, '-c', 'copy', os.path.join(out_dir, title + '.mkv')], 'ffmpeg'

    raise RuntimeError('Neither yt-dlp nor ffmpeg was found on PATH')


# --- Engine C: ffmpeg jobs ---------------------------------------------------

# Options of vid-downloader's job builder that a stock ffmpeg may not have (all take a value).
# The first four exist only in vid-downloader's patched build.
PATCHED_ONLY = ('custom_decryption_key', 'custom_iv', 'skip_png_bytes', 'append_query')
OPTIONAL_OPTIONS = set(PATCHED_ONLY) | {
    'cenc_decryption_key', 'ignore_hier_sidx', 'allowed_extensions', 'seekable', 'icy', 'rw_timeout',
    'reconnect', 'reconnect_streamed', 'reconnect_on_network_error', 'reconnect_on_http_error',
    'reconnect_delay_max', 'reconnect_max_retries', 'reconnect_delay_total_max', 'protocol_whitelist',
}
# without these the job would save a broken file, so it is refused instead
REQUIRED_IF_PRESENT = ('custom_decryption_key', 'custom_iv', 'append_query', 'cenc_decryption_key')

JOBS = {}
_options_cache = {}


def no_window():
    return CREATE_NO_WINDOW if os.name == 'nt' else 0


def ffmpeg_path():
    return which('ffmpeg', 'ffmpeg.exe')


def ffmpeg_options(ffmpeg):
    """The option names this ffmpeg knows (from `ffmpeg -h full`), cached per binary."""
    if ffmpeg not in _options_cache:
        try:
            out = subprocess.run([ffmpeg, '-hide_banner', '-h', 'full'], capture_output=True, text=True,
                                 errors='replace', timeout=30, creationflags=no_window()).stdout
        except Exception:
            out = ''
        _options_cache[ffmpeg] = set(re.findall(r'^\s*-([A-Za-z0-9_:]+)', out, re.M))
    return _options_cache[ffmpeg]


def adapt_args(args, known):
    """Leaves out the optional options this ffmpeg does not know. Returns (args, dropped)."""
    out, dropped = [], []
    i = 0
    while i < len(args):
        a = args[i]
        name = a[1:] if a.startswith('-') else ''
        if name in OPTIONAL_OPTIONS and name not in known and i + 1 < len(args):
            dropped.append(name)
            i += 2
            continue
        out.append(a)
        i += 1
    return out, sorted(set(dropped))


def split_name(name):
    name = name or 'video.mp4'
    stem, dot, ext = name.rpartition('.')
    if not dot or not stem or not re.fullmatch(r'[A-Za-z0-9]{1,5}', ext):
        return name, ''
    return stem, '.' + ext


def output_path(directory, filename):
    """A free name in `directory` ("Name (1).mp4" when "Name.mp4" exists)."""
    stem, ext = split_name(filename)
    stem = safe_filename(stem)
    path = os.path.join(directory, stem + ext)
    n = 1
    while os.path.exists(path):
        path = os.path.join(directory, '%s (%d)%s' % (stem, n, ext))
        n += 1
    return path


def write_inline_inputs(args, inline_inputs, tmpdir):
    """vid-downloader passes manifests it rewrote as tokens; ffmpeg reads them from files."""
    args = list(args)
    for k, item in enumerate(inline_inputs or []):
        token, content = item.get('token'), item.get('content')
        if not isinstance(token, str) or not isinstance(content, str):
            continue
        ext = '.mpd' if item.get('format') == 'dash' else '.m3u8'
        path = os.path.join(tmpdir, 'inline-%d%s' % (k, ext))
        with open(path, 'w', encoding='utf-8', newline='\n') as f:
            f.write(content)
        args = [path if a == token else a for a in args]
    return args


def parse_progress(info):
    def num(*keys):
        for k in keys:
            try:
                return int(info.get(k) or 0)
            except ValueError:
                continue
        return 0
    return {'outTimeMs': num('out_time_us', 'out_time_ms') // 1000, 'size': num('total_size'),
            'speed': info.get('speed', '')}


def watch_job(job):
    """Reads ffmpeg's stderr (-progress pipe:2 key=value lines and its log) until it exits."""
    proc, info, tail = job['proc'], {}, []
    last_sent = 0
    for raw in iter(proc.stderr.readline, b''):
        line = raw.decode('utf-8', 'replace').strip()
        if not line:
            continue
        key, eq, value = line.partition('=')
        if eq and re.fullmatch(r'[a-z_0-9]+', key):
            info[key] = value
            if key == 'progress':
                now = time.time()
                if now - last_sent >= 0.5 or value == 'end':
                    last_sent = now
                    send_message(dict(parse_progress(info), event='progress', id=job['id']))
            continue
        tail.append(line)
        del tail[:-25]
    code = proc.wait()
    shutil.rmtree(job['tmpdir'], ignore_errors=True)
    JOBS.pop(job['id'], None)
    path = job['path']
    if job.get('cancelled'):
        try:
            os.remove(path)
        except OSError:
            pass
        send_message({'event': 'done', 'id': job['id'], 'code': code, 'cancelled': True})
        return
    size = os.path.getsize(path) if os.path.exists(path) else 0
    ok = (code == 0 or job.get('stopped')) and size > 0
    send_message({'event': 'done', 'id': job['id'], 'code': code, 'path': path, 'size': size,
                  'error': None if ok else ('\n'.join(tail[-6:]) or 'ffmpeg exited with code %s' % code)})


def build_ffmpeg_command(ffmpeg, msg, known):
    """Returns (cmd, path, tmpdir, dropped) for an ffmpeg job request."""
    args = msg.get('args')
    if not isinstance(args, list) or not all(isinstance(a, str) for a in args):
        raise ValueError('args must be a list of strings')
    args = [a.replace('\x00', '') for a in args]
    present = {a[1:] for a in args if a.startswith('-')}
    args, dropped = adapt_args(args, known)
    missing = [o for o in REQUIRED_IF_PRESENT if o in dropped and o in present]
    if missing:
        raise RuntimeError("This stream needs vid-downloader's own ffmpeg build (%s); this ffmpeg cannot do it"
                           % ', '.join(missing))
    directory = msg.get('dir') or default_download_dir()
    os.makedirs(directory, exist_ok=True)
    path = output_path(directory, msg.get('filename'))
    tmpdir = tempfile.mkdtemp(prefix='sap-ffmpeg-')
    args = write_inline_inputs(args, msg.get('inlineInputs'), tmpdir)
    if '-progress' not in args:
        args = ['-progress', 'pipe:2'] + args
    cmd = [ffmpeg, '-hide_banner'] + [a for a in args if a != '-hide_banner'] + ['-y', path]
    return cmd, path, tmpdir, dropped


def start_ffmpeg(msg):
    ffmpeg = ffmpeg_path()
    if not ffmpeg:
        raise RuntimeError('ffmpeg was not found on PATH')
    job_id = str(msg.get('id') or '')
    if not job_id or job_id in JOBS:
        raise ValueError('ffmpeg needs a new job id')
    cmd, path, tmpdir, dropped = build_ffmpeg_command(ffmpeg, msg, ffmpeg_options(ffmpeg))
    proc = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE,
                            creationflags=no_window())
    job = {'id': job_id, 'proc': proc, 'path': path, 'tmpdir': tmpdir, 'live': bool(msg.get('live'))}
    JOBS[job_id] = job
    threading.Thread(target=watch_job, args=(job,), daemon=True).start()
    return {'status': 'started', 'id': job_id, 'path': path, 'dropped': dropped}


def kill_tree(proc):
    """Kills ffmpeg and anything it started (a .cmd/.bat shim runs the real ffmpeg as a child)."""
    if os.name == 'nt':
        subprocess.run(['taskkill', '/T', '/F', '/PID', str(proc.pid)], stdout=subprocess.DEVNULL,
                       stderr=subprocess.DEVNULL, creationflags=no_window())
    if proc.poll() is None:
        proc.kill()


def stop_job(job, cancel=False):
    proc = job['proc']
    if proc.poll() is not None:
        return
    if cancel:
        job['cancelled'] = True
        kill_tree(proc)
        return
    job['stopped'] = True
    try:
        proc.stdin.write(b'q')  # ffmpeg finishes the file and exits
        proc.stdin.flush()
    except OSError:
        proc.terminate()


def stop_all_jobs():
    """The page went away: live recordings are finished, other downloads cancelled."""
    for job in list(JOBS.values()):
        stop_job(job, cancel=not job.get('live'))
    deadline = time.time() + 10
    for job in list(JOBS.values()):
        try:
            job['proc'].wait(max(0.1, deadline - time.time()))
        except Exception:
            kill_tree(job['proc'])


def handle(msg):
    action = msg.get('action') or ('launch' if 'command' in msg else None)
    if action == 'ping':
        ffmpeg = ffmpeg_path()
        known = ffmpeg_options(ffmpeg) if ffmpeg and msg.get('probe') else set()
        return {
            'status': 'ok',
            'version': VERSION,
            'os': sys.platform,
            'python': sys.version.split()[0],
            'ytdlp': bool(which('yt-dlp', 'yt-dlp.exe')),
            'ffmpeg': bool(ffmpeg),
            'ffmpegJobs': True,
            'ffmpegPatched': all(o in known for o in PATCHED_ONLY) if known else None,
        }
    if action == 'ffmpeg':
        return start_ffmpeg(msg)
    if action in ('ffmpegStop', 'ffmpegCancel'):
        job = JOBS.get(str(msg.get('id') or ''))
        if not job:
            return {'status': 'error', 'error': 'no such job'}
        stop_job(job, cancel=action == 'ffmpegCancel')
        return {'status': 'ok', 'id': job['id']}
    if action == 'diskSpace':
        directory = msg.get('dir') or default_download_dir()
        probe = directory
        while probe and not os.path.exists(probe):
            parent = os.path.dirname(probe)
            if parent == probe:
                break
            probe = parent
        usage = shutil.disk_usage(probe if probe and os.path.exists(probe) else os.path.expanduser('~'))
        return {'status': 'ok', 'free': usage.free, 'total': usage.total, 'dir': directory}
    if action == 'launch':
        method = launch(msg.get('command'))
        return {'status': 'launched', 'method': method}
    if action == 'download':
        cmd, tool = build_download_command(msg)
        method = launch(cmd, console=True)
        return {'status': 'launched', 'tool': tool, 'method': method}
    raise ValueError('unknown action: %r' % (action,))


def main():
    while True:
        msg = None
        try:
            msg = get_message()
            reply = handle(msg)
        except SystemExit:
            stop_all_jobs()
            raise
        except Exception as e:
            reply = {'status': 'error', 'error': str(e)}
        if isinstance(msg, dict) and msg.get('requestId') is not None:
            reply['requestId'] = msg['requestId']  # a port carries several requests
        send_message(reply)


if __name__ == '__main__':
    main()
