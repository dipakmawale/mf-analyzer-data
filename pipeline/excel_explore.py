"""Styled template for the Explore funds "Download this list" button.

The page reads the style of each cell in row 5 (header) and row 6 (one sample cell per kind of value)
and writes the list itself, so one template serves every list the page can show.
"""
import io
from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill, Alignment, Border, Side

NAVY, MUTED, LINE = '0B1F3A', '6B7280', 'D9DEE7'


def build_template():
    wb = Workbook()
    ws = wb.active
    ws.title = 'List'
    ws.sheet_view.showGridLines = False
    F = lambda **k: Font(name='Arial', **k)
    ws['A1'] = 'Title'; ws['A1'].font = F(bold=True, size=14, color=NAVY)
    ws['A2'] = 'Subtitle'; ws['A2'].font = F(size=9, color=MUTED)
    ws['A3'] = 'Note'; ws['A3'].font = F(size=8, italic=True, color=MUTED)
    thin = Border(bottom=Side(style='thin', color=LINE))
    head = dict(font=F(bold=True, size=9, color='FFFFFF'), fill=PatternFill('solid', fgColor=NAVY),
                alignment=Alignment(horizontal='center', vertical='center', wrap_text=True))
    # row 5: header styles (A: left-aligned text header, B: number header)
    for ref, h in (('A5', 'left'), ('B5', 'center')):
        c = ws[ref]; c.value = 'Header'
        c.font, c.fill = head['font'], head['fill']
        c.alignment = Alignment(horizontal=h, vertical='center', wrap_text=True)
    # row 6: one sample per kind of value
    kinds = [('A6', 'text', None, 'left', False), ('B6', 'percent', '0.0%;-0.0%;0.0%', 'right', False),
             ('C6', 'number', '#,##0.00', 'right', False), ('D6', 'date', 'dd-mmm-yyyy', 'right', False),
             ('E6', 'integer', '0', 'right', False), ('F6', 'bold text', None, 'left', True),
             ('G6', 'bold percent', '0.0%;-0.0%;0.0%', 'right', True), ('H6', 'rupees', '#,##0', 'right', False)]
    for ref, label, fmt, h, bold in kinds:
        c = ws[ref]; c.value = label
        c.font = F(size=9, bold=bold, color=NAVY if bold else '1B2430')
        c.alignment = Alignment(horizontal=h, vertical='center')
        c.border = thin
        if fmt: c.number_format = fmt
    ws.freeze_panes = 'A6'
    out = io.BytesIO(); wb.save(out)
    return out.getvalue()


if __name__ == '__main__':
    open('explore_template.xlsx', 'wb').write(build_template())
