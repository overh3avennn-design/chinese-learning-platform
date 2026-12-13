import hashlib
import importlib.util
import io
import json
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import patch
from urllib.error import HTTPError

from pypdf import PdfWriter
from pypdf.generic import DecodedStreamObject, NameObject

spec = importlib.util.spec_from_file_location('scanner', Path(__file__).parents[1] / 'file-scanner/index.py')
scanner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(scanner)
ID = 'ad318982-00f2-4c24-bd44-37aa4aa07a95'
KEY = f'admin-scan-jobs/{ID}/8f29ac89-35a1-4c56-89fb-5dd6e870871c.json'
EVENT = {'messages': [{'details': {'bucket_id': scanner.BUCKET_NAME, 'object_id': KEY},
                       'event_metadata': {'event_type': 'yandex.cloud.events.storage.ObjectCreate'}}]}
CONTEXT = SimpleNamespace(token={'access_token': 'fixture'})


def response(data, **headers):
    result = io.BytesIO(data)
    result.headers = headers
    return result


class ScannerTriggerTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        writer = PdfWriter()
        page = writer.add_blank_page(20, 20)
        content = DecodedStreamObject()
        content.set_data(b'% test content\n' * 480000)
        page[NameObject('/Contents')] = writer._add_object(content)
        data = io.BytesIO()
        writer.write(data)
        cls.pdf = data.getvalue()
        assert len(cls.pdf) > scanner.PART
        cls.parts = [hashlib.sha256(cls.pdf[i:i + scanner.PART]).hexdigest()
                     for i in range(0, len(cls.pdf), scanner.PART)]

    def test_scans_and_copies_large_pdf_only_with_source_etag(self):
        for conflict in (False, True):
            with self.subTest(conflict=conflict):
                task = {'id': ID, 'size': len(self.pdf), 'format': 'pdf', 'parts': self.parts, 'token': 'lease'}
                destinations = []

                def route(req, **_):
                    destinations.append(req.full_url)
                    if req.full_url.endswith(KEY):
                        return response(json.dumps(task).encode())
                    if req.full_url == scanner.CALLBACK:
                        message = json.loads(req.data)
                        self.assertEqual(message['token'], 'lease')
                        if message.get('check'):
                            return response(b'{"active":true}')
                        if conflict:
                            self.assertIs(message['rejected'], True)
                            self.assertNotIn('sha256', message)
                        else:
                            self.assertEqual(message['sha256'], hashlib.sha256(self.pdf).hexdigest())
                        return response(b'{"recorded":true}')
                    if req.full_url.endswith('/document'):
                        return response(self.pdf, ETag='"aef9-2"')
                    self.assertIn('/verified/', req.full_url)
                    self.assertEqual(req.get_header('X-amz-copy-source-if-match'), '"aef9-2"')
                    if conflict:
                        raise HTTPError(req.full_url, 412, 'source changed', {}, None)
                    return response(b'<CopyObjectResult/>')

                with patch.object(scanner, 'urlopen', side_effect=route):
                    self.assertEqual(scanner.handler(EVENT, CONTEXT), {'recorded': True})
                self.assertEqual(len(destinations), 5)

    def test_old_lease_aborts_before_reading_any_document(self):
        task = {'id': ID, 'size': len(self.pdf), 'format': 'pdf', 'token': 'old', 'parts': self.parts}
        with patch.object(scanner, 'urlopen', side_effect=[response(json.dumps(task).encode()),
                                                         response(b'{"active":false}')]) as requests:
            self.assertEqual(scanner.handler(EVENT, CONTEXT), {'recorded': False})
        self.assertEqual(requests.call_count, 2)

    def test_ignores_events_outside_job_prefix(self):
        event = {'messages': [{'details': {'bucket_id': scanner.BUCKET_NAME, 'object_id': 'verified/file.pdf'},
                               'event_metadata': EVENT['messages'][0]['event_metadata']}]}
        with patch.object(scanner, 'urlopen') as requests:
            self.assertEqual(scanner.handler(event, CONTEXT), {'recorded': False})
        requests.assert_not_called()
