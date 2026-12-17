"""Record real ull ANSI streams at two terminal sizes. Run after npm run build."""

import base64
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
import zlib
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / 'site/terminal'
VENDOR = ROOT / 'node_modules/@xterm/xterm'
CSI = re.compile(r'\x1b\[([0-?]*)([ -/]*)([@-~])|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[()][A-Za-z0-9]|(\U0010eeee..|.)', re.S)
APC = re.compile(r'\x1b_G([^\x1b]*)\x1b\\')
PLACEHOLDER = re.compile(r'\U0010eeee..')
TUI_IMAGES = ROOT / 'node_modules/tui/dist/draw/image.js'
DIACRITICS = {chr(int(code, 16)): index for index, code in enumerate(
    re.findall(r'0x[0-9a-f]+', TUI_IMAGES.read_text().split('const DIACRITICS = [')[1].split('];')[0])
)}


class Recording:
    def __init__(self, process, master, cols, rows):
        self.process, self.master = process, master
        self.cols, self.rows = cols, rows
        self.events = []
        self.x = self.y = self.fg = 0
        self.images, self.sizes = {}, {}
        self.transfer = None
        self.answered = False
        self.clear()

    def clear(self):
        self.grid = [[' '] * self.cols for _ in range(self.rows)]
        self.tiles = {}

    def kitty(self, match):
        command, _, data = match[1].partition(';')
        fields = dict(part.split('=', 1) for part in command.split(','))
        action = fields.get('a')
        if action == 't' and fields.get('f') == '32':
            self.compressed = fields.get('o') == 'z'
            self.transfer = (int(fields['i']), int(fields['s']), int(fields['v']), '')
        if self.transfer and action in ('t', None):
            image, width, height, payload = self.transfer
            payload += data
            if fields.get('m') == '1':
                self.transfer = (image, width, height, payload)
            else:
                if self.compressed:
                    payload = base64.b64encode(zlib.decompress(base64.b64decode(payload))).decode()
                self.images[image] = [width, height, payload]
                self.transfer = None
        if action == 'p' and fields.get('U') == '1':
            self.sizes[int(fields['i'])] = (int(fields['c']), int(fields['r']))
        return ''

    def read(self, seconds=.22):
        # Read through a quiet period to keep each action's ANSI updates together.
        deadline = time.monotonic() + seconds
        output = bytearray()
        while (remaining := deadline - time.monotonic()) > 0 and select.select([self.master], [], [], remaining)[0]:
            output.extend(os.read(self.master, 65536))
            if not self.answered and b'\x1b_Gi=74163,' in output:
                os.write(self.master, b'\x1b_Gi=74163;OK\x1b\\')
                self.answered = True
        stream = APC.sub(self.kitty, output.decode())
        if not stream:
            return
        previous = self.tiles.copy()
        for match in CSI.finditer(stream):
            params, _, command, char = match.groups()
            if char == '\r':
                self.x = 0
            elif char == '\n':
                self.y += 1
            elif char and char >= ' ' and 0 <= self.y < self.rows and 0 <= self.x < self.cols:
                cell = (self.x, self.y)
                if char.startswith('\U0010eeee'):
                    cols, rows = self.sizes[self.fg]
                    self.tiles[cell] = (self.fg, DIACRITICS[char[2]], DIACRITICS[char[1]], cols, rows)
                    char = ' '
                else:
                    self.tiles.pop(cell, None)
                self.grid[self.y][self.x] = char
                self.x += 1
            elif params is not None and not params.startswith('?'):
                values = [int(n) if n.isdigit() else 0 for n in params.split(';')]
                n = values[0] or 1
                if command in 'Hf':
                    self.y, self.x = n - 1, (values[1] or 1) - 1 if len(values) > 1 else 0
                elif command == 'G':
                    self.x = n - 1
                elif command == 'd':
                    self.y = n - 1
                elif command == 'C':
                    self.x += n
                elif command == 'D':
                    self.x -= n
                elif command == 'A':
                    self.y -= n
                elif command == 'B':
                    self.y += n
                elif command == 'J' and n == 2:
                    self.clear()
                elif command == 'm':
                    i = 0
                    while i < len(values):
                        code = values[i]
                        if code in (38, 48, 58) and values[i+1:i+2] == [2] and i + 4 < len(values):
                            if code == 38:
                                red, green, blue = values[i+2:i+5]
                                self.fg = (red << 16) | (green << 8) | blue
                            i += 5
                        elif code in (38, 48, 58) and values[i+1:i+2] == [5]:
                            i += 3
                        else:
                            if code in (0, 39):
                                self.fg = 0
                            i += 1
        event = ['ansi', PLACEHOLDER.sub(' ', stream)]
        if previous != self.tiles:
            event.append([[*cell, *tile] for cell, tile in self.tiles.items()])
        self.events.append(event)

    def row(self, predicate, start=1):
        return next(i for i, line in enumerate(self.grid, 1) if i >= start and predicate(''.join(line)))

    def hold(self, milliseconds):
        self.events.append(['hold', milliseconds])

    def key(self, data, pause=0):
        os.write(self.master, data)
        self.read()
        if pause:
            self.hold(pause)

    def point(self, x, y, click=False):
        self.events.append(['pointer', x, y])
        self.key(f'\x1b[<35;{x};{y}M'.encode(), 160)
        if click:
            self.events.append(['click'])
            self.key(f'\x1b[<0;{x};{y}M\x1b[<0;{x};{y}m'.encode())


def scenes(recording, project):
    """Edit this timeline to add actions and pauses; all UI output comes from ull."""
    r = recording
    r.read(.65)
    assert r.tiles and r.images, 'ull did not activate Kitty Graphics'
    r.hold(950)
    r.key(b'\x02', 1250)
    r.key(b'p', 1100)
    r.key(b'\x1b', 280)
    for name in ('src', 'relay', 'http', 'forecast.py'):
        entry = re.compile(r'(?<!\S)' + re.escape(name) + r'(?=\s)')
        row = r.row(entry.search, start=3)
        column = entry.search(''.join(r.grid[row - 1])).start() + 2
        r.point(column, row, click=True)
        r.hold(520)
    r.row(lambda line: 'forecast.py' in line and 'Preview' in line)
    r.hold(750)
    r.key(b' ', 1450)
    r.row(lambda line: 'forecast.py' in line and 'Preview' not in line, start=2)

    target = project / 'src/relay/http/forecast.py'
    target.write_text(target.read_text().replace('get(url)', 'get(url, timeout=5)').replace(
        'return max(temp for _, temp in hourly(city))',
        'temps = [temp for _, temp in hourly(city)]\n    return max(temps, default=None)',
    ))
    (project / 'tests/test_client.py').write_text('from relay.http.forecast import forecast, high\n')
    r.read(.65)
    r.hold(800)
    r.point(8, r.row(lambda line: 'M forecast.py' in line[:18]), click=True)
    r.hold(2000)
    poster = len(r.events)
    diff = r.row(lambda line: '+' in line and 'get(url' in line)
    r.point(''.join(r.grid[diff - 1]).index('get(url') + 1, diff, click=True)
    r.hold(1000)
    r.key(b'\x02', 1550)
    r.key(b'/')
    for i, letter in enumerate(b'timeout'):
        r.key(bytes([letter]), (95, 155, 110)[i % 3])
    r.hold(1150)
    r.key(b'\r', 1100)
    r.key(b'\x1b')
    r.key(b'\x1b[F\x1b[D\x7f8', 1250)
    r.row(lambda line: 'Unsaved' in line)
    r.key(b'\x02', 1450)
    r.key(b's', 1750)
    assert 'get(url, timeout=8)' in target.read_text(), 'The edited timeout was not saved'
    r.events.append(['pointer'])
    r.hold(5500)
    return poster


def fixture(project):
    samples = {
        'README.md': '# Relay\n\nHTTP client and cache for regional weather forecasts.\n',
        'pyproject.toml': '[project]\nname = "weather-relay"\nversion = "0.8.0"\nrequires-python = ">=3.12"\n',
        'Makefile': 'test:\n\tpytest -q\n',
        'compose.yaml': 'services:\n  cache:\n    image: redis:7-alpine\n',
        'configs/default.toml': '[http]\ntimeout = 5\n',
        'docs/api.md': '# Forecast API\n\nEndpoints return hourly observations.\n',
        'docs/development.md': '# Development\n\nRun the test suite with pytest.\n',
        'scripts/check.sh': '#!/bin/sh\nexec pytest -q\n',
        'src/relay/__init__.py': '',
        'src/relay/cache/store.py': 'TTL_SECONDS = 300\n',
        'src/relay/config/load.py': 'from tomllib import load\n',
        'src/relay/http/__init__.py': '',
        'src/relay/http/transport.py': 'from requests import Session\n\n\ndef connect():\n    return Session()\n',
        'tests/test_cache.py': 'from relay.cache.store import TTL_SECONDS\n',
        'tests/test_client.py': 'from relay.http.forecast import forecast\n',
    }
    for name, source in samples.items():
        path = project / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(source)
    (project / 'src/relay/http/forecast.py').write_text('''from datetime import datetime
from requests import get


BASE_URL = 'https://weather.example'


def forecast(city):
    url = f'{BASE_URL}/{city}'
    r = get(url)
    r.raise_for_status()
    return r.json()["forecast"]


def hourly(city):
    for item in forecast(city):
        yield item["time"], item["temp"]


def high(city):
    return max(temp for _, temp in hourly(city))


def timestamp():
    return datetime.now().isoformat()
''')
    git = ['git', '-C', project, '-c', 'user.name=Demo', '-c', 'user.email=demo@example.invalid',
           '-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false']
    for args in (['init', '-qb', 'main'], ['add', '.'], ['commit', '-qm', 'Initial forecast client']):
        subprocess.run(git + args, check=True)


def record(cols, rows):
    with tempfile.TemporaryDirectory() as home:
        project = Path(home) / 'relay'
        fixture(project)
        master, slave = pty.openpty()
        fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack('HHHH', rows, cols, 0, 0))
        env = {**os.environ, 'TERM': 'xterm-256color', 'HOME': home}
        for key in ('TMUX', 'STY'):
            env.pop(key, None)
        process = subprocess.Popen([ROOT / 'ull', project], stdin=slave, stdout=slave, stderr=slave, env=env, cwd=project)
        os.close(slave)
        try:
            recording = Recording(process, master, cols, rows)
            poster = scenes(recording, project)
            return dict(cols=cols, rows=rows, poster=poster, events=recording.events, images=recording.images)
        finally:
            process.terminate()
            process.wait(timeout=3)
            os.close(master)


if __name__ == '__main__':
    OUTPUT.mkdir(exist_ok=True)
    for name, size in [('wide', (152, 36)), ('compact', (68, 28))]:
        data = json.dumps(record(*size), ensure_ascii=False, separators=(',', ':'))
        (OUTPUT / f'{name}.json').write_text(data + '\n', encoding='utf-8')
    for source, target in [('lib/xterm.mjs', 'xterm.mjs'), ('css/xterm.css', 'xterm.css'), ('LICENSE', 'LICENSE')]:
        text = (VENDOR / source).read_text()
        (OUTPUT / target).write_text(re.sub(r'\n//# sourceMappingURL=.*', '', text))
