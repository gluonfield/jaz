#!/usr/bin/env python3
"""Read, check and preview PowerPoint decks without modifying the source."""

import argparse
import json
import posixpath
import subprocess
import sys
import tempfile
from pathlib import Path
from urllib.parse import unquote, urlsplit
from xml.etree.ElementTree import register_namespace
from zipfile import BadZipFile, ZipFile, ZIP_DEFLATED, ZIP_STORED

try:
    from defusedxml import ElementTree as XML
    from PIL import Image, ImageDraw
    from pptx import Presentation
    from pptx.chart.series import XySeries
    from pptx.exc import PythonPptxError
    from pptx.enum.shapes import MSO_SHAPE_TYPE
    from pptx.opc.constants import RELATIONSHIP_TYPE as RT
    from pptx.oxml.ns import qn
    from pptx.parts.slide import SlidePart
except ImportError as exc:
    sys.exit(f"{exc}. Install python-pptx and defusedxml as described in SKILL.md.")


REL_NS = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"
PACKAGE_NS = "http://schemas.openxmlformats.org/package/2006/relationships"


def xml(archive, name):
    return XML.fromstring(archive.read(name), forbid_dtd=True)


def slide_order(archive):
    entries = archive.infolist()
    names = set(archive.namelist())
    if len(names) != len(entries):
        raise ValueError("duplicate ZIP entries")
    if sum(item.file_size for item in entries) > 512 * 1024 * 1024:
        raise ValueError("expanded deck exceeds 512 MiB")
    for required in ("[Content_Types].xml", "_rels/.rels", "ppt/presentation.xml", "ppt/_rels/presentation.xml.rels"):
        if required not in names:
            raise ValueError(f"missing {required}")
    for entry in entries:
        name = entry.filename
        if (entry.flag_bits & 1) or entry.compress_type not in (ZIP_STORED, ZIP_DEFLATED):
            raise ValueError(f"encrypted or unsupported ZIP entry {name}")
        if posixpath.normpath(name) != name.rstrip("/") or name.startswith(("/", "../")) or "\\" in name:
            raise ValueError(f"invalid ZIP path {name}")

    # Reading .slides in python-pptx would rename every part in display order.
    presentation = xml(archive, "ppt/presentation.xml")
    slides = presentation.findall(f"{qn('p:sldIdLst')}/{qn('p:sldId')}")
    ids = [int(slide.get("id", "0")) for slide in slides]
    if not ids or len(set(ids)) != len(ids) or any(not 256 <= n < 2**31 for n in ids):
        raise ValueError("empty deck, invalid or duplicate slide IDs")
    refs = [slide.get(qn("r:id")) for slide in slides]
    targets = {
        r.get("Id"): r.get("Target")
        for r in xml(archive, "ppt/_rels/presentation.xml.rels")
        if r.get("Type") == RT.SLIDE and r.get("TargetMode", "Internal") == "Internal"
    }
    if any(not targets.get(ref) for ref in refs) or len({targets[ref] for ref in refs}) != len(refs):
        raise ValueError("missing, incorrect or duplicate slide relationship")
    return refs


def validate_parts(archive):
    names = set(archive.namelist())
    rels = {}
    for name in sorted(names):
        if name.endswith(".rels"):
            root = xml(archive, name)
            rels[name] = check_relationships(name, root, names)

    for name in sorted(names):
        if not name.endswith(".xml"):
            continue
        folder, filename = posixpath.split(name)
        ids = rels.get(posixpath.join(folder, "_rels", filename + ".rels"), set())
        root = xml(archive, name)
        for element in root.iter():
            for key, ref in element.items():
                if key.startswith(REL_NS) and ref and ref not in ids:
                    raise ValueError(f"{name} references missing relationship {ref}")


def preview_copy(source, deck):
    # Omit external relationships in the temporary copy passed to LibreOffice.
    register_namespace("", PACKAGE_NS)
    with ZipFile(source) as archive, ZipFile(deck, "w") as preview:
        refs = slide_order(archive)
        for name in archive.namelist():
            if name.endswith(".rels"):
                root = xml(archive, name)
                check_relationships(name, root)
                root[:] = [r for r in root if r.get("TargetMode") != "External"]
                data = XML.tostring(root, encoding="utf-8")
            else:
                data = archive.read(name)
            preview.writestr(name, data)
    return len(refs)


def check_relationships(name, root, names=None):
    if root.tag != f"{{{PACKAGE_NS}}}Relationships":
        raise ValueError(f"invalid relationships in {name}")
    folder = posixpath.dirname(posixpath.dirname(name))
    ids = set()
    for rel in root:
        rid = rel.get("Id")
        if (rel.tag != f"{{{PACKAGE_NS}}}Relationship" or not rid or rid in ids
                or not rel.get("Target") or not rel.get("Type")):
            raise ValueError(f"invalid relationship {rid} in {name}")
        ids.add(rid)
        if rel.get("TargetMode") == "External":
            continue
        raw = rel.get("Target").split("#", 1)[0]
        target = unquote(raw)
        uri = urlsplit(target)
        part = posixpath.normpath(posixpath.join(folder, raw)).lstrip("/")
        decoded = posixpath.normpath(unquote(part))
        if (rel.get("TargetMode", "Internal") != "Internal" or uri.scheme or uri.netloc
                or "\\" in target or target.startswith("//") or decoded == ".." or decoded.startswith("../")):
            raise ValueError(f"invalid internal target in {name}")
        if names is not None and part not in names and decoded not in names:
            raise ValueError(f"{name} references missing {part}")
    return ids


def shapes(items):
    for shape in items:
        if shape.shape_type == MSO_SHAPE_TYPE.GROUP:
            yield from shapes(shape.shapes)
        else:
            yield shape


def series_data(series):
    data = {"name": series.name, "values": list(series.values)}
    if isinstance(series, XySeries):
        # The public series API only returns Y. Use the same cached points for X and size.
        for key, axis in (("x_values", series._element.xVal), ("sizes", series._element.bubbleSize)):
            if axis is not None:
                data[key] = [axis.pt_v(i) for i in range(axis.ptCount_val)]
    return data


def chart_data(chart):
    return {
        "title": chart.chart_title.text_frame.text if chart.has_title and chart.chart_title.has_text_frame else "",
        "categories": [c.label for c in chart.plots[0].categories],
        "series": [series_data(series) for series in chart.series],
    }


def inspect_slide(slide, number):
    notes = slide.notes_slide.notes_text_frame if slide.has_notes_slide else None
    result = {
        "number": number, "part": str(slide.part.partname).lstrip("/"), "notes": notes.text if notes else "",
        "text": [], "tables": [], "charts": [], "pictures": [],
    }
    for shape in shapes(slide.shapes):
        if shape.has_text_frame and shape.text.strip():
            result["text"].append(shape.text)
        elif shape.has_table:
            result["tables"].append([[c.text for c in row.cells] for row in shape.table.rows])
        elif shape.has_chart:
            try:
                result["charts"].append(chart_data(shape.chart))
            except (KeyError, IndexError, ValueError, NotImplementedError) as exc:
                result["charts"].append({"warning": f"Use the slide preview for {shape.name}: {exc}"})
        elif shape.shape_type in (MSO_SHAPE_TYPE.PICTURE, MSO_SHAPE_TYPE.LINKED_PICTURE):
            result["pictures"].append(shape.name)
    return result


def read_deck(path, validate):
    with ZipFile(path) as archive:
        refs = slide_order(archive)
        if validate:
            validate_parts(archive)
    deck = Presentation(path)
    parts = [deck.part.related_part(ref) for ref in refs]
    if len(set(parts)) != len(parts) or not all(isinstance(part, SlidePart) for part in parts):
        raise ValueError("invalid or duplicate slide parts")
    if validate:
        return {"slides": len(parts)}
    return {"slides": [inspect_slide(part.slide, i) for i, part in enumerate(parts, 1)]}


def run(command):
    try:
        subprocess.run(command, capture_output=True, check=True, timeout=120)
    except FileNotFoundError:
        raise ValueError(f"{command[0]} missing. Install LibreOffice Impress and Poppler.")
    except subprocess.CalledProcessError as exc:
        raise ValueError(f"{command[0]} failed: {exc.stderr.decode(errors='replace')[:500]}")


def render(source, work, width):
    deck = work / "deck.pptx"
    expected = preview_copy(source, deck)
    run(["soffice", "--headless", "--norestore", "--nologo",
         "-env:UserInstallation=" + (work / "profile").as_uri(),
         "--convert-to", 'pdf:impress_pdf_Export:{"ExportHiddenSlides":{"type":"boolean","value":"true"}}',
         "--outdir", str(work), str(deck)])
    pdf = deck.with_suffix(".pdf")
    if not pdf.is_file():
        raise ValueError("LibreOffice produced no PDF")
    run(["pdftoppm", "-png", "-scale-to", str(width), str(pdf), str(work / "slide")])
    pages = sorted(work.glob("slide-*.png"), key=lambda p: int(p.stem.split("-")[1]))
    if len(pages) != expected:
        raise ValueError(f"rendered {len(pages)} of {expected} slides, cannot label previews reliably")
    return pages


def thumbnails(pages, output):
    with Image.open(pages[0]) as first:
        width, height = first.size
    columns = min(3, len(pages))
    batches = range(0, len(pages), 18)
    files = [output] + [output.with_stem(f"{output.stem}-{n}") for n in range(2, len(batches) + 1)]
    for path in files[1:]:
        if path.exists() or path.is_symlink():
            raise ValueError(f"choose a new output path: {path}")
    for start, path in zip(batches, files):
        batch = pages[start:start + 18]
        rows = (len(batch) + columns - 1) // columns
        sheet = Image.new("RGB", (columns * width, rows * (height + 24)), "#eeeeee")
        draw = ImageDraw.Draw(sheet)
        for i, page in enumerate(batch):
            x = i % columns * width
            y = i // columns * (height + 24)
            with Image.open(page) as image:
                sheet.paste(image, (x, y))
            draw.text((x + 6, y + height + 4), f"Slide {start+i+1}", fill="black")
        with path.open("xb") as handle:
            sheet.save(handle, format="PNG")
    return files


def write_previews(source, output, thumb):
    if thumb and output.suffix.lower() != ".png":
        raise ValueError("thumbnail output must be a .png file")
    if output.exists() or output.is_symlink():
        raise ValueError(f"choose a new output path: {output}")
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=output.parent) as tmp:
        work = Path(tmp).resolve()
        pages = render(source, work, 400 if thumb else 1440)
        if thumb:
            return thumbnails(pages, output)
        staged = work / "slides"
        staged.mkdir()
        files = [output / f"slide-{i}.png" for i in range(1, len(pages) + 1)]
        for page, target in zip(pages, files):
            page.rename(staged / target.name)
        staged.rename(output)
        return files


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    for name in ("inspect", "validate", "render", "thumbnail"):
        cmd = commands.add_parser(name)
        cmd.add_argument("deck", type=Path)
        if name in ("render", "thumbnail"):
            cmd.add_argument("output", type=Path)
    args = parser.parse_args()
    if args.command in ("inspect", "validate"):
        return read_deck(args.deck, args.command == "validate")
    return {"files": write_previews(args.deck, args.output.absolute(), args.command == "thumbnail")}


if __name__ == "__main__":
    try:
        print(json.dumps(main(), default=str, ensure_ascii=False))
    except (BadZipFile, OSError, ValueError, KeyError, SyntaxError, PythonPptxError, subprocess.TimeoutExpired) as exc:
        sys.exit(f"jaz-pptx: {exc}")
