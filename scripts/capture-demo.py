"""Capture the website demo from the real terminal app in a temporary Git project."""

import base64
import fcntl
import html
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


class Screen:
    def __init__(self, columns, rows):
        self.columns, self.rows = columns, rows
        self.x = self.y = 0
        self.fg, self.bg, self.bold = '#e1e6eb', '#101216', False
        self.underline = False
        self.images, self.placements = {}, {}
        self.transfer = None
        self.clear()

    def clear(self):
        self.grid = [[(' ', self.fg, self.bg, False, False) for _ in range(self.columns)] for _ in range(self.rows)]

    def kitty(self, match):
        command, _, data = match[1].partition(';')
        keys = dict(item.split('=', 1) for item in command.split(',') if '=' in item)
        if keys.get('a') == 't' and keys.get('f') == '32':
            self.transfer = (int(keys['i']), int(keys['s']), int(keys['v']), '')
        if self.transfer and (keys.get('a') == 't' or 'a' not in keys):
            image_id, width, height, payload = self.transfer
            payload += data
            if keys.get('m') == '1':
                self.transfer = (image_id, width, height, payload)
            else:
                self.images[image_id] = png_uri(width, height, base64.b64decode(payload))
                self.transfer = None
        if keys.get('a') == 'p' and keys.get('r') == '1':
            self.placements[int(keys['i'])] = int(keys['c'])
        return ''

    def feed(self, output):
        tokens = re.compile(r'\x1b\[([0-?]*)([ -/]*)([@-~])|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[()][A-Za-z0-9]|(.)', re.S)
        output = re.sub(r'\x1b_G([^\x1b]*)\x1b\\', self.kitty, output.decode('utf-8', 'replace'))
        for match in tokens.finditer(output):
            params, _, command, char = match.groups()
            if char is not None:
                if char == '\r':
                    self.x = 0
                elif char == '\n':
                    self.y += 1
                elif 0x300 <= ord(char) <= 0x36f:
                    continue  # Ignore the sprites' placement diacritics.
                elif ord(char) >= 32 and 0 <= self.y < self.rows and 0 <= self.x < self.columns:
                    self.grid[self.y][self.x] = (char, self.fg, self.bg, self.bold, self.underline)
                    self.x += 1
            elif params is not None and not params.startswith('?'):
                values = [int(n) if n.isdigit() else 0 for n in params.split(';')]
                n = values[0] or 1
                if command in 'Hf':
                    self.y = n - 1
                    self.x = (values[1] or 1) - 1 if len(values) > 1 else 0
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
                        value = values[i]
                        i += 1
                        if value == 0:
                            self.fg, self.bg, self.bold = '#e1e6eb', '#101216', False
                            self.underline = False
                        elif value == 4:
                            self.underline = True
                        elif value == 24:
                            self.underline = False
                        elif value == 1:
                            self.bold = True
                        elif value == 22:
                            self.bold = False
                        elif value in (38, 48) and values[i:i+1] == [2] and i + 3 < len(values):
                            color = '#' + ''.join(f'{v:02x}' for v in values[i+1:i+4])
                            if value == 38:
                                self.fg = color
                            else:
                                self.bg = color
                            i += 4
                        elif value == 39:
                            self.fg = '#e1e6eb'
                        elif value == 49:
                            self.bg = '#101216'

    def svg(self):
        cell_w, cell_h = 8.5, 17
        fragments = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {self.columns * cell_w:g} {self.rows * cell_h}">']
        for y, row in enumerate(self.grid):
            x = 0
            while x < len(row):
                bg = row[x][2]
                end = x + 1
                while end < len(row) and row[end][2] == bg:
                    end += 1
                fragments.append(f'<rect x="{x * cell_w:g}" y="{y * cell_h}" width="{(end - x) * cell_w:g}" height="{cell_h}" fill="{bg}" shape-rendering="crispEdges"/>')
                x = end
            for col, (char, fg, *_) in enumerate(row):
                if char != '\U0010eeee' or (col and row[col - 1][:2] == (char, fg)):
                    continue
                image_id = int(fg[1:], 16)
                if image_id in self.images and image_id in self.placements:
                    width = self.placements[image_id] * cell_w
                    fragments.append(f'<image x="{col * cell_w:g}" y="{y * cell_h}" width="{width:g}" height="{cell_h}" preserveAspectRatio="none" href="{self.images[image_id]}"/>')
            x = 0
            while x < len(row):
                _, fg, _, bold, underline = row[x]
                end = x + 1
                while end < len(row) and (row[end][1], *row[end][3:]) == (fg, bold, underline):
                    end += 1
                snippet = ''.join(c for c, *_ in row[x:end]).replace('\U0010eeee', ' ').rstrip()
                if snippet == '⛶':
                    # Draw the captured fullscreen glyph where browser fonts lack it.
                    fragments.append(f'<path d="M1 6V3h2m2 0h2v3M1 8v3h2m2 0h2V8" transform="translate({x * cell_w:g} {y * cell_h:g})" stroke="{fg}" fill="none"/>')
                elif snippet.strip():
                    weight = ' font-weight="700"' if bold else ''
                    decoration = ' text-decoration="underline"' if underline else ''
                    fragments.append(f'<text xml:space="preserve" x="{x * cell_w:g}" y="{y * cell_h + 13}" fill="{fg}"{weight}{decoration} font-size="13" font-family="ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" textLength="{len(snippet) * cell_w:g}" lengthAdjust="spacingAndGlyphs">{html.escape(snippet)}</text>')
                x = end
        return '\n'.join(fragments + ['</svg>', ''])


def png_uri(width, height, pixels):
    def chunk(tag, data):
        return struct.pack('>I', len(data)) + tag + data + struct.pack('>I', zlib.crc32(tag + data))
    stride = width * 4
    rows = b''.join(b'\0' + pixels[i:i + stride] for i in range(0, len(pixels), stride))
    png = b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', width, height, 8, 6, 0, 0, 0))
    png += chunk(b'IDAT', zlib.compress(rows)) + chunk(b'IEND', b'')
    return 'data:image/png;base64,' + base64.b64encode(png).decode('ascii')


repo = Path(__file__).resolve().parents[1]
output = repo / 'site/demo'
output.mkdir(exist_ok=True)
with tempfile.TemporaryDirectory() as tmp:
    project = Path(tmp) / 'forecast'
    (project / 'src').mkdir(parents=True)
    (project / 'tests').mkdir()
    (project / 'README.md').write_text('# forecast\n')
    (project / 'tests/test_forecast.py').write_text('from src.forecast import forecast\n')
    target = project / 'src/forecast.py'
    target.write_text('from urllib.error import URLError\n\n\nclass ForecastUnavailable(Exception):\n    pass\n\n\ndef forecast(client, location):\n    response = client.get(location)\n    return response.json()["forecast"]\n\n\ndef daily(client, location):\n    return forecast(client, location)["days"]\n')
    subprocess.run(['git', 'init', '-q', '-b', 'main', project], check=True)
    subprocess.run(['git', '-C', project, '-c', 'user.name=Demo', '-c', 'user.email=demo@example.invalid', 'add', '.'], check=True)
    subprocess.run(['git', '-C', project, '-c', 'user.name=Demo', '-c', 'user.email=demo@example.invalid', '-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Initial forecast client'], check=True)
    screen = Screen(104, 21)
    master, slave = pty.openpty()
    fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack('HHHH', screen.rows, screen.columns, 0, 0))
    env = {**os.environ, 'TERM': 'xterm-kitty'}
    for key in ('TMUX', 'STY'):
        env.pop(key, None)
    viewer = subprocess.Popen([repo / 'ull', project], stdin=slave, stdout=slave, stderr=slave, env=env, cwd=project)
    os.close(slave)

    answered = False

    def read(seconds):
        global answered
        end = time.monotonic() + seconds
        output = bytearray()
        while (left := end - time.monotonic()) > 0 and select.select([master], [], [], left)[0]:
            output.extend(os.read(master, 65536))
            if not answered and b'\x1b_Gi=74163,' in output:
                os.write(master, b'\x1b_Gi=74163;OK\x1b\\')
                answered = True
        screen.feed(output)

    def rows():
        return [''.join(c for c, *_ in row) for row in screen.grid]

    def click(x, y):
        os.write(master, f'\x1b[<0;{x};{y}M\x1b[<0;{x};{y}m'.encode())
        read(.35)

    def capture(name):
        (output / f'{name}.svg').write_text(screen.svg())

    try:
        read(.85)
        assert screen.images and screen.placements, 'The Kitty probe did not activate graphics.'
        capture('tree')
        click(5, 3)  # Expand src/.
        capture('expanded')
        click(8, 4)  # Open forecast.py from Project.
        assert any('def forecast' in row for row in rows())
        capture('project')

        (project / 'tests/test_forecast.py').write_text('from src.forecast import forecast, ForecastUnavailable\n')
        target.write_text(target.read_text().replace(
            '    response = client.get(location)',
            '    try:\n        response = client.get(location, timeout=5)\n    except URLError as error:\n        raise ForecastUnavailable from error',
        ))
        read(.6)
        assert any('test_forecast.py' in row for row in rows())
        capture('changes')

        first_change = next(i for i, line in enumerate(rows()) if 'Changes' in line) + 1
        row = next(i for i in range(first_change, screen.rows) if 'forecast.py' in rows()[i][:27] and 'test_forecast.py' not in rows()[i][:27])
        click(7, row + 1)
        added = 'response = client.get(location, timeout='
        row = next(i for i, line in enumerate(rows()) if '+' in line and added in line)
        capture('diff')
        os.write(master, f'\x1b[<35;70;{row + 1}M'.encode())
        read(.2)
        capture('jump')
        click(70, row + 1)
        assert any(added in row and '+' not in row for row in rows())
        capture('edit')

        os.write(master, b'\x02')  # Ctrl+B opens Prefix.
        read(.35)
        prefix = '\n'.join(rows())
        assert 'Go to line' in prefix and 'Find' in prefix
        capture('prefix')

        os.write(master, b'/timeout')
        read(.45)
        assert any('Find: timeout' in line for line in rows())
        capture('find')

        os.write(master, b'\rp')  # Accept Find, then toggle Columns in Prefix.
        read(.45)
        assert any('Space' in line and 'Rename' in line for line in rows())
        capture('columns')
    finally:
        viewer.terminate()
        viewer.wait(timeout=2)
        os.close(master)
