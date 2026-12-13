"""Styled, empty 'My MF Portfolio' workbook. The page fills it in the browser (pipeline/portfolio.js, exportXlsx):
fixed cells on the Portfolio sheet, and table rows copied from each sheet's styled prototype row.

Contract with portfolio.js (keep both in step):
- Portfolio!B3 subtitle; tiles B6 D6 F6 H6 J6 L6; insight rows 9..20 (B level word, C text, merged C:M)
- Holdings: header row 1, data prototype row 2, total prototype row 3
- Growth, Transactions, Allocation: header row 1, prototype row 2
- Tax: values B3..B6 and D3..D5, header row 9, prototype row 10
- Chart ranges end at placeholder rows: 9991 Holdings, 9992 Growth, 9993 Allocation (asset classes)
"""
import io
from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
from openpyxl.chart import BarChart, LineChart, Reference
from openpyxl.formatting.rule import CellIsRule, FormulaRule

NAVY, AMBER, GREY, LINE, MUTED, GREEN, RED, BLUE = '0B1F3A', 'F5A623', 'F4F6F9', 'D9DEE7', '6B7280', '1E8E3E', 'C62828', '2F6FDE'
F = lambda **k: Font(name='Arial', **k)
RUPEE = '[>=10000000]"₹"##\\,##\\,##\\,##0;[>=100000]"₹"##\\,##\\,##0;"₹"#,##0'
RUPEE2 = '"₹"#,##0.00;-"₹"#,##0.00'
PCT = '+0.0%;-0.0%;0.0%'
UNITS = '#,##0.000'
HDR_FILL = PatternFill('solid', fgColor=NAVY)
TILE_FILL = PatternFill('solid', fgColor=GREY)
THIN = Border(bottom=Side(style='thin', color=LINE))


def _header(ws, cols, widths, row=1):
    for j, (h, w) in enumerate(zip(cols, widths), 1):
        c = ws.cell(row, j, h)
        c.font = F(bold=True, size=9, color='FFFFFF'); c.fill = HDR_FILL
        c.alignment = Alignment(horizontal='left' if j == 1 else 'center', vertical='center', wrap_text=True)
        ws.column_dimensions[c.column_letter].width = w
    ws.row_dimensions[row].height = 30


def _proto(ws, row, fmts, bold=False, fill=None):
    for j, fmt in enumerate(fmts, 1):
        c = ws.cell(row, j)
        c.font = F(size=9, bold=bold, color=NAVY if bold else '1B2430')
        c.number_format = fmt or 'General'
        c.border = THIN
        c.alignment = Alignment(horizontal='left' if fmt is None or fmt == '@' else 'right', vertical='center')
        if fill: c.fill = fill


def _signs(ws, rng):
    ws.conditional_formatting.add(rng, CellIsRule(operator='lessThan', formula=['0'], font=Font(name='Arial', size=9, color=RED)))
    ws.conditional_formatting.add(rng, CellIsRule(operator='greaterThan', formula=['0'], font=Font(name='Arial', size=9, color=GREEN)))


def build_template():
    wb = Workbook()
    wb.calculation.fullCalcOnLoad = True

    # ---------- Holdings
    h = wb.active; h.title = 'Holdings'
    cols = ['Fund', 'Fund house', 'Category', 'Plan', 'Option', 'Folio', 'ISIN', 'Units', 'NAV (₹)', 'Value (₹)', 'Weight', 'Invested (₹)',
            'Gain (₹)', 'Gain %', 'Your return (XIRR)', 'Nifty 50, same money', '1Y', '3Y', '5Y', '3Y quartile']
    _header(h, cols, [46, 24, 24, 9, 12, 15, 14, 12, 11, 14, 8, 14, 13, 9, 11, 11, 8, 8, 8, 9])
    fm = [None, None, None, None, None, '@', None, UNITS, '#,##0.0000', RUPEE, '0.0%', RUPEE, RUPEE, PCT, PCT, PCT, PCT, PCT, PCT, None]
    _proto(h, 2, fm)
    _proto(h, 3, [None] * 9 + [RUPEE, '0.0%', RUPEE, RUPEE, PCT, PCT, None, None, None, None, None], bold=True, fill=TILE_FILL)
    for c in 'DET': h[f'{c}2'].alignment = Alignment(horizontal='center')
    h.freeze_panes = 'B2'; h.auto_filter.ref = 'A1:T2'; h.sheet_view.showGridLines = False
    _signs(h, 'M2:S5000')
    h.conditional_formatting.add('T2:T5000', CellIsRule(operator='equal', formula=['"Q1"'], fill=PatternFill('solid', fgColor='D7F0DD'), font=Font(name='Arial', size=9, bold=True, color=GREEN)))
    h.conditional_formatting.add('T2:T5000', CellIsRule(operator='equal', formula=['"Q4"'], fill=PatternFill('solid', fgColor='FBE0E0'), font=Font(name='Arial', size=9, bold=True, color=RED)))
    h.conditional_formatting.add('D2:D5000', CellIsRule(operator='equal', formula=['"Regular"'], font=Font(name='Arial', size=9, bold=True, color=RED)))

    # ---------- Growth
    g = wb.create_sheet('Growth')
    _header(g, ['Month', 'Your portfolio (₹)', 'Same money in Nifty 50 (₹)', 'Net invested (₹)'], [12, 18, 22, 16])
    _proto(g, 2, ['mmm yyyy', RUPEE, RUPEE, RUPEE])
    g.freeze_panes = 'A2'; g.sheet_view.showGridLines = False

    # ---------- Allocation
    a = wb.create_sheet('Allocation')
    _header(a, ['Group', 'Name', 'Value (₹)', 'Share'], [14, 44, 16, 9])
    _proto(a, 2, [None, None, RUPEE, '0.0%'])
    a.freeze_panes = 'A2'; a.sheet_view.showGridLines = False

    # ---------- Tax
    t = wb.create_sheet('Tax'); t.sheet_view.showGridLines = False
    t['A1'] = 'If you sold everything at the latest NAV'; t['A1'].font = F(bold=True, size=13, color=NAVY)
    t['A2'] = 'Gains'; t['B2'] = '(₹)'; t['D2'] = 'Estimated tax (₹)'
    for c in ('A2', 'B2', 'D2'): t[c].font = F(bold=True, size=9, color=MUTED)
    labels = ['Equity funds, short-term (20%)', 'Equity funds, long-term (12.5% above ₹1.25 lakh)', 'Other funds, long-term (12.5%)', 'Taxed at your slab rate']
    for i, lab in enumerate(labels, 3):
        t[f'A{i}'] = lab; t[f'A{i}'].font = F(size=9)
        for c in ('B', 'D'):
            t[f'{c}{i}'].number_format = RUPEE; t[f'{c}{i}'].font = F(size=10, bold=True, color=NAVY); t[f'{c}{i}'].border = THIN
    t['D6'].number_format = '@'
    t['A7'] = 'Estimate only: FY 2026-27 rules, units matched first-in first-out, surcharge and cess not included. Not tax advice.'
    t['A7'].font = F(size=8, italic=True, color=MUTED)
    _header(t, ['Fund', 'Tax type', 'Short-term gain (₹)', 'Long-term gain (₹)', 'Slab-rate gain (₹)'], [48, 26, 18, 18, 18], row=9)
    _proto(t, 10, [None, None, RUPEE, RUPEE, RUPEE])
    _signs(t, 'C10:E5000')

    # ---------- Transactions
    x = wb.create_sheet('Transactions')
    _header(x, ['Date', 'Fund', 'Folio', 'Type', 'Description', 'Amount (₹)', 'Units', 'NAV (₹)', 'Unit balance'], [12, 44, 15, 13, 52, 14, 12, 11, 13])
    _proto(x, 2, ['dd mmm yyyy', None, '@', None, None, RUPEE2, '#,##0.000;-#,##0.000', '#,##0.0000', UNITS])
    x.freeze_panes = 'A2'; x.auto_filter.ref = 'A1:I2'; x.sheet_view.showGridLines = False

    # ---------- Portfolio (dashboard, first)
    p = wb.create_sheet('Portfolio', 0); p.sheet_view.showGridLines = False; p.sheet_view.zoomScale = 90
    p.page_setup.orientation = 'landscape'; p.page_setup.fitToWidth = 1; p.page_setup.fitToHeight = 0; p.sheet_properties.pageSetUpPr.fitToPage = True
    p.column_dimensions['A'].width = 2
    for c in 'BCDEFGHIJKLM': p.column_dimensions[c].width = 12.5
    p['B2'] = 'My Mutual Fund Portfolio'; p['B2'].font = F(bold=True, size=20, color=NAVY)
    p['B3'].font = F(size=10, color=MUTED)
    tiles = [('Current value', RUPEE), ('Invested', RUPEE), ('Total gain', RUPEE), ('Gain on cost', PCT), ('Your return (XIRR)', PCT), ('Nifty 50, same money', PCT)]
    for i, (lab, fmt) in enumerate(tiles):
        c1 = 'BDFHJL'[i]; c2 = 'CEGIKM'[i]
        p.merge_cells(f'{c1}5:{c2}5'); p.merge_cells(f'{c1}6:{c2}6')
        p[f'{c1}5'] = lab; p[f'{c1}5'].font = F(size=9, color=MUTED); p[f'{c1}5'].alignment = Alignment(horizontal='center')
        p[f'{c1}6'].font = F(size=16, bold=True, color=NAVY); p[f'{c1}6'].number_format = fmt; p[f'{c1}6'].alignment = Alignment(horizontal='center', vertical='center')
        for c in (c1, c2):
            for r in (5, 6): p[f'{c}{r}'].fill = TILE_FILL
    p.row_dimensions[5].height = 20; p.row_dimensions[6].height = 34
    for cell in ('F6', 'H6', 'J6', 'L6'):
        p.conditional_formatting.add(cell, CellIsRule(operator='lessThan', formula=['0'], font=Font(name='Arial', bold=True, size=16, color=RED)))
        p.conditional_formatting.add(cell, CellIsRule(operator='greaterThan', formula=['0'], font=Font(name='Arial', bold=True, size=16, color=GREEN)))
    p['B8'] = 'Key insights'; p['B8'].font = F(bold=True, size=12, color=NAVY)
    for r in range(9, 21):
        p.merge_cells(f'C{r}:M{r}')
        p[f'B{r}'].font = F(size=8, bold=True, color='FFFFFF'); p[f'B{r}'].alignment = Alignment(horizontal='center', vertical='center')
        p[f'C{r}'].font = F(size=10, color='1B2430'); p[f'C{r}'].alignment = Alignment(vertical='center', wrap_text=True)
        p.row_dimensions[r].height = 30
    for word, col in (('Good', GREEN), ('Act', RED), ('Watch', 'B7791F'), ('Note', BLUE)):
        p.conditional_formatting.add('B9:B20', CellIsRule(operator='equal', formula=[f'"{word}"'], fill=PatternFill('solid', fgColor=col), font=Font(name='Arial', size=8, bold=True, color='FFFFFF')))

    def style(ch, title, h_cm, w_cm):
        ch.title = title; ch.height = h_cm; ch.width = w_cm; ch.legend.position = 'b'
        ch.roundedCorners = False
        if ch.legend is not None: ch.legend.overlay = False
        try: ch.x_axis.delete = False; ch.y_axis.delete = False
        except Exception: pass
    b = BarChart(); b.type = 'bar'; b.grouping = 'clustered'
    b.add_data(Reference(h, min_col=15, max_col=16, min_row=1, max_row=9991), titles_from_data=True)
    b.set_categories(Reference(h, min_col=1, min_row=2, max_row=9991))
    style(b, 'Your funds vs Nifty 50 (return a year)', 10, 15.5); b.y_axis.number_format = '0%'; b.x_axis.scaling.orientation = 'maxMin'
    b.series[0].graphicalProperties.solidFill = NAVY; b.series[1].graphicalProperties.solidFill = AMBER
    p.add_chart(b, 'B22')
    ln = LineChart()
    ln.add_data(Reference(g, min_col=2, max_col=4, min_row=1, max_row=9992), titles_from_data=True)
    ln.set_categories(Reference(g, min_col=1, min_row=2, max_row=9992))
    style(ln, 'Your portfolio vs the same money in Nifty 50', 10, 15.5); ln.y_axis.number_format = '#,##0'; ln.x_axis.number_format = 'mmm yy'
    for s, col, w in zip(ln.series, (NAVY, AMBER, '9AA5B1'), (28000, 22000, 15000)):
        s.graphicalProperties.line.solidFill = col; s.graphicalProperties.line.width = w; s.smooth = False
    ln.series[2].graphicalProperties.line.dashStyle = 'dash'
    p.add_chart(ln, 'H22')
    m = BarChart(); m.type = 'bar'
    m.add_data(Reference(a, min_col=4, min_row=1, max_row=9993), titles_from_data=True)
    m.set_categories(Reference(a, min_col=2, min_row=2, max_row=9993))
    style(m, 'Asset mix', 7, 15.5); m.legend = None; m.y_axis.number_format = '0%'; m.x_axis.scaling.orientation = 'maxMin'
    m.series[0].graphicalProperties.solidFill = NAVY
    p.add_chart(m, 'B43')
    p['H43'] = 'Built in your browser from your CAMS statement. Nothing was uploaded.'; p['H43'].font = F(size=8, italic=True, color=MUTED)

    buf = io.BytesIO(); wb.save(buf)
    return buf.getvalue()


if __name__ == '__main__':
    import sys
    open(sys.argv[1] if len(sys.argv) > 1 else 'portfolio_template.xlsx', 'wb').write(build_template())
