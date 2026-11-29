"""A stand-in for ffmpeg in tests/host.test.js (Engine C).

`-h full` lists options like a stock build (no vid-downloader patches). Otherwise it reads the
inputs (`-i`, local files are copied into the output), writes `-progress pipe:2` lines to stderr
and the output file (the last argument). FAKE_FFMPEG_STEPS steps of 0.1 s; "q" on stdin finishes
early (as ffmpeg does). The arguments are recorded in <output>.args.json.
"""
import json
import os
import sys
import threading
import time

args = sys.argv[1:]
if args[:3] == ['-hide_banner', '-h', 'full'] or args == ['-h', 'full']:
    for name in ('i', 'y', 'f', 'c', 'map', 'headers', 'progress', 'reconnect', 'reconnect_streamed',
                 'reconnect_delay_max', 'allowed_extensions', 'protocol_whitelist', 'seekable', 'rw_timeout'):
        print('  -%s <string>   test option' % name)
    sys.exit(0)

out = args[-1]
inputs = [args[i + 1] for i, a in enumerate(args[:-1]) if a == '-i']
steps = int(os.environ.get('FAKE_FFMPEG_STEPS', '5'))
stop = threading.Event()


def read_stdin():
    try:
        while True:
            c = sys.stdin.read(1)
            if not c or c == 'q':
                break
    finally:
        stop.set()


threading.Thread(target=read_stdin, daemon=True).start()
with open(out + '.args.json', 'w', encoding='utf-8') as f:
    json.dump(args, f)
data = []
for src in inputs:
    if os.path.exists(src):
        with open(src, encoding='utf-8') as f:
            data.append(f.read())
    else:
        data.append(src)
if os.environ.get('FAKE_FFMPEG_FAIL'):
    sys.stderr.write('[hls @ 0x1] HTTP error 404 Not Found\n')
    sys.stderr.flush()
    sys.exit(1)
size = 0
for n in range(steps):
    if stop.is_set():
        break
    size += 1000
    sys.stderr.write('frame=%d\nout_time_us=%d\ntotal_size=%d\nspeed=2.0x\nprogress=continue\n' % (n, (n + 1) * 1000000, size))
    sys.stderr.flush()
    time.sleep(0.1)
with open(out, 'w', encoding='utf-8') as f:
    f.write('\n'.join(data) or 'media')
sys.stderr.write('progress=end\n')
sys.stderr.flush()
