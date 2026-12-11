#!/usr/bin/env python3
"""Check a macOS tool package: one architecture, an old enough macOS target and
no load commands that point into the build machine.

    python3 tools-bundle/scripts/check-macho.py PACKAGE_DIR x86_64 11.0

With --includes, universal files pass when they include the architecture, and
only that architecture's slice is checked. --allow-load PREFIX accepts libraries
loaded from PREFIX (repeatable), for upstream programs known to use them.
"""
import subprocess
import sys
from pathlib import Path

MAGIC = {bytes.fromhex(value) for value in ['cffaedfe', 'cefaedfe', 'feedface', 'feedfacf', 'cafebabe', 'bebafeca']}


def version(value):
    parts = [int(part) for part in value.split('.')]
    return tuple(parts + [0] * (3 - len(parts)))


def output(*command):
    return subprocess.run(command, capture_output=True, text=True, check=True).stdout


def main():
    args, allowed = sys.argv[1:], ['/usr/lib/', '/System/Library/']
    while '--allow-load' in args:
        at = args.index('--allow-load')
        allowed.append(args[at + 1])
        del args[at:at + 2]
    includes = '--includes' in args
    root, arch, minimum = [Path(args[0]), *[value for value in args[1:] if value != '--includes'][:2]]
    problems, checked, newest = [], 0, (0, 0, 0)
    for path in sorted(root.rglob('*')):
        if path.is_symlink() or not path.is_file():
            continue
        with path.open('rb') as stream:
            if stream.read(4) not in MAGIC:
                continue
        checked += 1
        archs = output('lipo', '-archs', str(path)).split()
        if (arch not in archs) if includes else (archs != [arch]):
            problems.append(f'{path}: architectures {archs}')
        slice_args = ['-arch', arch] if len(archs) > 1 and arch in archs else []
        lines = [line.strip() for line in output('otool', *slice_args, '-l', str(path)).splitlines()]
        targets = [line.split()[1] for line in lines if line.startswith('minos ')]
        targets += [lines[i + 2].split()[1] for i, line in enumerate(lines)
                    if line == 'cmd LC_VERSION_MIN_MACOSX' and i + 2 < len(lines) and lines[i + 2].startswith('version ')]
        if not targets:
            problems.append(f'{path}: no macOS target recorded')
        for target in targets:
            newest = max(newest, version(target))
            if version(target) > version(minimum):
                problems.append(f'{path}: targets macOS {target}, newer than {minimum}')
        for line in output('otool', *slice_args, '-L', str(path)).splitlines()[1:]:
            name = line.strip().split(' (')[0]
            if name.startswith('/') and not name.startswith(tuple(allowed)):
                problems.append(f'{path}: loads {name}')
    print(f'Checked {checked} Mach-O files: all {"include " if includes else ""}{arch}, newest target macOS {".".join(map(str, newest))}')
    if not checked:
        problems.append('No Mach-O files found')
    if problems:
        print('\n'.join(problems))
        sys.exit(1)


if __name__ == '__main__':
    main()
