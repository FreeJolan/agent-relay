#!/usr/bin/env python3
"""Mirror an official Agent Relay release. Only verified files become visible to Nginx."""
import hashlib
import json
import os
import re
from pathlib import Path
from urllib.request import urlopen

SITE = os.environ.get('AGENT_RELAY_SITE_URL', 'https://agent-relay.site').rstrip('/')
ROOT = Path('/var/lib/agent-relay-downloads/dl')
VERSION = r'[0-9]+\.[0-9]+\.[0-9]+'
MAX_APK = 256 * 1024 * 1024


def verified(path, size, digest):
    if not path.is_file() or path.stat().st_size != size:
        return False
    sha = hashlib.sha256()
    with path.open('rb') as source:
        for chunk in iter(lambda: source.read(256 * 1024), b''):
            sha.update(chunk)
    return sha.hexdigest() == digest


def download(url, path, size, digest):
    tmp = path.with_suffix('.partial')
    try:
        with urlopen(url, timeout=45) as response, tmp.open('wb') as out:
            for chunk in iter(lambda: response.read(256 * 1024), b''):
                if out.tell() + len(chunk) > size:
                    raise ValueError('Response too large')
                out.write(chunk)
        if not verified(tmp, size, digest):
            raise ValueError('Size or SHA-256 mismatch')
        tmp.replace(path)
    finally:
        tmp.unlink(missing_ok=True)


def mirror(root=ROOT, site=SITE):
    if not re.fullmatch(r'https://[A-Za-z0-9.-]+(?::[0-9]+)?', site):
        raise ValueError('Expected an HTTPS origin')
    with urlopen(site + '/dl/latest.json', timeout=15) as res:
        data = res.read(1024 * 1024)
    manifest = json.loads(data)
    version, apk = manifest['version'], manifest['android']
    size, digest = apk['size'], apk['sha256']
    if not re.fullmatch(VERSION, version) or type(size) is not int or not 0 < size <= MAX_APK:
        raise ValueError('Unexpected release')
    if not re.fullmatch(r'[a-f0-9]{64}', digest):
        raise ValueError('Missing or invalid SHA-256')
    root.mkdir(parents=True, exist_ok=True)
    target = root / ('agent-relay-' + version + '.apk')
    latest = root / 'latest.json'
    if not verified(target, size, digest):
        download(site + '/dl/' + target.name, target, size, digest)
    elif latest.is_file() and latest.read_bytes() == data:
        return
    tmp = latest.with_suffix('.partial')
    tmp.write_bytes(data)
    tmp.replace(latest)
    print('Verified', target.name, size, 'bytes')
    # Keep the previous release available for downloads already in progress.
    older = [p for p in root.glob('agent-relay-*.apk') if p != target and re.fullmatch(r'agent-relay-' + VERSION + r'\.apk', p.name)]
    for path in sorted(older, key=lambda p: p.stat().st_mtime, reverse=True)[1:]:
        path.unlink()


if __name__ == '__main__':
    mirror()
