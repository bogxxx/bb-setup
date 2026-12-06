#!/usr/bin/env python3
"""Import a reveal-style HTML deck into a JSON list of slides."""

import argparse
import json
import pathlib
import sys
from html.parser import HTMLParser

VOID_TAGS = {
    "area",
    "base",
    "br",
    "col",
    "embed",
    "hr",
    "img",
    "input",
    "link",
    "meta",
    "param",
    "source",
    "track",
    "wbr",
}
SKIP_TAGS = {"script", "style", "template", "noscript"}
LABEL_TAGS = {"p", "span", "div", "small", "h3", "h4", "h5", "h6", "label"}
NESTED_BLOCK = {
    "p",
    "div",
    "ul",
    "ol",
    "table",
    "section",
    "blockquote",
    "pre",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "figure",
    "aside",
}
BLOCK_TAGS = {
    "address",
    "article",
    "aside",
    "blockquote",
    "caption",
    "dd",
    "div",
    "dl",
    "dt",
    "figcaption",
    "figure",
    "footer",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "header",
    "li",
    "ol",
    "p",
    "pre",
    "section",
    "table",
    "tbody",
    "td",
    "tfoot",
    "th",
    "thead",
    "tr",
    "ul",
}
TABLE_WRAPS = {"thead", "tbody", "tfoot"}
SHORT_LABEL_MAX = 64


class Node:
    def __init__(self, tag, attrs):
        self.tag = tag
        self.attrs = {}
        for key, value in attrs:
            self.attrs[key.lower()] = "" if value is None else value
        self.children = []
        self.parent = None
        self.start = None
        self.end = None


class TreeBuilder(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.root = Node("#document", [])
        self.stack = [self.root]
        self._open_at = None
        self._void_node = None
        self._closed_node = None
        self._abs_base = 0
        self._index_base = 0

    def feed(self, data):
        self._index_base = self._abs_base
        before = len(self.rawdata)
        super().feed(data)
        consumed = before + len(data) - len(self.rawdata)
        self._abs_base = self._index_base + consumed

    def close(self):
        self._index_base = self._abs_base
        before = len(self.rawdata)
        super().close()
        consumed = before - len(self.rawdata)
        self._abs_base = self._index_base + consumed

    def _abs(self, index):
        if index is None:
            return None
        return self._index_base + index

    def parse_starttag(self, i):
        self._open_at = i
        self._void_node = None
        self._closed_node = None
        endpos = super().parse_starttag(i)
        if isinstance(endpos, int) and endpos >= 0:
            if self._void_node is not None and self._void_node.end is None:
                self._void_node.end = self._abs(endpos)
            if self._closed_node is not None and self._closed_node.end is None:
                self._closed_node.end = self._abs(endpos)
        return endpos

    def parse_endtag(self, i):
        self._closed_node = None
        endpos = super().parse_endtag(i)
        if (
            isinstance(endpos, int)
            and endpos >= 0
            and self._closed_node is not None
            and self._closed_node.end is None
        ):
            self._closed_node.end = self._abs(endpos)
        return endpos

    def handle_starttag(self, tag, attrs):
        tag = tag.lower()
        node = Node(tag, attrs)
        node.start = self._abs(self._open_at)
        parent = self.stack[-1]
        node.parent = parent
        parent.children.append(node)
        if tag in VOID_TAGS:
            self._void_node = node
        else:
            self.stack.append(node)

    def handle_endtag(self, tag):
        tag = tag.lower()
        for index in range(len(self.stack) - 1, 0, -1):
            if self.stack[index].tag == tag:
                self._closed_node = self.stack[index]
                del self.stack[index:]
                return

    def handle_data(self, data):
        if data:
            self.stack[-1].children.append(data)


def parse_html(text):
    builder = TreeBuilder()
    builder.feed(text)
    builder.close()
    return builder.root, text


def collapse(text):
    return " ".join(text.split())


def has_class(node, name):
    return name in (node.attrs.get("class") or "").split()


def is_notes_aside(node):
    return node.tag == "aside" and (
        has_class(node, "notes") or has_class(node, "slide-notes")
    )


def ancestor_tag(node, tag):
    cur = node.parent
    while cur is not None:
        if cur.tag == tag:
            return True
        cur = cur.parent
    return False


def in_notes(node):
    cur = node.parent
    while cur is not None:
        if is_notes_aside(cur):
            return True
        cur = cur.parent
    return False


def in_table(node):
    return ancestor_tag(node, "table")


def in_li(node):
    return ancestor_tag(node, "li")


def in_svg(node):
    return ancestor_tag(node, "svg")


def is_under(node, consumed):
    cur = node.parent
    while cur is not None:
        if cur in consumed:
            return True
        cur = cur.parent
    return False


def is_inside(node, ancestor):
    cur = node
    while cur is not None:
        if cur is ancestor:
            return True
        cur = cur.parent
    return False


def contains(node, target):
    for child in node.children:
        if not isinstance(child, Node) or child.tag in SKIP_TAGS:
            continue
        if child is target or contains(child, target):
            return True
    return False


def descendants(node):
    found = []

    def rec(element):
        for child in element.children:
            if not isinstance(child, Node) or child.tag in SKIP_TAGS:
                continue
            found.append(child)
            rec(child)

    rec(node)
    return found


def is_slide_stack(section):
    saw_section = False
    for child in section.children:
        if isinstance(child, str):
            if child.strip():
                return False
            continue
        if child.tag in SKIP_TAGS:
            continue
        if child.tag != "section":
            return False
        saw_section = True
    return saw_section


def top_level_sections(root):
    found = []

    def add_section(section):
        if is_slide_stack(section):
            for child in section.children:
                if isinstance(child, Node) and child.tag == "section":
                    add_section(child)
            return
        found.append(section)

    def walk(node):
        for child in node.children:
            if not isinstance(child, Node) or child.tag in SKIP_TAGS:
                continue
            if child.tag == "section":
                add_section(child)
            else:
                walk(child)

    walk(root)
    return found


def is_kept_src(src):
    if not isinstance(src, str):
        return False
    text = src.strip()
    if not text:
        return False
    lowered = text.lower()
    if lowered.startswith(("http://", "https://", "//", "javascript:", "file:")):
        return False
    if lowered.startswith("data:"):
        return text.startswith("data:image/")
    return True


def _name_boundary(markup, index):
    if index >= len(markup):
        return True
    ch = markup[index]
    return not (ch.isalnum() or ch in "-:_")


def _looks_like_markup(markup, index):
    if index + 1 >= len(markup):
        return False
    nxt = markup[index + 1]
    return nxt.isalpha() or nxt in "/!?"


def _tag_end(markup, start):
    quote = None
    index = start + 1
    limit = len(markup)
    while index < limit:
        ch = markup[index]
        if quote is not None:
            if ch == quote:
                quote = None
            index += 1
            continue
        if ch in ("'", '"'):
            quote = ch
            index += 1
            continue
        if ch == ">":
            return index + 1
        index += 1
    return -1


def _is_self_closing(head):
    if not head.endswith(">"):
        return False
    return head[:-1].rstrip().endswith("/")


def _is_event_attr(name):
    lowered = name.lower()
    return lowered.startswith("on") and lowered != "orient"


def _strip_tag_events(tag):
    ws = " \t\n\r\f"
    index = 1
    limit = len(tag)
    if index < limit and tag[index] == "/":
        index += 1
    while index < limit and tag[index] not in ws + "/>":
        index += 1
    pieces = [tag[:index]]
    dropped = False
    while index < limit:
        if tag[index] == ">":
            pieces.append(tag[index:])
            break
        if tag[index] == "/" and index + 1 < limit and tag[index + 1] == ">":
            pieces.append(tag[index:])
            break
        space = index
        while index < limit and (
            tag[index] in ws
            or (
                tag[index] == "/"
                and not (index + 1 < limit and tag[index + 1] == ">")
            )
        ):
            index += 1
        if index >= limit or tag[index] == ">" or (
            tag[index] == "/" and index + 1 < limit and tag[index + 1] == ">"
        ):
            pieces.append(tag[space:])
            break
        name_start = index
        while index < limit and tag[index] not in ws + "=/>":
            index += 1
        name = tag[name_start:index]
        if not name:
            index = name_start + 1
            continue
        after_name = index
        value_end = after_name
        eq = index
        while eq < limit and tag[eq] in ws:
            eq += 1
        if eq < limit and tag[eq] == "=":
            value_end = eq + 1
            while value_end < limit and tag[value_end] in ws:
                value_end += 1
            if value_end < limit and tag[value_end] in "'\"":
                quote = tag[value_end]
                value_end += 1
                while value_end < limit and tag[value_end] != quote:
                    value_end += 1
                if value_end < limit:
                    value_end += 1
            else:
                while value_end < limit and tag[value_end] not in ws + ">":
                    value_end += 1
        if _is_event_attr(name):
            dropped = True
            index = value_end
            continue
        separator = "".join(ch for ch in tag[space:name_start] if ch in ws)
        if not separator:
            previous = pieces[-1]
            if not previous or previous[-1] not in "'\"":
                separator = " "
        pieces.append(separator)
        pieces.append(tag[name_start:value_end])
        index = value_end
    if not dropped:
        return tag
    return "".join(pieces)


def _close_tag_end(markup, lower, name, start):
    token = "</" + name
    token_len = len(token)
    index = start
    while True:
        found = lower.find(token, index)
        if found < 0:
            return -1
        if _name_boundary(markup, found + token_len):
            end = _tag_end(markup, found)
            if end >= 0:
                return end
        index = found + token_len


def clean_drawing(markup):
    out = []
    index = 0
    limit = len(markup)
    lower = markup.lower()
    while index < limit:
        start = markup.find("<", index)
        if start < 0:
            out.append(markup[index:])
            break
        if not _looks_like_markup(markup, start):
            out.append(markup[index : start + 1])
            index = start + 1
            continue
        out.append(markup[index:start])
        if markup.startswith("<!--", start):
            end = markup.find("-->", start + 4)
            if end < 0:
                out.append(markup[start:])
                break
            out.append(markup[start : end + 3])
            index = end + 3
            continue
        if markup.startswith("<![CDATA[", start):
            end = markup.find("]]>", start + 9)
            if end < 0:
                out.append(markup[start:])
                break
            out.append(markup[start : end + 3])
            index = end + 3
            continue
        if markup.startswith("<?", start):
            end = markup.find("?>", start + 2)
            if end < 0:
                out.append(markup[start:])
                break
            out.append(markup[start : end + 2])
            index = end + 2
            continue
        if markup.startswith("<!", start):
            end = markup.find(">", start + 2)
            if end < 0:
                out.append(markup[start:])
                break
            out.append(markup[start : end + 1])
            index = end + 1
            continue
        if lower.startswith("<script", start) and _name_boundary(markup, start + 7):
            end_start = _tag_end(markup, start)
            if end_start < 0:
                break
            if _is_self_closing(markup[start:end_start]):
                index = end_start
                continue
            end_close = _close_tag_end(markup, lower, "script", end_start)
            if end_close < 0:
                break
            index = end_close
            continue
        end = _tag_end(markup, start)
        if end < 0:
            out.append(markup[start:])
            break
        out.append(_strip_tag_events(markup[start:end]))
        index = end
    return "".join(out)


def flat_text(node):
    parts = []

    def rec(element):
        for child in element.children:
            if isinstance(child, str):
                parts.append(child)
            elif child.tag == "br":
                parts.append(" ")
            elif child.tag in SKIP_TAGS:
                continue
            elif child.tag == "img":
                alt = child.attrs.get("alt") or ""
                if alt.strip():
                    parts.append(" ")
                    parts.append(alt)
            else:
                rec(child)

    rec(node)
    return collapse("".join(parts))


def has_nested_block(node):
    for child in node.children:
        if not isinstance(child, Node):
            continue
        if child.tag in NESTED_BLOCK or has_nested_block(child):
            return True
    return False


def is_short_label(node):
    if node.tag not in LABEL_TAGS or has_nested_block(node):
        return False
    text = flat_text(node)
    return bool(text) and len(text) <= SHORT_LABEL_MAX


def find_title(section):
    for node in descendants(section):
        if node.tag not in ("h1", "h2"):
            continue
        if in_notes(node) or in_table(node) or in_li(node):
            continue
        return node
    return None


def find_explicit_kicker(section):
    for node in descendants(section):
        if node.tag != "p" or not has_class(node, "kicker"):
            continue
        if in_notes(node) or in_table(node) or in_li(node):
            continue
        return node
    return None


def find_short_label(section, title_node):
    found = []

    def rec(node):
        for child in node.children:
            if not isinstance(child, Node) or child.tag in SKIP_TAGS:
                continue
            if child is title_node:
                return True
            if is_notes_aside(child):
                continue
            if contains(child, title_node):
                if rec(child):
                    return True
                continue
            if in_notes(child) or in_table(child) or in_li(child):
                continue
            if is_short_label(child):
                found.append(child)
                return True
            if rec(child):
                return True
        return False

    rec(section)
    if not found:
        return None
    return found[0]


def find_kicker(section, title_node):
    explicit = find_explicit_kicker(section)
    if explicit is not None and flat_text(explicit):
        return explicit
    if title_node is None:
        return None
    label = find_short_label(section, title_node)
    if label is not None and flat_text(label):
        return label
    return None


def find_bullets(section):
    bullets = []
    for node in descendants(section):
        if node.tag != "li":
            continue
        if in_notes(node) or in_table(node):
            continue
        bullets.append(node)
    return bullets


def leading_emph(li):
    for child in li.children:
        if isinstance(child, str):
            if child.strip():
                return None
            continue
        if child.tag in ("strong", "b"):
            return child
        return None
    return None


def bullet_text(li, emph_node):
    parts = []

    def rec(element):
        for child in element.children:
            if isinstance(child, str):
                parts.append(child)
            elif emph_node is not None and child is emph_node:
                continue
            elif child.tag == "li":
                continue
            elif child.tag == "br":
                parts.append(" ")
            elif child.tag in SKIP_TAGS:
                continue
            elif child.tag == "img":
                alt = child.attrs.get("alt") or ""
                if alt.strip():
                    parts.append(" ")
                    parts.append(alt)
            else:
                rec(child)

    rec(li)
    return collapse("".join(parts))


def find_body_paragraphs(section, kicker_node):
    found = []
    for node in descendants(section):
        if node.tag != "p":
            continue
        if kicker_node is not None and is_inside(node, kicker_node):
            continue
        if in_notes(node) or in_table(node) or in_li(node):
            continue
        found.append(node)
    return found


def find_figures(section):
    figures = []
    for node in descendants(section):
        if node.tag != "img" or in_notes(node):
            continue
        src = node.attrs.get("src", "")
        if is_kept_src(src):
            figures.append(src.strip())
    return figures


def find_drawings(section, source):
    drawings = []
    nodes = []
    for node in descendants(section):
        if node.tag != "svg" or in_notes(node) or in_svg(node):
            continue
        if has_class(node, "chart"):
            continue
        if node.start is None or node.end is None or node.end < node.start:
            continue
        markup = source[node.start : node.end]
        if not markup.lower().startswith("<svg"):
            continue
        cleaned = clean_drawing(markup)
        if not cleaned:
            continue
        drawings.append(cleaned)
        nodes.append(node)
    return drawings, nodes


def row_cells(tr):
    cells = []

    def rec(node):
        for child in node.children:
            if not isinstance(child, Node) or child.tag == "table":
                continue
            if child.tag in ("td", "th"):
                cells.append(flat_text(child))
            else:
                rec(child)

    rec(tr)
    return cells


def table_rows(table):
    rows = []

    def walk(node):
        for child in node.children:
            if not isinstance(child, Node) or child.tag == "table":
                continue
            if child.tag == "tr":
                cells = row_cells(child)
                if cells:
                    rows.append(cells)
            elif child.tag in TABLE_WRAPS:
                walk(child)

    walk(table)
    return rows


def table_captions(table):
    captions = []

    def walk(node):
        for child in node.children:
            if not isinstance(child, Node) or child.tag == "table":
                continue
            if child.tag == "caption":
                text = flat_text(child)
                if text:
                    captions.append(text)
            else:
                walk(child)

    walk(table)
    return captions


def find_table(section):
    for node in descendants(section):
        if node.tag != "table" or in_notes(node) or in_table(node):
            continue
        rows = table_rows(node)
        if rows:
            return node, rows
    return None, None


def uncovered_table_text(table):
    parts = []

    def rec(node, in_stored):
        for child in node.children:
            if isinstance(child, str):
                if not in_stored:
                    parts.append(child)
                continue
            if child.tag == "table":
                if not in_stored:
                    text = flat_text(child)
                    if text:
                        parts.append(" ")
                        parts.append(text)
                continue
            if child.tag in ("td", "th", "caption"):
                rec(child, True)
                continue
            rec(child, in_stored)

    rec(table, False)
    return collapse("".join(parts))


def notes_asides(section):
    found = []
    for node in descendants(section):
        if is_notes_aside(node) and not in_notes(node):
            found.append(node)
    return found


def block_lines(node, consumed):
    if node in consumed or is_under(node, consumed) or node.tag in SKIP_TAGS:
        return []
    lines = []
    inline = []

    def flush():
        text = collapse("".join(inline))
        del inline[:]
        if text:
            lines.append(text)

    def walk_inline(element):
        if element in consumed or is_under(element, consumed) or element.tag in SKIP_TAGS:
            return
        for child in element.children:
            if isinstance(child, str):
                inline.append(child)
            elif child.tag == "br":
                flush()
            elif child in consumed or is_under(child, consumed) or child.tag in SKIP_TAGS:
                continue
            elif child.tag == "img":
                flush()
                alt = collapse(child.attrs.get("alt") or "")
                if alt:
                    lines.append(alt)
            elif child.tag in BLOCK_TAGS:
                flush()
                lines.extend(block_lines(child, consumed))
            else:
                walk_inline(child)

    for child in node.children:
        if isinstance(child, str):
            inline.append(child)
            continue
        if child in consumed or is_under(child, consumed) or child.tag in SKIP_TAGS:
            continue
        if child.tag == "br":
            flush()
            continue
        if child.tag == "img":
            flush()
            alt = collapse(child.attrs.get("alt") or "")
            if alt:
                lines.append(alt)
            continue
        if child.tag in BLOCK_TAGS:
            flush()
            lines.extend(block_lines(child, consumed))
            continue
        walk_inline(child)
    flush()
    return lines


def clean_lines(text):
    if not text:
        return ""
    lines = []
    for line in text.replace("\r\n", "\n").replace("\r", "\n").split("\n"):
        cleaned = collapse(line)
        if cleaned:
            lines.append(cleaned)
    return "\n".join(lines)


def collect_notes(section):
    pieces = []

    def add(text):
        cleaned = clean_lines(text)
        if cleaned and cleaned not in pieces:
            pieces.append(cleaned)

    add(section.attrs.get("data-notes", ""))
    add(section.attrs.get("notes", ""))
    for node in descendants(section):
        if node.tag != "section":
            continue
        add(node.attrs.get("data-notes", ""))
        add(node.attrs.get("notes", ""))
    for aside in notes_asides(section):
        add("\n".join(block_lines(aside, set())))
    return "\n".join(pieces)


def slide_from_section(section, source):
    title_node = find_title(section)
    kicker_node = find_kicker(section, title_node)
    bullet_nodes = find_bullets(section)
    body_nodes = find_body_paragraphs(section, kicker_node)
    table_node, rows = find_table(section)
    figures = find_figures(section)
    drawings, drawing_nodes = find_drawings(section, source)

    consumed = set()
    if title_node is not None:
        consumed.add(title_node)
    if kicker_node is not None:
        consumed.add(kicker_node)
    consumed.update(bullet_nodes)
    consumed.update(body_nodes)
    for aside in notes_asides(section):
        consumed.add(aside)
    consumed.update(drawing_nodes)

    captions = []
    extra_table = ""
    if table_node is not None and rows:
        consumed.add(table_node)
        captions = table_captions(table_node)
        extra_table = uncovered_table_text(table_node)

    body_parts = []
    for node in body_nodes:
        text = flat_text(node)
        if text:
            body_parts.append(text)
    for caption in captions:
        if caption:
            body_parts.append(caption)
    if extra_table:
        body_parts.append(extra_table)
    for line in block_lines(section, consumed):
        if line:
            body_parts.append(line)

    bullets = []
    for li in bullet_nodes:
        emph_node = leading_emph(li)
        emph = flat_text(emph_node) if emph_node is not None else ""
        text = bullet_text(li, emph_node)
        if not emph and not text:
            continue
        item = {}
        if emph:
            item["emph"] = emph
        item["text"] = text
        bullets.append(item)

    slide = {
        "title": flat_text(title_node) if title_node is not None else "",
        "body": "\n".join(body_parts),
    }
    if kicker_node is not None:
        kicker = flat_text(kicker_node)
        if kicker:
            slide["kicker"] = kicker
    if bullets:
        slide["bullets"] = bullets
    if figures:
        slide["figure"] = figures[0]
        slide["figures"] = figures
    if drawings:
        slide["drawings"] = drawings
    if rows:
        slide["table"] = rows
    slide["notes"] = collect_notes(section)
    ordered = {}
    for key in (
        "title",
        "kicker",
        "body",
        "bullets",
        "figure",
        "figures",
        "drawings",
        "table",
        "notes",
    ):
        if key in slide:
            ordered[key] = slide[key]
    return ordered


def main(argv=None):
    parser = argparse.ArgumentParser(
        description="Import a reveal-style HTML deck into a slides JSON list."
    )
    parser.add_argument("source", help="Path to the source HTML deck")
    parser.add_argument("slides_json", help="Path to write the JSON list")
    args = parser.parse_args(argv)

    source = pathlib.Path(args.source)
    dest = pathlib.Path(args.slides_json)
    if not source.is_file():
        print(f"Source not found: {source}", file=sys.stderr)
        return 1
    try:
        text = source.read_text(encoding="utf-8")
    except OSError as err:
        print(f"Could not read {source}: {err}", file=sys.stderr)
        return 1

    root, source = parse_html(text)
    sections = top_level_sections(root)
    if not sections:
        print("No sections found.", file=sys.stderr)
        return 1

    payload = json.dumps(
        [slide_from_section(section, source) for section in sections],
        indent=2,
        ensure_ascii=False,
    )
    payload = payload + "\n"
    try:
        dest.write_text(payload, encoding="utf-8")
    except OSError as err:
        print(f"Could not write {dest}: {err}", file=sys.stderr)
        return 1
    print(f"slides: {len(sections)} path: {dest.resolve()}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
