"""Styled, empty 'MF Portfolio Check' workbook. The page fills it in the browser (pipeline/check.js, exportXlsx):
fixed cells on the Portfolio, Returns and Risk sheets, and table rows copied from each sheet's styled prototype row.

Contract with check.js (keep both in step):
- Portfolio: B3 subtitle; tiles B6 D6 F6 H6 J6 L6; B8 verdict; insight rows 10..21 (B level word, C text merged C:M)
- Returns: B2:G4 fixed (today's mix, category mix, Nifty 50 for 1M..5Y); each-fund header row 6, prototype row 7
- Holdings: header 1, data prototype 2, total prototype 3
- Funds, Growth, Calendar years, Risk, Outlook, Actions, Allocation, Transactions: header 1, prototype 2
- Chart ranges end at placeholder rows: 9991 Returns (funds), 9992 Growth, 9993 Allocation (asset classes)
"""
import io
from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
from openpyxl.chart import BarChart, LineChart, Reference
from openpyxl.formatting.rule import CellIsRule

NAVY, AMBER, GREY, LINE, MUTED, GREEN, RED, BLUE = '0B1F3A', 'F5A623', 'F4F6F9', 'D9DEE7', '6B7280', '1E8E3E', 'C62828', '2F6FDE'
F = lambda **k: Font(name='Arial', **k)
RUPEE = '[>=10000000]"₹"##\\,##\\,##\\,##0;[>=100000]"₹"##\\,##\\,##0;"₹"#,##0'
RUPEE2 = '"₹"#,##0.00;-"₹"#,##0.00'
PCT = '+0.0%;-0.0%;0.0%'
PCT0 = '0%'
UNITS = '#,##0.000'
HDR = PatternFill('solid', fgColor=NAVY)
TILE = PatternFill('solid', fgColor=GREY)
THIN = Border(bottom=Side(style='thin', color=LINE))


def _header(ws, cols, widths, row=1):
    for j, (h, w) in enumerate(zip(cols, widths), 1):
        c = ws.cell(row, j, h)
        c.font = F(bold=True, size=9, color='FFFFFF'); c.fill = HDR
        c.alignment = Alignment(horizontal='left' if j == 1 else 'center', vertical='center', wrap_text=True)
        if w: ws.column_dimensions[c.column_letter].width = w
    ws.row_dimensions[row].height = 30


def _proto(ws, row, fmts, bold=False, fill=None, wrap=False):
    for j, fmt in enumerate(fmts, 1):
        c = ws.cell(row, j)
        c.font = F(size=9, bold=bold, color=NAVY if bold else '1B2430')
        c.number_format = fmt or 'General'
        c.border = THIN
        c.alignment = Alignment(horizontal='left' if fmt in (None, '@') else 'right', vertical='top' if wrap else 'center', wrap_text=wrap and fmt in (None, '@'))
        if fill: c.fill = fill


def _signs(ws, rng):
    ws.conditional_formatting.add(rng, CellIsRule(operator='lessThan', formula=['0'], font=Font(name='Arial', size=9, color=RED)))
    ws.conditional_formatting.add(rng, CellIsRule(operator='greaterThan', formula=['0'], font=Font(name='Arial', size=9, color=GREEN)))


def _quartile(ws, rng):
    ws.conditional_formatting.add(rng, CellIsRule(operator='equal', formula=['"Q1"'], fill=PatternFill('solid', fgColor='D7F0DD'), font=Font(name='Arial', size=9, bold=True, color=GREEN)))
    ws.conditional_formatting.add(rng, CellIsRule(operator='equal', formula=['"Q4"'], fill=PatternFill('solid', fgColor='FBE0E0'), font=Font(name='Arial', size=9, bold=True, color=RED)))


def _table(wb, name, cols, widths, fmts, freeze='A2', wrap=False, signs=None):
    ws = wb.create_sheet(name); ws.sheet_view.showGridLines = False
    _header(ws, cols, widths); _proto(ws, 2, fmts, wrap=wrap)
    ws.freeze_panes = freeze
    if signs: _signs(ws, signs)
    return ws


def _chart_style(ch, title, h_cm, w_cm):
    ch.title = title; ch.height = h_cm; ch.width = w_cm; ch.roundedCorners = False
    if ch.legend is not None: ch.legend.position = 'b'; ch.legend.overlay = False
    ch.x_axis.delete = False; ch.y_axis.delete = False


def build_template():
    wb = Workbook()
    wb.calculation.fullCalcOnLoad = True

    # ---------- Returns: the mix table, then each fund
    r = wb.active; r.title = 'Returns'; r.sheet_view.showGridLines = False
    periods = ['1M', '3M', '6M', '1Y', '3Y (a year)', '5Y (a year)']
    _header(r, ['', *periods], [34, 11, 11, 11, 11, 12, 12])
    for i, lab in enumerate(["Today's mix", 'Same mix of category averages', 'Nifty 50 index fund'], 2):
        r.cell(i, 1, lab).font = F(size=9, bold=(i == 2), color=NAVY if i == 2 else '1B2430')
        for j in range(2, 8):
            c = r.cell(i, j); c.number_format = PCT; c.font = F(size=9, bold=(i == 2)); c.border = THIN; c.alignment = Alignment(horizontal='right')
    _signs(r, 'B2:G4')
    _header(r, ['Fund', '1M', '3M', '6M', '1Y', '3Y (a year)', '5Y (a year)', 'Category 3Y', 'Category 5Y', '3Y quartile'], [None] * 7 + [12, 12, 10], row=6)
    _proto(r, 7, [None, PCT, PCT, PCT, PCT, PCT, PCT, PCT, PCT, None])
    r['J7'].alignment = Alignment(horizontal='center')
    _signs(r, 'B7:I5000'); _quartile(r, 'J7:J5000')
    r.freeze_panes = 'B2'

    # ---------- Holdings
    h = wb.create_sheet('Holdings'); h.sheet_view.showGridLines = False
    _header(h, ['Fund', 'Name on statement', 'Fund house', 'Category', 'Plan', 'Option', 'Folio', 'ISIN', 'Units', 'NAV (₹)', 'Value (₹)', 'Weight', 'Invested (₹)', 'Gain (₹)', 'Gain %', 'Regular-plan cost a year (₹)'],
            [40, 46, 24, 24, 9, 12, 16, 14, 12, 11, 14, 8, 14, 13, 9, 14])
    _proto(h, 2, [None, None, None, None, None, None, '@', None, UNITS, '#,##0.0000', RUPEE, '0.0%', RUPEE, RUPEE, PCT, RUPEE])
    _proto(h, 3, [None] * 10 + [RUPEE, '0.0%', RUPEE, RUPEE, PCT, RUPEE], bold=True, fill=TILE)
    h['E2'].alignment = Alignment(horizontal='center')
    h.freeze_panes = 'B2'; h.auto_filter.ref = 'A1:P2'
    _signs(h, 'N2:O5000')
    h.conditional_formatting.add('E2:E5000', CellIsRule(operator='equal', formula=['"Regular"'], font=Font(name='Arial', size=9, bold=True, color=RED)))

    # ---------- Funds: risk, consistency and outlook of each fund
    _table(wb, 'Funds', ['Fund', 'Volatility', 'Worst fall', 'Beta vs Nifty 50', "Share of Nifty's falls", 'Sharpe', 'Beat category (rolling 1Y)', 'In 3 years: weak (₹)', 'Middle (₹)', 'Strong (₹)', 'Chance of a loss after 1 year'],
           [40, 11, 11, 11, 12, 9, 13, 14, 14, 14, 13], [None, '0.0%', PCT, '0.00', PCT0, '0.00', PCT0, RUPEE, RUPEE, RUPEE, PCT0], freeze='B2')

    # ---------- Growth: ₹10 lakh in today's mix
    g = _table(wb, 'Growth', ['Month', "Today's mix (₹)", 'Category averages (₹)', 'Nifty 50 (₹)'], [12, 16, 18, 14], ['mmm yyyy', RUPEE, RUPEE, RUPEE])
    _table(wb, 'Calendar years', ['Year', "Today's mix", 'Category averages', 'Nifty 50'], [12, 14, 16, 12], [None, PCT, PCT, PCT], signs='B2:D100')

    # ---------- Risk, Outlook, Actions, Allocation, Transactions
    _table(wb, 'Risk', ['Measure', "Today's mix", 'Nifty 50', 'What it means'], [34, 14, 12, 70], [None, '@', '@', None], wrap=True)
    _table(wb, 'Outlook', ['', 'Weak: 1 in 10 worse (₹)', 'Middle (₹)', 'Strong: 1 in 10 better (₹)', 'Chance of being below today', 'Nifty 50, middle (₹)'], [14, 18, 15, 18, 15, 16], [None, RUPEE, RUPEE, RUPEE, PCT0, RUPEE])
    a = _table(wb, 'Actions', ['#', 'Action', 'Impact', 'Why and how', 'Funds'], [5, 44, 34, 90, 70], ['0', None, None, None, None], wrap=True)
    al = _table(wb, 'Allocation', ['Group', 'Name', 'Value (₹)', 'Share'], [14, 44, 16, 9], [None, None, RUPEE, '0.0%'])
    _table(wb, 'Transactions', ['Date', 'Fund', 'Folio', 'Type', 'Description', 'Amount (₹)', 'Units', 'NAV (₹)', 'Unit balance'], [12, 40, 15, 13, 50, 14, 12, 11, 13],
           ['dd mmm yyyy', None, '@', None, None, RUPEE2, '#,##0.000;-#,##0.000', '#,##0.0000', UNITS])

    # ---------- Portfolio (dashboard, first)
    p = wb.create_sheet('Portfolio', 0); p.sheet_view.showGridLines = False; p.sheet_view.zoomScale = 90
    p.page_setup.orientation = 'landscape'; p.page_setup.fitToWidth = 1; p.page_setup.fitToHeight = 0; p.sheet_properties.pageSetUpPr.fitToPage = True
    p.column_dimensions['A'].width = 2
    for c in 'BCDEFGHIJKLM': p.column_dimensions[c].width = 12.5
    p['B2'] = 'My Mutual Fund Portfolio'; p['B2'].font = F(bold=True, size=20, color=NAVY)
    p['B3'].font = F(size=10, color=MUTED)
    tiles = [('Value', RUPEE), ('Invested', RUPEE), ('Gain', RUPEE), ('Gain on cost', PCT), ("Today's mix, 5Y a year", PCT), ('Regular-plan cost a year', RUPEE)]
    for i, (lab, fmt) in enumerate(tiles):
        c1, c2 = 'BDFHJL'[i], 'CEGIKM'[i]
        p.merge_cells(f'{c1}5:{c2}5'); p.merge_cells(f'{c1}6:{c2}6')
        p[f'{c1}5'] = lab; p[f'{c1}5'].font = F(size=9, color=MUTED); p[f'{c1}5'].alignment = Alignment(horizontal='center')
        p[f'{c1}6'].font = F(size=16, bold=True, color=NAVY); p[f'{c1}6'].number_format = fmt; p[f'{c1}6'].alignment = Alignment(horizontal='center', vertical='center')
        for c in (c1, c2):
            for rr in (5, 6): p[f'{c}{rr}'].fill = TILE
    p.row_dimensions[5].height = 20; p.row_dimensions[6].height = 34
    for cell in ('F6', 'H6', 'J6'):
        p.conditional_formatting.add(cell, CellIsRule(operator='lessThan', formula=['0'], font=Font(name='Arial', bold=True, size=16, color=RED)))
        p.conditional_formatting.add(cell, CellIsRule(operator='greaterThan', formula=['0'], font=Font(name='Arial', bold=True, size=16, color=GREEN)))
    p.conditional_formatting.add('L6', CellIsRule(operator='greaterThan', formula=['0'], font=Font(name='Arial', bold=True, size=16, color=RED)))
    p.merge_cells('B8:M8'); p['B8'].font = F(size=11, bold=True, color='7A5300'); p['B8'].fill = PatternFill('solid', fgColor='FFF4DE'); p.row_dimensions[8].height = 24
    p['B8'].alignment = Alignment(vertical='center', indent=1)
    for rr in range(10, 22):
        p.merge_cells(f'C{rr}:M{rr}')
        p[f'B{rr}'].font = F(size=8, bold=True, color='FFFFFF'); p[f'B{rr}'].alignment = Alignment(horizontal='center', vertical='center')
        p[f'C{rr}'].font = F(size=10, color='1B2430'); p[f'C{rr}'].alignment = Alignment(vertical='center', wrap_text=True)
        p.row_dimensions[rr].height = 30
    for word, col in (('Good', GREEN), ('Act', RED), ('Watch', 'B7791F'), ('Note', BLUE)):
        p.conditional_formatting.add('B10:B21', CellIsRule(operator='equal', formula=[f'"{word}"'], fill=PatternFill('solid', fgColor=col), font=Font(name='Arial', size=8, bold=True, color='FFFFFF')))

    ch = BarChart(); ch.type = 'col'; ch.grouping = 'clustered'
    ch.add_data(Reference(r, min_col=1, max_col=7, min_row=2, max_row=4), from_rows=True, titles_from_data=True)
    ch.set_categories(Reference(r, min_col=2, max_col=7, min_row=1, max_row=1))
    _chart_style(ch, 'Returns: your mix vs category averages and Nifty 50', 8.5, 14); ch.y_axis.number_format = '0%'
    for s, col in zip(ch.series, (NAVY, '9AA5B1', AMBER)): s.graphicalProperties.solidFill = col
    p.add_chart(ch, 'B23')
    ln = LineChart()
    ln.add_data(Reference(g, min_col=2, max_col=4, min_row=1, max_row=9992), titles_from_data=True)
    ln.set_categories(Reference(g, min_col=1, min_row=2, max_row=9992))
    _chart_style(ln, "₹10 lakh in today's mix vs category averages and Nifty 50", 8.5, 14); ln.y_axis.number_format = '#,##0'; ln.x_axis.number_format = 'mmm yy'; ln.x_axis.tickLblSkip = 12; ln.x_axis.tickMarkSkip = 12
    for s, col, w in zip(ln.series, (NAVY, '9AA5B1', AMBER), (28000, 18000, 22000)):
        s.graphicalProperties.line.solidFill = col; s.graphicalProperties.line.width = w; s.smooth = False
    p.add_chart(ln, 'H23')
    fb = BarChart(); fb.type = 'bar'; fb.grouping = 'clustered'
    fb.add_data(Reference(r, min_col=6, max_col=6, min_row=6, max_row=9991), titles_from_data=True)
    fb.add_data(Reference(r, min_col=8, max_col=8, min_row=6, max_row=9991), titles_from_data=True)
    fb.set_categories(Reference(r, min_col=1, min_row=7, max_row=9991))
    _chart_style(fb, 'Each fund over 3 years (a year) vs its category', 10, 14); fb.y_axis.number_format = '0%'; fb.x_axis.scaling.orientation = 'maxMin'
    fb.series[0].graphicalProperties.solidFill = NAVY; fb.series[1].graphicalProperties.solidFill = '9AA5B1'
    p.add_chart(fb, 'B41')
    m = BarChart(); m.type = 'bar'
    m.add_data(Reference(al, min_col=4, min_row=1, max_row=9993), titles_from_data=True)
    m.set_categories(Reference(al, min_col=2, min_row=2, max_row=9993))
    _chart_style(m, 'Asset mix', 7, 14); m.legend = None; m.y_axis.number_format = '0%'; m.x_axis.scaling.orientation = 'maxMin'
    m.series[0].graphicalProperties.solidFill = NAVY
    p.add_chart(m, 'H41')
    p['B62'] = 'Built in your browser from your CAS statement; nothing was uploaded. Estimates and rule-based checks for information, not investment advice.'
    p['B62'].font = F(size=8, italic=True, color=MUTED)

    buf = io.BytesIO(); wb.save(buf)
    return buf.getvalue()


if __name__ == '__main__':
    import sys
    open(sys.argv[1] if len(sys.argv) > 1 else 'check_template.xlsx', 'wb').write(build_template())
