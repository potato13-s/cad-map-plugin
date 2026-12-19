# -*- coding: utf-8 -*-
"""md2docx_py.py — Markdown 教程 → 原生 .docx（python-docx）。
用法：python md2docx_py.py <输入.md> <输出.docx>
支持：#/##/### 标题、表格（Table Grid）、无序/有序列表、行内代码、粗体、``` 代码块。
"""
import sys
import re

from docx import Document
from docx.shared import Pt, RGBColor
from docx.oxml.ns import qn


def set_eastasia(style, name='微软雅黑'):
    rpr = style.element.get_or_add_rPr()
    rfonts = rpr.find(qn('w:rFonts'))
    if rfonts is None:
        rfonts = rpr.makeelement(qn('w:rFonts'), {})
        rpr.append(rfonts)
    rfonts.set(qn('w:eastAsia'), name)


def add_runs(par, text):
    """行内格式：`code` 与 **粗体**。"""
    pos = 0
    for m in re.finditer(r'`([^`]+)`|\*\*([^*]+)\*\*', text):
        if m.start() > pos:
            par.add_run(text[pos:m.start()])
        if m.group(1) is not None:
            r = par.add_run(m.group(1))
            r.font.name = 'Consolas'
            r.font.size = Pt(10)
            rpr = r._element.get_or_add_rPr()
            rf = rpr.makeelement(qn('w:rFonts'), {qn('w:ascii'): 'Consolas', qn('w:hAnsi'): 'Consolas', qn('w:eastAsia'): '微软雅黑'})
            rpr.append(rf)
            shd = rpr.makeelement(qn('w:shd'), {qn('w:val'): 'clear', qn('w:fill'): 'F0F0F0'})
            rpr.append(shd)
        else:
            par.add_run(m.group(2)).bold = True
        pos = m.end()
    if pos < len(text):
        par.add_run(text[pos:])


def main():
    src, dst = sys.argv[1], sys.argv[2]
    with open(src, 'r', encoding='utf-8-sig') as f:
        lines = f.read().replace('\r\n', '\n').split('\n')

    doc = Document()
    normal = doc.styles['Normal']
    normal.font.name = '微软雅黑'
    normal.font.size = Pt(11)
    set_eastasia(normal)
    for hname in ('Heading 1', 'Heading 2', 'Heading 3'):
        try:
            st = doc.styles[hname]
            st.font.name = '微软雅黑'
            set_eastasia(st)
            st.font.color.rgb = RGBColor(0x1F, 0x3B, 0x57)
        except KeyError:
            pass

    i, n = 0, len(lines)
    while i < n:
        stripped = lines[i].strip()
        if not stripped:
            i += 1
            continue
        # 表格
        if stripped.startswith('|'):
            rows = []
            while i < n and lines[i].strip().startswith('|'):
                cells = [c.strip() for c in lines[i].strip().strip('|').split('|')]
                rows.append(cells)
                i += 1
            body = [r for r in rows if not all(re.fullmatch(r':?-{2,}:?', c or '---') for c in r)]
            if not body:
                continue
            ncols = max(len(r) for r in body)
            table = doc.add_table(rows=len(body), cols=ncols)
            table.style = 'Table Grid'
            for ri, r in enumerate(body):
                for ci in range(ncols):
                    cell = table.cell(ri, ci)
                    cell.text = ''
                    par = cell.paragraphs[0]
                    txt = r[ci] if ci < len(r) else ''
                    add_runs(par, txt)
                    for run in par.runs:
                        run.font.size = Pt(10)
                        if ri == 0:
                            run.bold = True
            doc.add_paragraph()
            continue
        # 标题
        m = re.match(r'^(#{1,4})\s+(.*)$', stripped)
        if m:
            level = min(len(m.group(1)), 3)
            h = doc.add_heading('', level=level)
            add_runs(h, m.group(2))
            i += 1
            continue
        # 代码块
        if stripped.startswith('```'):
            i += 1
            buf = []
            while i < n and not lines[i].strip().startswith('```'):
                buf.append(lines[i])
                i += 1
            i += 1
            p = doc.add_paragraph()
            p.paragraph_format.left_indent = Pt(18)
            r = p.add_run('\n'.join(buf) if buf else ' ')
            r.font.name = 'Consolas'
            r.font.size = Pt(10)
            rpr = r._element.get_or_add_rPr()
            rf = rpr.makeelement(qn('w:rFonts'), {qn('w:ascii'): 'Consolas', qn('w:hAnsi'): 'Consolas', qn('w:eastAsia'): '微软雅黑'})
            rpr.append(rf)
            shd = rpr.makeelement(qn('w:shd'), {qn('w:val'): 'clear', qn('w:fill'): 'F5F5F5'})
            rpr.append(shd)
            continue
        # 无序列表
        if stripped.startswith('- '):
            while i < n and lines[i].strip().startswith('- '):
                p = doc.add_paragraph(style='List Bullet')
                add_runs(p, lines[i].strip()[2:])
                i += 1
            continue
        # 有序列表
        if re.match(r'^\d+\.\s+', stripped):
            while i < n and re.match(r'^\d+\.\s+', lines[i].strip()):
                p = doc.add_paragraph(style='List Number')
                add_runs(p, re.sub(r'^\d+\.\s+', '', lines[i].strip()))
                i += 1
            continue
        # 普通段落
        p = doc.add_paragraph()
        add_runs(p, stripped)
        i += 1

    doc.save(dst)
    print('OK', dst)


if __name__ == '__main__':
    main()