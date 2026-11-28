#!/usr/bin/python3
"""Pure local fixtures in a disposable guest directory; no app/API/data access."""
import json
import os
import pathlib
import subprocess
import tempfile
import zipfile

from docx import Document
from pypdf import PdfReader
from PIL import Image, ImageDraw, ImageFont
from reportlab.pdfgen import canvas

assert os.getuid() == 501, "Run as the unprivileged AgentAU guest user"
assert not os.access("/etc/agentau-isolation-ready", os.W_OK)


def run(*args):
    return subprocess.check_output(args, text=True, stderr=subprocess.DEVNULL).strip()


with tempfile.TemporaryDirectory(prefix="agentau-local-tools-") as temporary:
    root = pathlib.Path(temporary)
    document = Document()
    document.add_paragraph("本地文档解析 fixture")
    document.save(root / "fixture.docx")
    assert Document(root / "fixture.docx").paragraphs[0].text == "本地文档解析 fixture"

    pdf = canvas.Canvas(str(root / "fixture.pdf"))
    pdf.drawString(40, 800, "Local PDF fixture")
    pdf.save()
    assert "Local PDF fixture" in PdfReader(root / "fixture.pdf").pages[0].extract_text()
    assert "Local PDF fixture" in run("pdftotext", str(root / "fixture.pdf"), "-")
    run("pdftoppm", "-f", "1", "-singlefile", "-scale-to", "300", "-png", str(root / "fixture.pdf"), str(root / "pdf-page"))
    assert (root / "pdf-page.png").stat().st_size > 0

    font_path = run("fc-match", "-f", "%{file}", "Noto Sans CJK SC:lang=zh-cn")
    assert "noto" in font_path.lower(), font_path
    image = Image.new("RGB", (640, 200), "white")
    ImageDraw.Draw(image).text((20, 50), "本地图文渲染", font=ImageFont.truetype(font_path, 40), fill="black")
    image.save(root / "fixture.png")

    run("ffmpeg", "-nostdin", "-loglevel", "error", "-f", "lavfi", "-i", "color=c=white:s=320x180:d=0.2", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-y", str(root / "fixture.mp4"))
    video = json.loads(run("ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=codec_name,width,height", "-of", "json", str(root / "fixture.mp4")))
    assert video["streams"][0] == {"codec_name": "h264", "width": 320, "height": 180}

    with zipfile.ZipFile(root / "fixture.zip", "w", zipfile.ZIP_DEFLATED) as archive:
        for name in ("fixture.docx", "fixture.pdf", "fixture.png", "fixture.mp4"):
            archive.write(root / name, name)
    with zipfile.ZipFile(root / "fixture.zip") as archive:
        assert archive.testzip() is None
        assert len(archive.namelist()) == 4
    run("unzip", "-t", str(root / "fixture.zip"))
    run("zip", "-T", str(root / "fixture.zip"))
    print(json.dumps({"fixtureOnly": True, "uid": os.getuid(), "docx": True, "pdfTextAndRaster": True, "cjkImage": True, "h264Video": True, "zip": True, "git": run("git", "--version")}, ensure_ascii=False))
