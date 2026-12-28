"""Offline publication and migration regressions. Run python3 scripts/test_library_catalog.py."""
import copy
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import admin_pages
import generate_pages as pages
import library_catalog as catalog
import object_storage_migrate as storage
import resume


class CatalogTests(unittest.TestCase):
    def test_visibility_through_publication_and_republication(self):
        def fixture(section, status="published"):
            return dict(id="example", title="Тестовый урок", description="", category="hsk",
                        subcategory=section.split("/")[-1], levels=[], standards=[], author=None, tags=[],
                        status=status, access="public", url="https://example.org/lesson", files=[],
                        placements=[dict(section=section, order=1)])

        for key, parent, neighbor in [
            ("hsk-1/2.0/phonetics", "hsk-1/index.html", "hsk-1/2.0/grammar"),
        ]:
            for status in (None, "draft", "published", None, "published", "draft", "archived"):
                with self.subTest(key=key, status=status), tempfile.TemporaryDirectory() as work:
                    records = [dict(fixture(neighbor), title="Сосед", url="https://example.org/other")]
                    if status:
                        records.append(fixture(key, status))
                    active = status == "published"
                    with patch.object(pages, "records", return_value=records):
                        content = pages.load_content()
                        html = pages.build_all(content)
                        html.update(pages.manual_blocks(content))
                        results = pages.public_search(content, html)
                    url = key + ".html"
                    path = "library/" + url
                    link = Path(url).name
                    self.assertIn(key, sum(pages.admin_sections(content).values(), []))
                    self.assertEqual("noindex" not in html[path], active)
                    self.assertEqual("Тестовый урок" in html[path], active)
                    self.assertEqual(link in html["library/" + parent], active)
                    self.assertEqual(link in html["library/" + neighbor + ".html"], active)
                    self.assertEqual(any(t.get("url") == url for r in results for t in r["targets"]), active)
                    self.assertEqual(any(r["title"] == "Тестовый урок" for r in results), active)
                    dest = Path(work)
                    (dest / path).parent.mkdir(parents=True)
                    (dest / path).write_text(html[path])
                    admin_pages.library_sitemap(dest)
                    self.assertEqual(path in (dest / "sitemap.xml").read_text(), active)

    def test_empty_parent_overviews_in_export(self):
        with tempfile.TemporaryDirectory() as work, patch.object(pages, "records", return_value=[]):
            root = Path(work)
            content = pages.load_content()
            rendered = pages.build_all(content)
            rendered.update(pages.manual_blocks(content))
            for path in ("index.html", "library/index.html", "library/culture/index.html"):
                rendered.setdefault(path, pages.read(path))
            for path, markup in rendered.items():
                target = root / path
                target.parent.mkdir(exist_ok=True, parents=True)
                target.write_text(markup)
            admin_pages.filter_overviews(root)
            overview = (root / "library/index.html").read_text()
            for group in ("practice", "additional", "hsk-1"):
                self.assertNotIn(f'href="{group}/index.html"', overview)
                self.assertIn("noindex", (root / "library" / group / "index.html").read_text())
            self.assertNotIn('class="hm-level"', (root / "index.html").read_text())
            self.assertNotIn('href="additional/resources.html', overview)
            self.assertNotIn('href="../additional/books.html', (root / "library/culture/index.html").read_text())

    def test_additional_navigation_and_search_follow_publication(self):
        material = dict(id="fixture", title="Тест", originalTitle="测试", description="", category="additional",
                        subcategory="business-chinese", levels=[], standards=[], author=None, tags=[], access="private",
                        placements=[dict(section="additional/business-chinese", order=1)],
                        files=[dict(id="sample", format="pdf", path="library/materials/fixture/sample.pdf")])
        for status in ("draft", "archived", "published"):
            rows = [dict(material, status=status)]
            with patch.object(pages, "records", return_value=rows):
                content = pages.load_content()
                tiles = pages.business_tile(content)
                page = pages.build_all(content)["library/additional/business-chinese.html"]
            active = status == "published"
            self.assertEqual('href="additional/business-chinese.html"' in tiles, active)
            self.assertNotIn("пока пусто", tiles)
            self.assertNotIn('href="index.html"', page)
            self.assertIn('href="../index.html"', page)
            self.assertEqual("noindex" not in page, active)
            results = pages.search_index(rows)
            self.assertEqual(len(results), 2 if active else 0)
            if active:
                self.assertIn('class="tile__num">04', tiles)
                self.assertIn("商务汉语", tiles)
                self.assertEqual(results[0]["targets"][0]["url"], "additional/business-chinese.html")
                self.assertIn(material["originalTitle"], results[1]["terms"])
                for result in results:
                    for term in ("商务汉语", "经贸汉语", "经济汉语", "shangwu hanyu", "деловой китайский"):
                        self.assertIn(term, result["terms"])

    def test_retired_practice_and_legacy_books(self):
        old = dict(category="practice", status="published", files=[], url="https://example.org",
                   placements=[dict(section="practice/reading", order=1)])
        with patch.object(pages, "records", return_value=[old]):
            content = pages.load_content()
            html = pages.build_all(content)
            for slug in ["index", *(e["slug"] for e in content["practice"])]:
                self.assertEqual(html[f"library/practice/{slug}.html"], pages.redirect("../index.html"))
            self.assertEqual(html["library/additional/books.html"], pages.redirect("../culture/index.html#chengyu"))
            self.assertEqual(html["library/additional/index.html"], pages.redirect("../index.html"))
            self.assertEqual(pages.public_search(content, html), [])
        book = dict(old, category="additional", title="Книга", description="",
                    placements=[dict(section="additional/books", order=0)])
        with patch.object(pages, "records", return_value=[book]):
            content = pages.load_content()
            self.assertIn('href="../additional/books.html"', pages.culture_collections(content))
            self.assertIn('href="../culture/index.html"', pages.build_all(content)["library/additional/books.html"])

    def test_journal_layout_for_future_uploads(self):
        issue = dict(category="journals", title="Новый выпуск", description="Описание", cover=None,
                     coverAsset=dict(sha256="b"*64, format="jpg"),
                     files=[dict(format="pdf", path="library/journals/example.pdf")])
        for level in range(1, 7):
            placement = dict(section=f"library/journals/index.html#{level}")
            row = catalog.items([(placement, issue)])[0]
            self.assertTrue(row["book"])
            html = pages.render_material(row, 2, 1)
            self.assertIn('class="mat__cover" href="../../library/journals/example.pdf"', html)
            self.assertIn('width="88" height="124"', html)

    def test_book_layout_is_scoped_to_the_course_file(self):
        placement = dict(section="additional/business-chinese", order=1)
        record = dict(id="fixture", category="additional", title="Учебник 1", description="Описание",
                      files=[dict(format="pdf", path="library/course.pdf"),
                             dict(format="pdf", path="library/answers.pdf", label="Ответы"),
                             dict(format="mp3", path="library/lesson.mp3")],
                      cover="images/books/example.jpg")
        def books(**changes):
            return [row["file"] for row in catalog.items([(placement, dict(record, **changes))]) if row.get("book")]

        self.assertEqual(books(), ["library/course.pdf"])
        self.assertEqual(books(title="Рабочая тетрадь 1"), ["library/course.pdf"])
        self.assertEqual(books(title="Курс 1", bookType="textbook"), ["library/course.pdf"])
        self.assertEqual(books(title="Курс 1", bookType="workbook", cover=None,
                               coverAsset=dict(sha256="a"*64, format="jpg")), ["library/course.pdf"])
        self.assertFalse(books(category="grammar"))
        self.assertFalse(books(bookType="other"))
        self.assertFalse(books(cover=None))
        self.assertFalse(books(cover="images/icons/bamboo.svg"))
        for title in ("Ответы к учебнику", "Тест к учебнику", "Упражнения к учебнику",
                      "Пробный экзамен", "Справочник", "Аудио к учебнику", "Прописи"):
            self.assertFalse(books(title=title), title)

    def test_book_cover_reuses_file_action_and_escapes_title(self):
        item = dict(label='Курс "汉语" & HSK', file="library/test.pdf",
                    preview="images/books/example.jpg", book=True)
        for private in (False, True):
            refs = {item["file"]: "fixture/main"} if private else {}
            with patch.object(pages, "private_materials", return_value=refs):
                html = pages.render_material(item, 2, 1)
            opening = html.split('<a class="btn btn--sm"', 1)[1].split('>', 1)[0]
            self.assertIn('<a class="mat__cover"' + opening + ' aria-label="Открыть Курс &quot;汉语&quot; &amp; HSK">', html)
            self.assertIn('width="88" height="124" loading="lazy"', html)
            if private:
                self.assertIn('role="button" tabindex="0" data-library-file="fixture/main"', opening)
                self.assertNotIn("library/test.pdf", html)
            else:
                self.assertIn('href="../../library/test.pdf" target="_blank" rel="noopener"', opening)
            self.assertNotIn('mat__cover', pages.render_material(dict(item, book=False), 2, 1))

    def test_hsk_order(self):
        titles = ["Учебник", "Рабочая тетрадь", "Ответы к рабочей тетради", "Список слов",
                  "Словарь для узнавания иероглифов", "Грамматика", "Дополнительные упражнения",
                  "Пробные экзамены и ответы", "Аудио", "Требования к уровню", "Пособие для преподавателя"]
        for std in ("2.0", "3.0"):
            section = f"hsk-1/{std}/materials"
            rows = [dict(title=t, status="published", placements=[dict(section=section, order=i)])
                    for i, t in enumerate(reversed(titles))]
            self.assertEqual([r["title"] for p, r in catalog.placements(rows)[section]], titles)
        key = catalog.hsk_key
        self.assertLess(key("Учебник 2", "materials"), key("Учебник 10", "materials"))
        self.assertLess(key("Учебник 10", "materials", 1), key("Учебник 2", "materials", 2))

    def test_audio_set(self):
        place = dict(section="hsk-1/3.0/materials", order=1)
        record = dict(id="set", title="Аудио", description="", placements=[place],
                      files=[dict(id=str(n), format="mp3", path=f"library/{n}.mp3") for n in (2, 1)],
                      levels=["hsk-1"], standards=["3.0"], category="hsk", subcategory="materials",
                      tags=[], author=None, access="private", status="published")
        rows = catalog.items([(place, record)])
        self.assertEqual(len(rows), 1)
        with patch.object(pages, "private_materials", return_value={"library/1.mp3":"set/1","library/2.mp3":"set/2"}):
            html = pages.render_materials(rows, 2)
        self.assertNotIn("data-play-track", html)
        self.assertNotIn(".mp3", html)
        self.assertLess(html.index("set/2"), html.index("set/1"))
        self.assertEqual(pages.search_index([record])[0]["targets"],
                         [dict(format="mp3", url="hsk-1/index.html#material-set")])

        with patch.object(pages, "private_materials", return_value={}), patch.object(
                pages, "disk_links", return_value={f["path"]: "https://storage.yandexcloud.net/chineasy-public/" + f["path"]
                                                  for f in record["files"]}):
            public = pages.render_materials(rows, 2)
        self.assertEqual(public.count("data-playlist"), 1)
        self.assertEqual(public.count("data-play-track"), 2)
        self.assertEqual(public.count("response-content-disposition"), 2)
        self.assertLess(public.index("2.mp3"), public.index("1.mp3"))

    def test_search_only_exposes_published_metadata_and_private_reference(self):
        material = dict(id="fixture", title="如果……就", category="grammar", subcategory="grammar",
                        description="", author=None, tags=["условие"], levels=["hsk-3"], standards=["3.0"],
                        access="private", status="published", placements=[],
                        files=[dict(id="exercise", format="pdf", path="library/private/lesson.pdf",
                                    checksum={"value": "internal"})])
        rows = pages.search_index([material, dict(material, status="archived"), dict(material, status="draft")])
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["targets"], [{"ref": "fixture/exercise", "format": "pdf"}])
        self.assertIn("lesson.pdf", rows[0]["terms"])
        self.assertIn("условие", rows[0]["terms"])
        self.assertIn("rúguǒjiù", rows[0]["terms"])
        self.assertNotIn("library/private", str(rows))
        self.assertNotIn("internal", str(rows))

    def test_file_appears_only_after_batch_verification(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            path = root / "materials.json"
            files = [dict(id=name, format="pdf", path=f"library/demo/{name}.pdf") for name in ("book", "answers")]
            draft = dict(id="fixture", title="Тестовый материал", description="", category="hsk",
                         subcategory="grammar", levels=["hsk-1"], standards=["3.0"], author=None, source=None,
                         tags=[], cover=None, added="2020-01-01", updated="2020-01-01", access="public",
                         status="draft", files=files, placements=[dict(section="hsk-1/3.0/grammar", order=0)])
            storage.save_json(path, dict(version=1, materials=[draft]))
            for f in files:
                local = root / f["path"]
                local.parent.mkdir(exist_ok=True, parents=True)
                local.write_bytes(b"%PDF-1.4\n" + f["id"].encode())

            with patch.object(catalog, "ROOT", root), patch.object(catalog, "CATALOG", path):
                resume.prepare("fixture", root)
                queue = resume.read(root / "queue.json")
                self.assertEqual(catalog.published(catalog.load()), [])
                results = {}
                for row in queue["rows"]:
                    url = storage.object_url("chineasy-public", row["key"])
                    results[row["file"]] = dict(row, open=url, download=pages.remote_download_href(url),
                                                download_method="url")
                before = path.read_bytes()
                with self.assertRaises(KeyError):
                    resume.publish(queue, {"book": results["book"]})
                self.assertEqual(path.read_bytes(), before)
                invalid = copy.deepcopy(results)
                invalid["answers"]["md5"] = "0" * 32
                with self.assertRaises(ValueError):
                    resume.publish(queue, invalid)
                self.assertEqual(path.read_bytes(), before)
                resume.publish(queue, results)
                with patch.object(pages, "records", catalog.load):
                    pages.disk_links.cache_clear()
                    pages.private_materials.cache_clear()
                    html = pages.build_all(pages.load_content())
                    for key in ("library/hsk-1/3.0/grammar.html", "library/hsk-1/index.html"):
                        self.assertIn(draft["title"], html[key])
                        for file in results.values():
                            self.assertIn(file["open"], html[key])
                with self.assertRaises(ValueError):
                    resume.publish(queue, results)
                data = resume.read(path)
                data["materials"][0]["status"] = "archived"
                self.assertEqual(catalog.projections(data["materials"])["data/links.json"], {})
                pages.disk_links.cache_clear()
                pages.private_materials.cache_clear()

    def test_duplicate_identity_and_private_storage_are_rejected(self):
        material = next(r for r in catalog.load() if r["files"] and r["files"][0].get("storage"))
        with self.assertRaises(ValueError):
            catalog.validate(dict(version=1, materials=[material, material]))
        with self.assertRaises(ValueError):
            catalog.validate(dict(version=1, materials=[dict(material, access="private")]))

    def test_private_upload_has_a_stable_link_to_the_library_row(self):
        material = dict(id="fixture", title="Тестовый материал", description="", category="additional",
                        subcategory="books", levels=[], standards=[], author=None, source=None,
                        tags=[], cover=None, added="2020-01-01", updated="2020-01-01", access="private",
                        status="published", placements=[dict(section="additional/books", order=0)],
                        files=[dict(id="sample", format="pdf", path="library/materials/fixture/sample.pdf",
                                    size=3, managed=True, checksum=dict(algorithm="sha256", value="a"*64))])
        with patch.object(pages, "records", return_value=[material]):
            pages.private_materials.cache_clear()
            pages.disk_links.cache_clear()
            self.addCleanup(pages.private_materials.cache_clear)
            self.addCleanup(pages.disk_links.cache_clear)
            content = pages.load_content()
            self.assertFalse(pages.validate(content))
            html = pages.build_all(content)["library/additional/books.html"]
            self.assertIn('id="material-fixture"', html)
            self.assertIn('data-library-file="fixture/sample"', html)
            self.assertNotIn("verified/", html)

    def test_csca_links_groups_and_search_follow_publication(self):
        material = dict(id="fixture", title="Материал", description="", category="csca",
                        subcategory="math", levels=[], standards=[], author="Автор & Co", source=None,
                        tags=[], cover=None, added="2020-01-01", updated="2020-01-01", access="private",
                        placements=[dict(section="csca/math#terms", order=0)],
                        files=[dict(id="sample", format="pdf", path="library/materials/fixture/sample.pdf",
                                    size=3, managed=True, checksum=dict(algorithm="sha256", value="a"*64))])
        self.addCleanup(pages.private_materials.cache_clear)
        self.addCleanup(pages.disk_links.cache_clear)
        for status in ("draft", "published", "archived"):
            rows = [dict(material, status=status)]
            catalog.validate(dict(version=1, materials=rows))
            sections = catalog.placements(rows)
            with patch.object(pages, "records", return_value=rows):
                pages.private_materials.cache_clear()
                pages.disk_links.cache_clear()
                content = pages.load_content()
                html = pages.build_all(content)["library/csca/math.html"]
            active = status == "published"
            for prefix in ("", "library/"):
                panel = pages.csca_panel(prefix, sections)
                self.assertEqual(f'href="{prefix}csca/math.html"' in panel, active)
                self.assertEqual(panel.count("Скоро"), 4 if active else 5)
                for page in (html, panel):
                    self.assertEqual(page.count("Учебные материалы предоставлены: Автор &amp; Co"), int(active))
            self.assertEqual('data-library-file="fixture/sample"' in html, active)
            self.assertEqual("Предметная терминология" in html, active)
            self.assertNotIn("Формулы и теория", html)
            results = pages.search_index(rows)
            self.assertEqual(bool(results), active)
            if active:
                for term in ("Математика", "数学", "shùxué", "Предметная терминология"):
                    self.assertIn(term, results[0]["terms"])

    def test_textbook_pages_and_cards_use_catalog(self):
        specs = pages.textbook_pages()
        slug = "gorelov-grammar"
        specs[slug]["author"] = "Автор из каталога"
        content = pages.load_content()
        with patch.object(pages, "textbook_pages", return_value=specs):
            built = pages.build_all(content)
            self.assertIn(specs[slug]["author"], built[pages.textbook_path(slug)])
            updates = pages.manual_blocks(content)
            for overview in ("library/index.html", "library/textbooks/index.html"):
                self.assertIn(specs[slug]["author"], updates[overview])
            school = built[pages.textbook_path("rukodelnikova")]
            self.assertIn('id="time-to-learn-chinese"', school)
            self.assertEqual(school.count('<li class="row mat mat--book">'), 9)

    def test_verified_private_replacement_archives_old_materials(self):
        import shutil
        from unittest.mock import Mock
        import zipfile

        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            path = root / "materials.json"
            bindings = root / "bindings.json"
            current = dict(title="Билеты", description="", category="textbooks", subcategory="materials",
                           levels=[], standards=[], author=None, source=None, tags=[], cover=None,
                           added="2020-01-01", updated="2020-01-01", access="private",
                           placements=[dict(section="library/textbooks/materials.html#2", order=0)])
            records = []
            for mid in ("old", "other", "replacement"):
                file = dict(id="main", format="docx", path=f"library/{mid}.docx")
                local = root / file["path"]
                local.parent.mkdir(exist_ok=True)
                if mid == "replacement":
                    shutil.copyfile(root / "library/old.docx", local)
                else:
                    with zipfile.ZipFile(local, "w") as archive:
                        archive.writestr("word/document.xml", mid)
                digest = storage.digests(local)
                file.update(size=digest["size"], checksum=dict(algorithm="sha256", value=digest["sha256"]))
                records.append(dict(current, id=mid, status="draft" if mid == "replacement" else "published",
                                    files=[file]))
            storage.save_json(path, dict(version=1, materials=records))
            binding = dict(bucket=resume.BUCKETS["private"], key="fixture.docx")
            storage.save_json(bindings, {"old/main": binding})
            s3 = Mock()
            s3.call.side_effect = lambda *args: shutil.copyfile(root / "library/old.docx", args[-1])
            with patch.object(catalog, "ROOT", root), patch.object(catalog, "CATALOG", path), \
                    patch.object(catalog, "PRIVATE_BINDINGS", bindings), patch.object(resume, "wait"), \
                    patch.object(storage, "Storage", return_value=s3), patch.object(pages, "main") as generate, \
                    patch.object(storage, "anonymous", return_value=(200, {})) as anonymous:
                resume.prepare("replacement", root, "old/main", ("old", "other"))
                before = path.read_bytes()
                with self.assertRaisesRegex(ValueError, "без авторизации"):
                    resume.run("replacement", root)
                self.assertEqual(path.read_bytes(), before)
                generate.assert_not_called()
                anonymous.return_value = (403, {})
                resume.run("replacement", root)
                self.assertEqual([r["status"] for r in catalog.load()], ["archived", "archived", "published"])
                self.assertEqual(resume.read(bindings), {"old/main": binding, "replacement/main": binding})
                self.assertEqual(list(catalog.projections(catalog.load())["backend/src/library-files.json"]),
                                 ["replacement/main"])
                self.assertEqual([call.args[0] for call in s3.call.call_args_list], ["get-object", "get-object"])
                generate.assert_called_once_with([])

    def test_existing_object_is_reused(self):
        from unittest.mock import Mock
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "fixture.pdf"
            path.write_bytes(b"%PDF-1.4\nfixture")
            digest = storage.digests(path)
            item = storage.Material(str(path), "", "fixture.pdf", "public")
            meta = dict(Size=digest["size"], ContentLength=digest["size"], ETag=digest["md5"],
                        ContentType="application/pdf", ContentDisposition='inline; filename="fixture.pdf"')
            s3 = Mock()
            s3.call.return_value = meta
            with patch.object(storage, "public_delivery", return_value={}):
                result = storage.transfer(s3, resume.BUCKETS, {"public": {item.key: meta}}, {},
                                          item, {}, path.parent, reuse_only=True)
            self.assertEqual(result["status"], "already_verified")
            self.assertEqual([call.args[0] for call in s3.call.call_args_list], ["head-object"])


if __name__ == "__main__":
    unittest.main()
