# uno-bridge.py — JSON-lines stdio bridge between the Inno Agent backend and a
# headless LibreOffice process.
#
# This script must run under LibreOffice's bundled python (macOS:
# LibreOffice.app/Contents/Resources/python, Windows: program/python.exe,
# Linux: program/python or a system python with python3-uno). It launches
# `soffice --headless` with a private user profile and a loopback UNO socket,
# connects to it, and then serves newline-delimited JSON requests on stdin:
#
#   ->  {"id": 1, "cmd": "open",  "path": "/abs/file.docx"}
#   <-  {"id": 1, "ok": true, "result": {"docId": "...", "kind": "doc", ...}}
#   ->  {"id": 2, "cmd": "exec",  "docId": "...", "ops": [{"op": "replace_text", ...}]}
#   <-  {"id": 2, "ok": true, "result": {"results": [...]}}
#
# Every failure comes back as {"id": N, "ok": false, "error": "..."} — the
# bridge never raises across the wire. Logs go to stderr only.
#
# Commands: ping, open, close, inspect, exec, save, convert, shutdown.
# See OPS below for the atomic edit vocabulary (doc / sheet / slide).

import argparse
from html import escape as html_escape
from html.parser import HTMLParser
import json
import os
import re
import signal
import subprocess
import sys
import tempfile
import time
import traceback
import shutil
import uuid

import uno
from com.sun.star.beans import PropertyValue


def log(msg):
    sys.stderr.write(f"[uno-bridge] {msg}\n")
    sys.stderr.flush()


def send(obj):
    sys.stdout.write(json.dumps(obj, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def prop(name, value):
    p = PropertyValue()
    p.Name = name
    p.Value = value
    return p


# Filters for saving back to OOXML / exporting PDF, keyed by document kind.
SAVE_FILTERS = {
    ("doc", ".docx"): "MS Word 2007 XML",
    ("doc", ".odt"): "writer8",
    ("sheet", ".xlsx"): "Calc MS Excel 2007 XML",
    ("sheet", ".ods"): "calc8",
    ("slide", ".pptx"): "Impress MS PowerPoint 2007 XML",
    ("slide", ".odp"): "impress8",
}
PDF_FILTERS = {
    "doc": "writer_pdf_Export",
    "sheet": "calc_pdf_Export",
    "slide": "impress_pdf_Export",
}


def file_url(path):
    return uno.systemPathToFileUrl(os.path.abspath(path))


_BLOCKED_HTML_TAGS = frozenset({
    "script", "iframe", "object", "embed", "applet", "link", "meta", "base",
    "form", "input", "button", "textarea", "select", "svg", "math", "frame",
    "frameset", "noscript", "template",
})
_VOID_HTML_TAGS = frozenset({
    "area", "base", "br", "col", "embed", "hr", "img", "input",
    "link", "meta", "param", "source", "track", "wbr",
})
_URL_ATTRS = frozenset({
    "src", "href", "data", "action", "formaction", "xlink:href",
    "poster", "background", "cite", "codebase", "longdesc",
})
_SAFE_INLINE_DATA_IMAGE_RE = re.compile(
    r"^data:image/(?:png|jpe?g|gif|webp);base64,[A-Za-z0-9+/=\s]+$",
    re.IGNORECASE,
)
_DANGEROUS_CSS_RE = re.compile(
    r"\\|@import|expression\s*\(|javascript\s*:|url\s*\(",
    re.IGNORECASE,
)


class _SafeHtmlSanitizer(HTMLParser):
    """Strip active content, external/file URLs, and CSS fetches before StarWriter HTML import."""

    def __init__(self):
        super().__init__(convert_charrefs=False)
        self.out = []
        self.skip_depth = 0
        self.in_style = False

    def handle_starttag(self, tag, attrs):
        lower = tag.lower()
        if lower in _BLOCKED_HTML_TAGS:
            if lower not in _VOID_HTML_TAGS:
                self.skip_depth += 1
            return
        if self.skip_depth > 0:
            return
        if lower == "style":
            self.in_style = True
            self.out.append("<style>")
            return
        cleaned = []
        for name, value in attrs:
            attr_name = name.lower()
            if attr_name.startswith("on") or attr_name in ("srcdoc", "srcset", "xmlns"):
                continue
            attr_val = "" if value is None else value
            trimmed = attr_val.strip()
            if attr_name in _URL_ATTRS:
                # Never allow file://, http(s)://, or javascript: fetches during
                # headless StarWriter HTML import (prevents LFI and SSRF).
                if not (trimmed.startswith("#") or _SAFE_INLINE_DATA_IMAGE_RE.match(trimmed)):
                    continue
            if attr_name == "style" and _DANGEROUS_CSS_RE.search(trimmed):
                continue
            cleaned.append(f' {attr_name}="{html_escape(attr_val, quote=True)}"')
        self.out.append(f"<{lower}{''.join(cleaned)}>")

    def handle_startendtag(self, tag, attrs):
        lower = tag.lower()
        if lower in _BLOCKED_HTML_TAGS or self.skip_depth > 0:
            return
        self.handle_starttag(tag, attrs)

    def handle_endtag(self, tag):
        lower = tag.lower()
        if lower in _BLOCKED_HTML_TAGS:
            if lower not in _VOID_HTML_TAGS and self.skip_depth > 0:
                self.skip_depth -= 1
            return
        if self.skip_depth > 0:
            return
        if lower == "style":
            self.in_style = False
        self.out.append(f"</{lower}>")

    def handle_data(self, data):
        if self.skip_depth > 0:
            return
        if self.in_style and _DANGEROUS_CSS_RE.search(data):
            return
        self.out.append(data)

    def handle_entityref(self, name):
        if self.skip_depth == 0:
            self.out.append(f"&{name};")

    def handle_charref(self, name):
        if self.skip_depth == 0:
            self.out.append(f"&#{name};")


def _sanitize_import_html(html):
    parser = _SafeHtmlSanitizer()
    parser.feed(html)
    parser.close()
    return "".join(parser.out)


def parse_color(value, default):
    """'#RRGGBB' or 'RRGGBB' -> UNO color int."""
    if not value:
        return default
    m = re.fullmatch(r"#?([0-9a-fA-F]{6})", str(value).strip())
    if not m:
        return default
    return int(m.group(1), 16)


if sys.platform.startswith("win"):
    ASIAN_FONT = "Microsoft YaHei"
    DOC_ASIAN_FONT = "Microsoft YaHei"
    DOC_CJK_SERIF_CHAIN = "SimSun;Microsoft YaHei;Noto Serif CJK SC;Noto Sans CJK SC"
    DOC_CJK_SANS_CHAIN = "Microsoft YaHei;SimHei;Noto Sans CJK SC;SimSun"
elif sys.platform == "darwin":
    # macOS 15+ moved PingFang into CoreText AssetsV2 outside /System/Library/Fonts,
    # whereas Hiragino Sans GB and Songti SC live directly in system font dirs
    # visible to fontconfig.
    ASIAN_FONT = "Hiragino Sans GB"
    DOC_ASIAN_FONT = "Songti SC"
    DOC_CJK_SERIF_CHAIN = "Songti SC;Hiragino Sans GB;Source Han Serif SC;Noto Serif CJK SC;Noto Serif SC;SimSun;STHeiti"
    DOC_CJK_SANS_CHAIN = "Hiragino Sans GB;Source Han Sans CN;Noto Sans CJK SC;STHeiti;Songti SC;Microsoft YaHei"
else:
    ASIAN_FONT = "Noto Sans CJK SC"
    DOC_ASIAN_FONT = "Noto Serif CJK SC"
    DOC_CJK_SERIF_CHAIN = "Noto Serif CJK SC;Noto Sans CJK SC;Source Han Serif SC;WenQuanYi Micro Hei;AR PL UMing CN;SimSun"
    DOC_CJK_SANS_CHAIN = "Noto Sans CJK SC;Source Han Sans CN;WenQuanYi Micro Hei;Noto Serif CJK SC"

_INVALID_CJK_FONTS = frozenset({"", "opensymbol"})

_WRITER_CORE_PARAGRAPH_STYLES = (
    "Standard",
    "Text body",
    "Heading",
    "Heading 1",
    "Heading 2",
    "Heading 3",
    "Heading 4",
    "List",
    "Table Contents",
    "Table Heading",
    "Quotations",
    "Preformatted Text",
)


def _xml_escape(value):
    return (
        str(value)
        .replace("&", "&amp;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")
        .replace('"', "&quot;")
        .replace("'", "&apos;")
    )


def _build_cjk_registry_xcu():
    # Writer/DefaultFontCJK is written directly into exported OOXML w:eastAsia,
    # so it must be a single clean family name; VCL/DefaultFonts accepts a
    # semicolon-delimited fallback chain.
    writer_props = "".join(
        f'<prop oor:name="{name}" oor:op="fuse"><value>{_xml_escape(DOC_ASIAN_FONT)}</value></prop>'
        for name in ("Standard", "Heading", "List", "Caption", "Index")
    )
    vcl_items = "".join(
        f'<item oor:path="/org.openoffice.VCL/DefaultFonts/{locale}">'
        f'<prop oor:name="CJK_TEXT" oor:op="fuse"><value>{_xml_escape(DOC_CJK_SERIF_CHAIN)}</value></prop>'
        f'<prop oor:name="CJK_HEADING" oor:op="fuse"><value>{_xml_escape(DOC_CJK_SANS_CHAIN)}</value></prop>'
        f'<prop oor:name="CJK_DISPLAY" oor:op="fuse"><value>{_xml_escape(DOC_CJK_SANS_CHAIN)}</value></prop>'
        f'<prop oor:name="CJK_PRESENTATION" oor:op="fuse"><value>{_xml_escape(DOC_CJK_SANS_CHAIN)}</value></prop>'
        f'<prop oor:name="CJK_SPREADSHEET" oor:op="fuse"><value>{_xml_escape(DOC_CJK_SANS_CHAIN)}</value></prop>'
        "</item>"
        for locale in ("en", "zh-cn", "zh-sg")
    )
    return (
        '<?xml version="1.0"?>'
        '<oor:items xmlns:oor="http://openoffice.org/2001/registry">'
        f'<item oor:path="/org.openoffice.Office.Writer/DefaultFontCJK">{writer_props}</item>'
        f"{vcl_items}"
        "</oor:items>"
    )


def _build_macos_fonts_conf(soffice_path, cache_dir):
    bundled_fonts = os.path.join(
        os.path.dirname(os.path.dirname(os.path.abspath(soffice_path))),
        "Resources",
        "fonts",
    )
    font_dirs = [
        "/System/Library/Fonts",
        "/Library/Fonts",
        "/Applications/Microsoft Word.app/Contents/Resources/DFonts",
        os.path.expanduser("~/Library/Fonts"),
        bundled_fonts,
    ]
    dirs_xml = "".join(f"<dir>{_xml_escape(d)}</dir>" for d in font_dirs)
    return (
        '<?xml version="1.0"?>'
        '<!DOCTYPE fontconfig SYSTEM "urn:fontconfig:fonts.dtd">'
        f"<fontconfig>{dirs_xml}"
        f"<cachedir>{_xml_escape(cache_dir)}</cachedir>"
        "<alias><family>serif</family><prefer>"
        "<family>Times New Roman</family><family>SimSun</family>"
        "<family>Songti SC</family><family>Source Han Serif SC</family>"
        "<family>Noto Serif CJK SC</family><family>Hiragino Sans GB</family>"
        "</prefer></alias>"
        "<alias><family>sans-serif</family><prefer>"
        "<family>Arial</family><family>Microsoft YaHei</family>"
        "<family>Hiragino Sans GB</family><family>Source Han Sans CN</family>"
        "<family>Noto Sans CJK SC</family><family>STHeiti</family>"
        "</prefer></alias>"
        "<alias><family>monospace</family><prefer>"
        "<family>Menlo</family><family>Consolas</family>"
        "<family>Liberation Mono</family><family>Hiragino Sans GB</family>"
        "</prefer></alias>"
        "</fontconfig>"
    )


# 16:9 slide canvas in 1/100 mm.
SLIDE_W = 33867
SLIDE_H = 19050


class OfficeEngine:
    """Owns the soffice process, the UNO connection and the open documents."""

    def __init__(self, soffice_path, port):
        self.soffice_path = soffice_path
        self.port = port
        self.profile_dir = tempfile.mkdtemp(prefix="inno-uno-profile-")
        self.proc = None
        self.ctx = None
        self.desktop = None
        self.docs = {}  # docId -> {"component": ..., "kind": ..., "path": ...}

    def _prepare_font_environment(self):
        """Seed CJK default fonts and macOS fontconfig so bundled soffice never
        falls back to symbol-only OpenSymbol during HTML import or PDF export."""
        user_dir = os.path.join(self.profile_dir, "user")
        os.makedirs(user_dir, exist_ok=True)
        xcu_path = os.path.join(user_dir, "registrymodifications.xcu")
        with open(xcu_path, "w", encoding="utf-8") as fh:
            fh.write(_build_cjk_registry_xcu())

        env = dict(os.environ)
        if sys.platform == "darwin" and not env.get("FONTCONFIG_FILE"):
            uid = os.getuid() if hasattr(os, "getuid") else "user"
            cache_dir = os.path.join(tempfile.gettempdir(), f"inno-uno-font-cache-{uid}")
            os.makedirs(cache_dir, mode=0o700, exist_ok=True)
            conf_path = os.path.join(self.profile_dir, "fonts.conf")
            with open(conf_path, "w", encoding="utf-8") as fh:
                fh.write(_build_macos_fonts_conf(self.soffice_path, cache_dir))
            env["FONTCONFIG_FILE"] = conf_path
        return env

    # ── lifecycle ──────────────────────────────────────────────────────────
    def start(self):
        env = self._prepare_font_environment()
        args = [
            self.soffice_path,
            "--headless", "--invisible", "--norestore", "--nologo", "--nofirststartwizard",
            f"-env:UserInstallation={uno.systemPathToFileUrl(self.profile_dir)}",
            f"--accept=socket,host=127.0.0.1,port={self.port};urp;",
        ]
        self.proc = subprocess.Popen(
            args, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        local_ctx = uno.getComponentContext()
        resolver = local_ctx.ServiceManager.createInstanceWithContext(
            "com.sun.star.bridge.UnoUrlResolver", local_ctx)
        url = (f"uno:socket,host=127.0.0.1,port={self.port};urp;"
               "StarOffice.ComponentContext")
        last_err = None
        deadline = time.monotonic() + 60.0
        while time.monotonic() < deadline:  # up to ~60s for cold start
            if self.proc.poll() is not None:
                raise RuntimeError(
                    f"soffice exited during startup (code {self.proc.returncode})")
            try:
                self.ctx = resolver.resolve(url)
                break
            except Exception as err:  # NoConnectException while booting
                last_err = err
                time.sleep(0.15)
        if self.ctx is None:
            raise RuntimeError(f"could not connect to soffice: {last_err}")
        smgr = self.ctx.ServiceManager
        self.desktop = smgr.createInstanceWithContext(
            "com.sun.star.frame.Desktop", self.ctx)

    def shutdown(self):
        for doc_id in list(self.docs):
            try:
                self.close(doc_id)
            except Exception:
                pass
        try:
            if self.desktop is not None:
                self.desktop.terminate()
        except Exception:
            pass
        if self.proc is not None:
            try:
                self.proc.wait(timeout=1.5)
            except Exception:
                self.proc.kill()
                self.proc.wait(timeout=1)
        shutil.rmtree(self.profile_dir, ignore_errors=True)

    # ── documents ──────────────────────────────────────────────────────────
    @staticmethod
    def _kind_of(component):
        if component.supportsService("com.sun.star.text.TextDocument"):
            return "doc"
        if component.supportsService("com.sun.star.sheet.SpreadsheetDocument"):
            return "sheet"
        if component.supportsService("com.sun.star.presentation.PresentationDocument"):
            return "slide"
        return None

    def open(self, path, read_only=False):
        # Canonical paths keep a single component owner, including symlink aliases.
        path = os.path.realpath(path)
        if any(entry["path"] == path for entry in self.docs.values()):
            raise ValueError("document already open; close its existing handle first")
        if not os.path.isfile(path):
            raise FileNotFoundError(path)
        # Disable macros (MacroExecutionMode=0 / NEVER_EXECUTE) and external
        # link updates (UpdateDocMode=0 / NO_UPDATE) on every opened document.
        props = [
            prop("Hidden", True),
            prop("MacroExecutionMode", 0),
            prop("UpdateDocMode", 0),
        ]
        if read_only:
            props.append(prop("ReadOnly", True))
        component = self.desktop.loadComponentFromURL(
            file_url(path), "_blank", 0, tuple(props))
        if component is None:
            raise RuntimeError(f"LibreOffice could not open {path}")
        kind = self._kind_of(component)
        if kind is None:
            component.close(False)
            raise RuntimeError("unsupported document type (not doc/sheet/slide)")
        doc_id = uuid.uuid4().hex[:12]
        self.docs[doc_id] = {"component": component, "kind": kind, "path": path}
        return {"docId": doc_id, "kind": kind, "path": path}

    def _doc(self, doc_id):
        entry = self.docs.get(doc_id)
        if entry is None:
            raise KeyError(f"unknown docId {doc_id} (closed or engine restarted)")
        return entry

    def close(self, doc_id):
        entry = self.docs.pop(doc_id)
        entry["component"].close(False)
        return {"closed": doc_id}

    def save(self, doc_id, path=None):
        entry = self._doc(doc_id)
        component = entry["component"]
        if path is None:
            component.store()
            return {"saved": entry["path"]}
        ext = os.path.splitext(path)[1].lower()
        filter_name = SAVE_FILTERS.get((entry["kind"], ext))
        if filter_name is None:
            raise ValueError(f"no save filter for kind={entry['kind']} ext={ext}")
        # Save-as must retarget later in-place saves and preserve existing files.
        path = os.path.realpath(path)
        component.storeAsURL(file_url(path), (prop("FilterName", filter_name), prop("Overwrite", False)))
        entry["path"] = path
        return {"saved": path}

    def convert(self, path, target, out_dir):
        # Render the existing owner so unsaved edits are included without a
        # competing component that could close or overwrite the original.
        path = os.path.realpath(path)
        entry_id = next((key for key, entry in self.docs.items() if entry["path"] == path), None)
        temporary = entry_id is None
        if temporary:
            entry_id = self.open(path, read_only=True)["docId"]
        try:
            entry = self._doc(entry_id)
            ext = "." + target.lstrip(".").lower()
            if ext == ".pdf":
                filter_name = PDF_FILTERS.get(entry["kind"])
            else:
                filter_name = SAVE_FILTERS.get((entry["kind"], ext))
            if filter_name is None:
                raise ValueError(f"cannot convert {entry['kind']} to {ext}")
            base = os.path.splitext(os.path.basename(path))[0]
            out_path = os.path.join(out_dir, base + ext)
            entry["component"].storeToURL(
                file_url(out_path), (prop("FilterName", filter_name),))
            return {"output": out_path}
        finally:
            if temporary:
                self.close(entry_id)

    # ── creation (generation pipeline) ─────────────────────────────────────
    def create(self, path, spec):
        """Create a new document from a constrained intermediate form.

        doc:   spec = {"html": "<full html document>"} — imported through the
               StarWriter HTML filter so headings/lists/tables map to real
               Word styles.
        slide: spec = {"accent": "#RRGGBB"?, "slides": [slide-dsl]} — built
               shape-by-shape on a 16:9 canvas.
        sheet: spec = {"sheets": [{"name": str, "rows": [[cell...]]}]}
        """
        # Generation promises a new document; never truncate an existing target.
        if os.path.lexists(path):
            raise FileExistsError("create requires a new target path")
        ext = os.path.splitext(path)[1].lower()
        if ext in (".docx", ".odt"):
            kind, component = "doc", self._create_doc_from_html(spec.get("html") or "")
        elif ext in (".pptx", ".odp"):
            kind, component = "slide", self._create_slide_deck(spec)
        elif ext in (".xlsx", ".ods"):
            kind, component = "sheet", self._create_sheet_book(spec)
        else:
            raise ValueError(f"unsupported create target extension: {ext}")
        try:
            component.storeToURL(
                file_url(path), (prop("FilterName", SAVE_FILTERS[(kind, ext)]),))
        finally:
            component.close(False)
        return {"created": path, "kind": kind}

    def _create_doc_from_html(self, html):
        if "<" not in html:
            raise ValueError("doc creation needs an HTML document in spec.html")
        sanitized_html = _sanitize_import_html(html)
        fd, tmp_path = tempfile.mkstemp(suffix=".html", prefix="inno-create-")
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as fh:
                fh.write(sanitized_html)
            component = self.desktop.loadComponentFromURL(
                file_url(tmp_path), "_blank", 0,
                (
                    prop("Hidden", True),
                    prop("FilterName", "HTML (StarWriter)"),
                    prop("MacroExecutionMode", 0),
                    prop("UpdateDocMode", 0),
                ))
            if component is None or not component.supportsService(
                    "com.sun.star.text.TextDocument"):
                raise RuntimeError("HTML import did not produce a text document")
            self._ensure_doc_cjk_fonts(component)
            return component
        finally:
            try:
                os.unlink(tmp_path)
            except OSError:
                pass

    @staticmethod
    def _ensure_doc_cjk_fonts(component):
        """Guard imported HTML documents against empty or OpenSymbol eastAsia styles."""
        try:
            families = component.getStyleFamilies()
            if not families.hasByName("ParagraphStyles"):
                return
            para_styles = families.getByName("ParagraphStyles")
        except Exception:
            return
        for style_name in _WRITER_CORE_PARAGRAPH_STYLES:
            try:
                if not para_styles.hasByName(style_name):
                    continue
                style = para_styles.getByName(style_name)
                asian = str(getattr(style, "CharFontNameAsian", "") or "").strip()
                if asian.lower() in _INVALID_CJK_FONTS or ";" in asian:
                    style.CharFontNameAsian = DOC_ASIAN_FONT
            except Exception:
                continue

    def _create_sheet_book(self, spec):
        sheets_spec = spec.get("sheets") or []
        if not sheets_spec:
            raise ValueError("sheet creation needs spec.sheets")
        component = self.desktop.loadComponentFromURL(
            "private:factory/scalc", "_blank", 0, (prop("Hidden", True),))
        try:
            sheets = component.Sheets
            for i, sheet_spec in enumerate(sheets_spec):
                name = str(sheet_spec.get("name") or f"Sheet{i + 1}")[:31]
                if i == 0:
                    sheet = sheets.getByIndex(0)
                    sheet.Name = name
                else:
                    sheets.insertNewByName(name, i)
                    sheet = sheets.getByName(name)
                rows = sheet_spec.get("rows") or []
                for r, row in enumerate(rows):
                    for c, value in enumerate(row):
                        cell = sheet.getCellByPosition(c, r)
                        if isinstance(value, (int, float)) and not isinstance(value, bool):
                            cell.setValue(value)
                        else:
                            cell.setString("" if value is None else str(value))
                # Bold header row when the sheet has one.
                if rows:
                    header = sheet.getCellRangeByPosition(0, 0, max(len(rows[0]) - 1, 0), 0)
                    header.CharWeight = 150.0  # com.sun.star.awt.FontWeight.BOLD
                    header.CharWeightAsian = 150.0
            return component
        except Exception:
            component.close(False)
            raise

    # slide deck ------------------------------------------------------------
    def _create_slide_deck(self, spec):
        slides_spec = spec.get("slides") or []
        if not slides_spec:
            raise ValueError("slide creation needs spec.slides")
        accent = parse_color(spec.get("accent"), 0x2563EB)
        component = self.desktop.loadComponentFromURL(
            "private:factory/simpress", "_blank", 0, (prop("Hidden", True),))
        try:
            pages = component.getDrawPages()
            for i, slide in enumerate(slides_spec):
                page = pages.getByIndex(0) if i == 0 else pages.insertNewByIndex(i)
                page.Width = SLIDE_W
                page.Height = SLIDE_H
                self._fill_slide(component, page, slide, accent)
            return component
        except Exception:
            component.close(False)
            raise

    def _fill_slide(self, doc, page, slide, accent):
        layout = slide.get("layout", "bullets")
        if layout == "title":
            self._textbox(doc, page, slide.get("title", ""),
                          x=4000, y=7000, w=SLIDE_W - 8000, h=3000,
                          size=40, bold=True, color=0x1A1A1A, align=3)  # center
            if slide.get("subtitle"):
                self._textbox(doc, page, slide["subtitle"],
                              x=4000, y=10500, w=SLIDE_W - 8000, h=2000,
                              size=20, color=0x555555, align=3)
        elif layout == "section":
            self._rect(doc, page, 0, 6500, SLIDE_W, 5000, accent)
            self._textbox(doc, page, slide.get("title", ""),
                          x=2500, y=7900, w=SLIDE_W - 5000, h=2400,
                          size=32, bold=True, color=0xFFFFFF, align=3)
        else:
            self._slide_header(doc, page, slide.get("title", ""), accent)
            if layout == "two_column":
                left = slide.get("left") or []
                right = slide.get("right") or []
                self._textbox(doc, page, "\n".join("• " + str(b) for b in left),
                              x=1800, y=4700, w=14800, h=13000, size=18)
                self._textbox(doc, page, "\n".join("• " + str(b) for b in right),
                              x=17200, y=4700, w=14800, h=13000, size=18)
            else:  # bullets
                bullets = slide.get("bullets") or []
                self._textbox(doc, page, "\n".join("• " + str(b) for b in bullets),
                              x=2200, y=4700, w=SLIDE_W - 4400, h=13000, size=20)
        if slide.get("notes"):
            self._set_notes(page, slide["notes"])

    def _slide_header(self, doc, page, title, accent):
        self._rect(doc, page, 0, 0, SLIDE_W, 320, accent)
        self._textbox(doc, page, title, x=1800, y=1100, w=SLIDE_W - 3600, h=1800,
                      size=28, bold=True, color=0x1A1A1A)
        self._rect(doc, page, 1800, 3300, 6000, 120, accent)

    @staticmethod
    def _no_border(shape):
        shape.LineStyle = uno.Enum("com.sun.star.drawing.LineStyle", "NONE")

    def _textbox(self, doc, page, text, x, y, w, h, size=18, bold=False,
                 color=0x333333, align=0):
        shape = doc.createInstance("com.sun.star.drawing.TextShape")
        pt = uno.createUnoStruct("com.sun.star.awt.Point")
        pt.X, pt.Y = x, y
        sz = uno.createUnoStruct("com.sun.star.awt.Size")
        sz.Width, sz.Height = w, h
        shape.Position = pt
        shape.Size = sz
        page.add(shape)
        shape.FillStyle = uno.Enum("com.sun.star.drawing.FillStyle", "NONE")
        self._no_border(shape)
        shape.TextWordWrap = True
        shape.TextAutoGrowHeight = False
        shape.setString(str(text))
        shape.CharHeight = float(size)
        shape.CharHeightAsian = float(size)
        shape.CharFontNameAsian = ASIAN_FONT
        if bold:
            shape.CharWeight = 150.0       # FontWeight.BOLD
            shape.CharWeightAsian = 150.0
        shape.CharColor = color
        shape.CharColorTheme = -1  # keep the explicit color on OOXML export
        if align == 3:
            shape.ParaAdjust = uno.Enum(
                "com.sun.star.style.ParagraphAdjust", "CENTER")
        return shape

    def _rect(self, doc, page, x, y, w, h, fill):
        shape = doc.createInstance("com.sun.star.drawing.RectangleShape")
        pt = uno.createUnoStruct("com.sun.star.awt.Point")
        pt.X, pt.Y = x, y
        sz = uno.createUnoStruct("com.sun.star.awt.Size")
        sz.Width, sz.Height = w, h
        shape.Position = pt
        shape.Size = sz
        page.add(shape)
        shape.FillStyle = uno.Enum("com.sun.star.drawing.FillStyle", "SOLID")
        shape.FillColor = fill
        # Shapes carry a theme color reference (FillColorTheme=4 → accent1) that
        # the OOXML export prefers over the direct FillColor, turning every
        # accent rect into the theme's accent1 (#18A303 green). -1 detaches it
        # so the pptx keeps the explicit srgb color.
        shape.FillColorTheme = -1
        self._no_border(shape)
        return shape

    def _set_notes(self, page, notes):
        notes_page = page.getNotesPage()
        for i in range(notes_page.Count):
            shape = notes_page.getByIndex(i)
            try:
                if shape.supportsService("com.sun.star.drawing.TextShape"):
                    shape.setString(str(notes))
                    return
            except Exception:
                continue


    # These methods belong to OfficeEngine: a stray top-level handle() here
    # nested every inspection/edit method and made all such RPC calls fail.
    # ── inspection (schema-on-demand outline) ──────────────────────────────
    def inspect(self, doc_id):
        entry = self._doc(doc_id)
        kind = entry["kind"]
        if kind == "doc":
            return {"kind": kind, **self._inspect_doc(entry["component"])}
        if kind == "sheet":
            return {"kind": kind, **self._inspect_sheet(entry["component"])}
        return {"kind": kind, **self._inspect_slide(entry["component"])}

    @staticmethod
    def _doc_paragraphs(doc):
        """All text paragraphs in document order (main text body only)."""
        result = []
        enum = doc.Text.createEnumeration()
        while enum.hasMoreElements():
            el = enum.nextElement()
            if el.supportsService("com.sun.star.text.Paragraph"):
                result.append(el)
        return result

    def _inspect_doc(self, doc):
        paragraphs = self._doc_paragraphs(doc)
        items = []
        for i, p in enumerate(paragraphs[:500]):
            items.append({
                "index": i,
                "style": p.ParaStyleName,
                "text": p.getString()[:200],
            })
        table_count = doc.TextTables.Count
        return {
            "paragraphCount": len(paragraphs),
            "tableCount": table_count,
            "truncated": len(paragraphs) > 500,
            "paragraphs": items,
        }

    def _inspect_sheet(self, doc):
        sheets = doc.Sheets
        out = []
        for name in sheets.ElementNames:
            sheet = sheets.getByName(name)
            cursor = sheet.createCursor()
            cursor.gotoEndOfUsedArea(False)
            addr = cursor.RangeAddress
            out.append({
                "name": name,
                "rows": addr.EndRow + 1,
                "cols": addr.EndColumn + 1,
            })
        return {"sheets": out}

    def _inspect_slide(self, doc):
        pages = doc.getDrawPages()
        out = []
        for i in range(pages.Count):
            page = pages.getByIndex(i)
            texts = []
            for j in range(page.Count):
                shape = page.getByIndex(j)
                try:
                    text = shape.getString()
                except Exception:
                    text = ""
                if text:
                    texts.append({"shape": j, "text": text[:120]})
            out.append({"index": i, "texts": texts})
        return {"slideCount": pages.Count, "slides": out}

    # ── atomic edits ───────────────────────────────────────────────────────
    def exec_ops(self, doc_id, ops):
        entry = self._doc(doc_id)
        results = []
        for op in ops:
            name = op.get("op")
            handler = getattr(self, f"_op_{name}", None)
            if handler is None:
                results.append({"op": name, "ok": False,
                                "error": f"unknown op for engine: {name}"})
                continue
            try:
                kwargs = {k: v for k, v in op.items() if k != "op"}
                results.append({"op": name, "ok": True,
                                "result": handler(entry, **kwargs)})
            except Exception as err:
                results.append({"op": name, "ok": False, "error": str(err)})
        return {"results": results}

    # doc ops ----------------------------------------------------------------
    def _op_list_paragraphs(self, entry):
        if entry["kind"] != "doc":
            raise ValueError("list_paragraphs is a doc op")
        return self._inspect_doc(entry["component"])

    def _op_replace_text(self, entry, find="", replace="", all=True):
        doc = entry["component"]
        if entry["kind"] != "doc" or not find:
            raise ValueError("replace_text needs kind=doc and a find string")
        rd = doc.createReplaceDescriptor()
        rd.SearchString = find
        rd.ReplaceString = replace
        if all:
            return {"replaced": doc.replaceAll(rd)}
        found = doc.findFirst(rd)
        if found is None:
            return {"replaced": 0}
        found.setString(replace)
        return {"replaced": 1}

    def _op_set_paragraph(self, entry, index=-1, text=""):
        paragraphs = self._doc_paragraphs(entry["component"])
        if not 0 <= index < len(paragraphs):
            raise IndexError(f"paragraph index {index} out of range "
                             f"(0..{len(paragraphs) - 1})")
        paragraphs[index].setString(text)
        return {"index": index}

    def _op_delete_paragraph(self, entry, index=-1):
        doc = entry["component"]
        paragraphs = self._doc_paragraphs(doc)
        if not 0 <= index < len(paragraphs):
            raise IndexError(f"paragraph index {index} out of range "
                             f"(0..{len(paragraphs) - 1})")
        target = paragraphs[index]
        cursor = doc.Text.createTextCursorByRange(target.getStart())
        cursor.gotoRange(target.getEnd(), True)
        # Swallow the trailing paragraph break when there is a next paragraph.
        if index + 1 < len(paragraphs):
            cursor.goRight(1, True)
        cursor.setString("")
        return {"deleted": index}

    def _op_insert_paragraph(self, entry, text="", style=None, index=None):
        doc = entry["component"]
        paragraphs = self._doc_paragraphs(doc)
        text_obj = doc.Text
        if index is None or index >= len(paragraphs):
            cursor = text_obj.createTextCursor()
            cursor.gotoEnd(False)
            if paragraphs:
                text_obj.insertString(cursor, "\n", False)
            text_obj.insertString(cursor, text, False)
            new_range = cursor.getEnd()
        else:
            if not 0 <= index < len(paragraphs):
                raise IndexError(f"paragraph index {index} out of range")
            anchor = paragraphs[index]
            cursor = text_obj.createTextCursorByRange(anchor.getStart())
            text_obj.insertString(cursor, text + "\n", False)
            new_range = anchor.getStart()
        if style:
            style_cursor = text_obj.createTextCursorByRange(new_range)
            style_cursor.ParaStyleName = style
        return {"inserted": text[:80]}

    def _op_insert_table(self, entry, rows=None, index=None):
        doc = entry["component"]
        rows = rows or []
        if not rows or not all(isinstance(r, list) and r for r in rows):
            raise ValueError("insert_table needs rows: [[cell, ...], ...]")
        n_rows = len(rows)
        n_cols = max(len(r) for r in rows)
        table = doc.createInstance("com.sun.star.text.TextTable")
        table.initialize(n_rows, n_cols)
        paragraphs = self._doc_paragraphs(doc)
        text_obj = doc.Text
        if index is None or index >= len(paragraphs):
            cursor = text_obj.createTextCursor()
            cursor.gotoEnd(False)
        else:
            anchor = paragraphs[index]
            cursor = text_obj.createTextCursorByRange(anchor.getStart())
        text_obj.insertTextContent(cursor, table, False)
        for r, row in enumerate(rows):
            for c, cell in enumerate(row):
                table.getCellByPosition(c, r).setString(str(cell))
        return {"rows": n_rows, "cols": n_cols}

    # sheet ops --------------------------------------------------------------
    def _sheet(self, entry, name):
        if entry["kind"] != "sheet":
            raise ValueError("op requires a spreadsheet document")
        sheets = entry["component"].Sheets
        if name is None:
            return sheets.getByIndex(0)
        if name not in sheets.ElementNames:
            raise KeyError(f"no sheet named {name!r}; have {list(sheets.ElementNames)}")
        return sheets.getByName(name)

    def _op_get_range(self, entry, sheet=None, range="A1:C10"):
        s = self._sheet(entry, sheet)
        cells = s.getCellRangeByName(range)
        return {"range": range, "values": [list(row) for row in cells.getDataArray()]}

    def _op_set_cell(self, entry, sheet=None, cell="", value=None):
        s = self._sheet(entry, sheet)
        if not cell:
            raise ValueError("set_cell needs a cell address like B2")
        target = s.getCellRangeByName(cell)
        if isinstance(value, (int, float)) and not isinstance(value, bool):
            target.setValue(value)
        elif value is None:
            target.setString("")
        else:
            target.setString(str(value))
        return {"cell": cell}

    def _op_append_row(self, entry, sheet=None, values=None):
        s = self._sheet(entry, sheet)
        values = values or []
        cursor = s.createCursor()
        cursor.gotoEndOfUsedArea(False)
        row_index = cursor.RangeAddress.EndRow + 1
        for col, value in enumerate(values):
            cell = s.getCellByPosition(col, row_index)
            if isinstance(value, (int, float)) and not isinstance(value, bool):
                cell.setValue(value)
            else:
                cell.setString("" if value is None else str(value))
        return {"row": row_index + 1}  # 1-based for the caller

    def _op_insert_rows(self, entry, sheet=None, index=0, count=1):
        s = self._sheet(entry, sheet)
        s.Rows.insertByIndex(int(index), int(count))
        return {"inserted": int(count), "at": int(index)}

    # slide ops --------------------------------------------------------------
    def _slide_page(self, entry, index):
        if entry["kind"] != "slide":
            raise ValueError("op requires a presentation document")
        pages = entry["component"].getDrawPages()
        if not 0 <= index < pages.Count:
            raise IndexError(f"slide index {index} out of range (0..{pages.Count - 1})")
        return pages.getByIndex(index)

    def _op_add_slide(self, entry, index=None, title=None, body=None):
        doc = entry["component"]
        if entry["kind"] != "slide":
            raise ValueError("add_slide requires a presentation document")
        pages = doc.getDrawPages()
        at = pages.Count if index is None else int(index)
        page = pages.insertNewByIndex(at)
        texts = [t for t in (title, body) if t]
        placed = 0
        for j in range(page.Count):
            if placed >= len(texts):
                break
            shape = page.getByIndex(j)
            try:
                shape.setString(texts[placed])
                placed += 1
            except Exception:
                continue
        return {"index": at, "textShapesFilled": placed}

    def _op_set_slide_text(self, entry, slide=-1, shape=-1, text=""):
        page = self._slide_page(entry, int(slide))
        if not 0 <= int(shape) < page.Count:
            raise IndexError(f"shape index {shape} out of range (0..{page.Count - 1})")
        page.getByIndex(int(shape)).setString(text)
        return {"slide": int(slide), "shape": int(shape)}

    def _op_delete_slide(self, entry, index=-1):
        doc = entry["component"]
        page = self._slide_page(entry, int(index))
        doc.getDrawPages().remove(page)
        return {"deleted": int(index)}

    def _op_list_slides(self, entry):
        if entry["kind"] != "slide":
            raise ValueError("list_slides is a slide op")
        return self._inspect_slide(entry["component"])

    def _op_list_sheets(self, entry):
        if entry["kind"] != "sheet":
            raise ValueError("list_sheets is a sheet op")
        return self._inspect_sheet(entry["component"])


def handle(engine, request):
    cmd = request.get("cmd")
    if cmd == "ping":
        return {"pong": True, "docs": len(engine.docs)}
    if cmd == "open":
        return engine.open(request["path"], bool(request.get("readOnly")))
    if cmd == "close":
        return engine.close(request["docId"])
    if cmd == "inspect":
        return engine.inspect(request["docId"])
    if cmd == "exec":
        return engine.exec_ops(request["docId"], request.get("ops") or [])
    if cmd == "save":
        return engine.save(request["docId"], request.get("path"))
    if cmd == "convert":
        return engine.convert(request["path"], request["to"], request["outDir"])
    if cmd == "create":
        return engine.create(request["path"], request.get("spec") or {})
    raise ValueError(f"unknown cmd {cmd!r}")


def main():
    parser = argparse.ArgumentParser(description="Inno Agent UNO bridge")
    parser.add_argument("--soffice", required=True)
    parser.add_argument("--port", type=int, default=2002)
    args = parser.parse_args()

    engine = OfficeEngine(args.soffice, args.port)
    try:
        engine.start()
    except Exception as err:
        log(f"engine start failed: {err}")
        send({"type": "error", "error": str(err)})
        return 1

    def on_signal(_sig, _frame):
        engine.shutdown()
        os._exit(0)

    signal.signal(signal.SIGTERM, on_signal)
    signal.signal(signal.SIGINT, on_signal)

    send({"type": "ready", "port": args.port})
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            request = json.loads(line)
        except json.JSONDecodeError:
            send({"id": None, "ok": False, "error": "invalid JSON"})
            continue
        req_id = request.get("id")
        try:
            if request.get("cmd") == "shutdown":
                send({"id": req_id, "ok": True, "result": {"bye": True}})
                break
            result = handle(engine, request)
            send({"id": req_id, "ok": True, "result": result})
        except Exception as err:
            log(f"request {req_id} failed: {traceback.format_exc(limit=3)}")
            send({"id": req_id, "ok": False, "error": str(err)})
    engine.shutdown()
    return 0


if __name__ == "__main__":
    sys.exit(main())
