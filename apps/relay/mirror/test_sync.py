import hashlib
import io
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import sync


def release(version, body):
    return json.dumps({'version': version, 'android': {
        'size': len(body), 'sha256': hashlib.sha256(body).hexdigest(),
    }}).encode()


class MirrorTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.latest = self.root / 'latest.json'

    def run_sync(self, manifest, body=None):
        responses = [io.BytesIO(manifest)]
        if body is not None:
            responses.append(io.BytesIO(body))
        with patch('sync.urlopen', side_effect=responses) as fetch:
            sync.mirror(self.root, 'https://origin.example')
            return fetch.call_count

    def test_sync_skips_good_files_repairs_corruption_and_keeps_previous(self):
        first = release('1.0.0', b'abc')
        self.assertEqual(self.run_sync(first, b'abc'), 2)
        self.assertEqual(self.run_sync(first), 1)
        apk = self.root / 'agent-relay-1.0.0.apk'
        apk.write_bytes(b'bad')
        self.assertEqual(self.run_sync(first, b'abc'), 2)
        self.assertEqual(apk.read_bytes(), b'abc')
        for v in ['1.0.1', '1.0.2']:
            self.run_sync(release(v, b'next'), b'next')
        self.assertEqual(sorted(p.name for p in self.root.glob('*.apk')),
                         ['agent-relay-1.0.1.apk', 'agent-relay-1.0.2.apk'])

    def test_bad_response_leaves_old_manifest_intact(self):
        old = release('1.0.0', b'old')
        self.run_sync(old, b'old')
        for body in [b'tr', b'wrong digest', b'bad']:
            with self.assertRaises(ValueError):
                self.run_sync(release('1.0.1', b'new'), body)
            self.assertEqual(self.latest.read_bytes(), old)
            self.assertFalse((self.root / 'agent-relay-1.0.1.apk').exists())
            self.assertFalse(list(self.root.glob('*.partial')))

    def test_rejects_paths_and_invalid_hashes(self):
        for data in [release('../../elsewhere', b'x'), release('1.0.0', b''), b'{"version":"1.0.0","android":{"size":1,"sha256":"oops"}}']:
            with self.assertRaises(ValueError):
                self.run_sync(data)
        self.assertFalse(self.latest.exists())
