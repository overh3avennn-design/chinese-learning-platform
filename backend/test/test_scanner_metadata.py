import hashlib
import importlib.util
import io
from pathlib import Path
import unittest
import zipfile


scanner_path = Path(__file__).resolve().parents[1] / "file-scanner/index.py"
spec = importlib.util.spec_from_file_location("file_scanner_metadata", scanner_path)
scanner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(scanner)


class ScannerMetadataTest(unittest.TestCase):
    def examine(self, content, format):
        evidence = {}
        digest = hashlib.sha256(content).hexdigest()
        self.assertEqual(scanner.scan(io.BytesIO(content), len(content), format, [digest], evidence), digest)
        self.assertEqual(evidence.pop("md5"), hashlib.md5(content, usedforsecurity=False).hexdigest())
        return evidence

    def test_mp3_requires_complete_frames(self):
        header = b"ID3\x03" + bytes(6)
        frame = b"\xff\xfb\x90\x00" + bytes(413)
        valid = header + frame * 3
        self.assertEqual(self.examine(valid, "mp3"), {})
        for invalid in (header, valid[:-1], valid + b"junk", header + b"PK" + frame * 3):
            with self.assertRaises(ValueError):
                self.examine(invalid, "mp3")

    def test_verified_docx_metadata_and_short_excerpt(self):
        buffer = io.BytesIO()
        with zipfile.ZipFile(buffer, "w") as archive:
            archive.writestr("[Content_Types].xml", "<Types/>")
            archive.writestr("docProps/core.xml", '''<core xmlns:dc="urn:dc">
                <dc:title>Упражнения HSK 5</dc:title>
                <dc:creator>Автор из метаданных</dc:creator>
                <dc:language>ru</dc:language></core>''')
            archive.writestr("word/document.xml", '<w:document xmlns:w="urn:word"><w:t>练习</w:t></w:document>')
        evidence = self.examine(buffer.getvalue(), "docx")
        self.assertEqual(evidence, {"title":"Упражнения HSK 5","author":"Автор из метаданных","language":"ru","text":"练习"})

    def test_hyperlinks_are_not_external_templates(self):
        for kind in ("hyperlink", "attachedTemplate"):
            data = io.BytesIO()
            with zipfile.ZipFile(data, "w") as archive:
                archive.writestr("[Content_Types].xml", "<Types/>")
                archive.writestr("word/document.xml", "<document/>")
                archive.writestr("word/_rels/document.xml.rels", f'<Relationship TargetMode="External" Target="https://example.org/" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/{kind}"/>')
            if kind == "hyperlink":
                self.examine(data.getvalue(), "docx")
            else:
                with self.assertRaisesRegex(ValueError, "office_external"):
                    self.examine(data.getvalue(), "docx")

    def test_pdf_local_page_is_safe_but_javascript_is_blocked(self):
        from pypdf import PdfWriter
        for active in (False, True):
            writer = PdfWriter()
            writer.add_blank_page(200, 200)
            writer.open_destination = 0
            if active:
                writer.add_js("void(0)")
            data = io.BytesIO()
            writer.write(data)
            if active:
                with self.assertRaisesRegex(ValueError, "pdf_active"):
                    self.examine(data.getvalue(), "pdf")
            else:
                self.examine(data.getvalue(), "pdf")

    def test_c2pa_exception_is_narrow_and_still_scans_actions(self):
        from pypdf import PdfWriter
        from pypdf.generic import ArrayObject, NameObject

        def box(kind, data):
            return (len(data)+8).to_bytes(4, "big") + kind + data

        def group(kind, data):
            desc = kind + bytes.fromhex("00110010800000aa00389b71") + bytes([0])
            return box(b"jumb", box(b"jumd", desc) + data)

        claim = group(b"c2cl", box(b"cbor", bytes([160])))
        signature = group(b"c2cs", box(b"cbor", bytes([128])))
        manifest = group(b"c2pa", group(b"c2ma", claim + signature))

        def document(content=manifest, active=False, extra=False):
            writer = PdfWriter()
            writer.add_blank_page(200, 200)
            attachment = writer.add_attachment("manifest.c2pa", content)
            attachment.subtype = NameObject("/application/c2pa")
            attachment.associated_file_relationship = NameObject("/C2PA_Manifest")
            writer.root_object[NameObject("/AF")] = ArrayObject([attachment.pdf_object.indirect_reference])
            if active:
                writer.add_js("void(0)")
            if extra:
                writer.add_attachment("second.txt", b"fixture")
            output = io.BytesIO()
            writer.write(output)
            return io.BytesIO(output.getvalue())

        scanner.check_pdf(document(), owner=True)
        with self.assertRaises(ValueError):
            scanner.check_pdf(document())
        for data in [document(b"fake"), document(manifest+b"trailing"), document(active=True), document(extra=True)]:
            with self.assertRaises(ValueError):
                scanner.check_pdf(data, owner=True)

    def test_embedded_files_still_block_publication(self):
        from pypdf import PdfWriter
        writer = PdfWriter()
        writer.add_blank_page(200, 200)
        writer.add_attachment("example.txt", b"fixture")
        data = io.BytesIO()
        writer.write(data)
        with self.assertRaisesRegex(ValueError, "pdf_attachment"):
            self.examine(data.getvalue(), "pdf")

    def test_pdf_metadata_and_first_page_text(self):
        try:
            from pypdf import PdfWriter
            from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject
        except ModuleNotFoundError:
            self.skipTest("Установите зависимости приватного сканера")
        writer = PdfWriter()
        writer.add_metadata({"/Title":"HSK 3.0", "/Author":"Author"})
        page = writer.add_blank_page(width=200,height=200)
        page[NameObject("/Resources")] = DictionaryObject({
            NameObject("/Font"):DictionaryObject({
                NameObject("/F1"):DictionaryObject({NameObject("/Type"):NameObject("/Font"),
                    NameObject("/Subtype"):NameObject("/Type1"),NameObject("/BaseFont"):NameObject("/Helvetica")})
            })
        })
        stream = DecodedStreamObject()
        stream.set_data(b"BT /F1 14 Tf 10 100 Td (Basic vocabulary) Tj ET")
        page[NameObject("/Contents")] = writer._add_object(stream)
        data = io.BytesIO()
        writer.write(data)
        evidence = self.examine(data.getvalue(), "pdf")
        self.assertEqual(evidence["title"], "HSK 3.0")
        self.assertEqual(evidence["author"], "Author")
        self.assertEqual(evidence["text"], "Basic vocabulary")


if __name__ == "__main__":
    unittest.main()
