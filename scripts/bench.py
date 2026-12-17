"""Measure ull's PTY output, not the terminal emulator's display latency."""

import argparse
import fcntl
import json
import os
import pty
import re
import select
import struct
import subprocess
import tempfile
import termios
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser()
parser.add_argument('--rtt', type=int, default=0, help='simulated round-trip latency in ms')
parser.add_argument('--check', action='store_true', help='fail on missing frames or excessive redraw traffic')
args = parser.parse_args()


def measure(folder):
    master, slave = pty.openpty()
    fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack('HHHH', 40, 144, 0, 0))
    env = {**os.environ, 'TERM': 'xterm-ghostty', 'COLORTERM': 'truecolor'}
    for key in ('STY', 'TMUX'):
        env.pop(key, None)
    started = time.monotonic()
    process = subprocess.Popen([ROOT / 'ull', folder], stdin=slave, stdout=slave, stderr=slave, env=env)
    os.close(slave)
    results = {}

    def collect(label, duration, command=None):
        start = started if command is None else time.monotonic()
        if command:
            time.sleep(args.rtt / 2000)
            os.write(master, command)
        until = time.monotonic() + duration
        data, first = bytearray(), None
        probe = pixels = False
        while time.monotonic() < until:
            if not select.select([master], [], [], max(0, until - time.monotonic()))[0]:
                break
            data.extend(os.read(master, 65536))
            if first is None and b'\x1b[?2026h' in data:
                first = round((time.monotonic() - start) * 1000 + (args.rtt / 2 if command else 0), 1)
            if not probe and b'i=74163,' in data:
                os.write(master, b'\x1b_Gi=74163;OK\x1b\\')
                probe = True
            if not pixels and b'\x1b[16t' in data:
                os.write(master, b'\x1b[6;24;12t')
                pixels = True
        results[label] = {'first_ms': first, 'bytes': len(data), 'frames': data.count(b'\x1b[?2026h'), 'uploads': data.count(b'a=t,f=32')}
        return data

    def resize(label, x, y, dx, dy):
        collect(label + '_press', .06, f'\x1b[<0;{x};{y}M'.encode())
        drag = collect(label + '_drag', .10, f'\x1b[<32;{x + dx};{y + dy}M'.encode())
        release = collect(label + '_release', .12, f'\x1b[<0;{x + dx};{y + dy}m'.encode())
        if args.check:
            assert b'a=p,' in drag and b'a=t,' not in drag and b'sample-' not in drag, label
            assert b'a=d,' in release and b'\x1b[?2026h' in release, label

    try:
        startup = collect('startup', 1)
        collect('scroll', .22, b'\x1b[<65;10;10M')
        collect('reverse', .22, b'\x1b[<64;10;10M')
        resize('divider', 36, 10, 8, 0)
        resize('changes', 10, 22, 0, 3)
        collect('columns', .25, b'\x02p\x1b')
        collect('column_scroll', .22, b'\x1b[<65;10;10M')
        collect('column_reverse', .22, b'\x1b[<64;10;10M')
        resize('column', 25, 10, 4, 0)
        collect('open', .30, b'\x1b[<0;7;3M\x1b[<0;7;3m')
        resize('preview', 29, 10, 4, 0)
        collect('editor', .20, b' ')
        collect('text_scroll', .20, b'\x1b[<65;90;15M')
        status = Path(f'/proc/{process.pid}/status')
        if status.exists():
            results['rss_mib'] = round(int(re.search(r'VmRSS:\s+(\d+)', status.read_text())[1]) / 1024, 1)
        idle = Path(f'/proc/{process.pid}/stat')
        if idle.exists():
            def ticks():
                return sum(map(int, idle.read_text().split()[13:15]))
            collect('settle', .7, b'')
            before = ticks()
            collect('idle', 1.0, b'')
            results['idle_cpu_percent'] = round(100 * (ticks() - before) / os.sysconf('SC_CLK_TCK'), 1)
        print(json.dumps(results, indent=2))
        if args.check:
            assert b'a=t,f=32,o=z' in startup
            for key in ('startup', 'scroll', 'divider_release', 'column_scroll', 'text_scroll'):
                assert results[key]['frames'] and results[key]['first_ms'] < 800 + args.rtt, key
            assert results['column_reverse']['uploads'] == 0
            assert results['column_scroll']['bytes'] < 16000
    finally:
        os.write(master, b'\x04')
        try:
            process.wait(timeout=3)
        finally:
            os.close(master)
        assert process.returncode == 0


with tempfile.TemporaryDirectory() as path:
    folder = Path(path)
    for i in range(256):
        (folder / f'sample-{i:04d}.py').write_text(''.join(f'item_{j} = {i + j}\n' for j in range(150)))
    measure(folder)
