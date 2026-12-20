import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from zipfile import ZipFile

from PIL import Image
from pptx import Presentation
from pptx.chart.data import XyChartData
from pptx.enum.chart import XL_CHART_TYPE
from pptx.util import Inches


HERE = Path(__file__).resolve().parent
DECK = HERE.parents[1] / "frontend/scripts/browser-smoke/fixtures/yield.pptx"


class Presentations(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.out = Path(temp.name)

    def cli(self, *args, error=False):
        result = subprocess.run(
            [sys.executable, HERE / "pptx" / "jaz_pptx.py", *args],
            capture_output=True, text=True, timeout=75, cwd=self.out,
        )
        self.assertEqual(result.returncode, 1 if error else 0, result.stderr)
        if error:
            self.assertNotIn("Traceback", result.stderr)
            return result.stderr
        return json.loads(result.stdout)

    def modified(self, part, old, new):
        path = self.out / "modified.pptx"
        with ZipFile(DECK) as source, ZipFile(path, "w") as target:
            self.assertIn(old, source.read(part))
            for name in source.namelist():
                data = source.read(name)
                target.writestr(name, data.replace(old, new, 1) if name == part else data)
        return path

    def test_scatter_coordinates(self):
        path = self.out / "points.pptx"
        deck = Presentation()
        slide = deck.slides.add_slide(deck.slide_layouts[6])
        data = XyChartData()
        series = data.add_series("XY")
        series.add_data_point(10, 4)
        series.add_data_point(30, 8)
        slide.shapes.add_chart(XL_CHART_TYPE.XY_SCATTER, 0, 0, Inches(5), Inches(3), data)
        deck.save(path)
        chart = self.cli("inspect", path)["slides"][0]["charts"][0]
        self.assertEqual(chart["series"][0]["x_values"], [10, 30])
        self.assertEqual(chart["series"][0]["values"], [4, 8])

    def test_inspect(self):
        slides = self.cli("inspect", DECK)["slides"]
        self.assertEqual([s["part"] for s in slides], [
            "ppt/slides/slide1.xml", "ppt/slides/slide3.xml", "ppt/slides/slide2.xml"
        ])
        second = slides[1]
        self.assertEqual(second["number"], 2)
        self.assertIn("Monthly yield", second["text"])
        self.assertIn("Lead with the monthly trend.", second["notes"])
        chart = second["charts"][0]
        self.assertEqual(chart["categories"], ["October", "November", "December"])
        self.assertEqual(chart["series"][0]["values"], [77.5, 85.4, 95.2])
        self.assertIn("External picture", second["pictures"])
        revised = self.cli("inspect", DECK.with_name("yield-revised.pptx"))
        self.assertIn("Revised monthly yield", revised["slides"][1]["text"])

    def test_table(self):
        path = self.out / "table deck.pptx"
        deck = Presentation()
        slide = deck.slides.add_slide(deck.slide_layouts[6])
        table = slide.shapes.add_table(1, 2, 0, 0, Inches(4), Inches(1)).table
        table.cell(0, 0).text = "Net"
        table.cell(0, 1).text = "£125"
        deck.save(path)
        self.assertEqual(self.cli("inspect", path)["slides"][0]["tables"], [[["Net", "£125"]]])

    def test_validate(self):
        self.assertEqual(self.cli("validate", DECK)["slides"], 3)
        broken = self.out / "broken.pptx"
        for part in ["ppt/charts/chart1.xml", "ppt/slides/slide3.xml"]:
            with ZipFile(DECK) as source, ZipFile(broken, "w") as target:
                for name in source.namelist():
                    if name != part:
                        target.writestr(name, source.read(name))
            self.assertIn(part, self.cli("validate", broken, error=True))
        broken.write_bytes(b"truncated")
        self.assertIn("zip", self.cli("inspect", broken, error=True).lower())

    def test_broken_relationship_reference(self):
        path = self.modified("ppt/slides/slide3.xml", b'r:id="rId1"', b'r:id="missing"')
        self.assertIn("missing", self.cli("validate", path, error=True))
        path = self.modified("ppt/_rels/presentation.xml.rels", b'/slide"', b'/image"')
        self.assertIn("slide", self.cli("validate", path, error=True).lower())

    def test_invalid_slide_ids(self):
        for bad_id in (b"0", b"256", b"2147483648"):
            with self.subTest(bad_id=bad_id):
                path = self.modified("ppt/presentation.xml", b' id="257"', b' id="' + bad_id + b'"')
                self.assertIn("slide", self.cli("validate", path, error=True).lower())

    def test_hidden_slide_and_multiple_sheets(self):
        deck = Presentation()
        path = self.out / "nineteen.pptx"
        for i in range(19):
            slide = deck.slides.add_slide(deck.slide_layouts[6])
            slide.shapes.add_textbox(0, 0, Inches(5), Inches(3)).text = f"Page {i+1}"
        deck.slides[3]._element.set("show", "0")
        deck.save(path)
        sheets = self.cli("thumbnail", path, "overview.png")["files"]
        self.assertEqual([Path(s).name for s in sheets], ["overview.png", "overview-2.png"])
        with Image.open(sheets[1]) as sheet:
            self.assertLess(sheet.convert("L").getextrema()[0], 180)

    def test_no_clobber(self):
        existing = self.out / "sheet.png"
        existing.write_bytes(b"original")
        self.cli("thumbnail", DECK, existing, error=True)
        self.assertEqual(existing.read_bytes(), b"original")
        self.cli("render", DECK, self.out, error=True)
        self.assertFalse((self.out / "slide-1.png").exists())

    def test_preview_rejects_unsafe_relationships(self):
        path = self.modified("ppt/slides/_rels/slide3.xml.rels", b'TargetMode="External"', b'')
        self.assertIn("target", self.cli("render", path, "test", error=True).lower())

    def test_render_and_thumbnail(self):
        folder = self.out / "full slides"
        files = self.cli("render", DECK, folder)["files"]
        self.assertEqual(len(files), 3)
        for index, path in enumerate(files, 1):
            self.assertEqual(Path(path), folder / f"slide-{index}.png")
            with Image.open(path) as image:
                self.assertGreater(image.width, 800)
                self.assertGreater(image.convert("L").getextrema()[1] - image.convert("L").getextrema()[0], 80)
        sheet = self.out / "sheet.png"
        self.cli("thumbnail", DECK, sheet)
        with Image.open(sheet) as image:
            self.assertGreater(image.width, image.height * 3)
            for n in range(3):
                tile = image.crop((n * image.width // 3, 0, (n + 1) * image.width // 3, image.height - 32))
                self.assertLess(tile.convert("L").getextrema()[0], 180)


if __name__ == "__main__":
    unittest.main()
