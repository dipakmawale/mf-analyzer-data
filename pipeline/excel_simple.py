"""Builds the 'India MF Analyzer - Simple' workbook from the pipeline results."""
import math, datetime as dt
import numpy as np, pandas as pd
from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
from openpyxl.utils import get_column_letter as L
from openpyxl.worksheet.datavalidation import DataValidation
from openpyxl.chart import LineChart, BarChart, Reference
from openpyxl.chart.label import DataLabelList
from openpyxl.chart.marker import DataPoint
from openpyxl.formatting.rule import CellIsRule

def build_excel(ctx, out):
    M = ctx["M"].copy(); me = ctx["me"]; cme = ctx["cme"]; T = ctx["T"]
    CYC = ctx["cy_cols"]; CYL = ctx["cy_labels"]
    NAVY='0B1F3A'; AMBER='F5A623'; GREY='F4F6F9'; LINE='D9DEE7'; MUTED='6B7280'; GREEN='1E8E3E'; RED='C62828'
    F=lambda **k: Font(name='Arial',**k)
    def nz(v):
        if v is None or v is pd.NaT: return None
        if isinstance(v,(float,np.floating)):
            v=float(v); return None if math.isnan(v) or math.isinf(v) else v
        if isinstance(v,np.integer): return int(v)
        return v
    M['code']=M.index; M.index.name=None
    pord={'Direct':0,'Regular':1}
    M=M.sort_values(['fund_house','sid','plan','option','code'],key=lambda s: s.map(pord).fillna(2) if s.name=='plan' else (s.astype(str).str.upper() if s.name in('fund_house','sid','option') else s))
    M['plan_disp']=M['plan_name']
    d=M.duplicated(['sid','plan_disp'],keep=False); M.loc[d,'plan_disp']=M.loc[d,'plan_disp']+' ['+M.loc[d,'code'].astype(str)+']'
    wb=Workbook()
    # ---------- Data sheet (hidden)
    wd=wb.active; wd.title='Master_Data'
    cols=['code','sid','fund_house','scheme','plan_disp','plan','option','hsub','group','nav_T','proxy_code','proxy_name']
    P=['1M','3M','6M','1Y','3Y','5Y']
    for p in P: cols+=[p,f'{p}_cat_med',f'{p}_proxy',f'{p}_rank',f'{p}_n']
    for p in CYC: cols+=[p,f'{p}_cat_med']
    cols+=['vol','mdd','sharpe','roll_beat','gap3Y','3Y_q']
    wd.append(cols)
    for _,r in M.iterrows():
        row=[]
        for k in cols:
            v=nz(r[k])
            if k in('proxy_code',) and v is not None: v=int(v)
            if k.endswith(('_rank','_n','_q')) and v is not None: v=int(v)
            row.append(v)
        wd.append(row)
    NM=len(M)+1
    C={k:L(i+1) for i,k in enumerate(cols)}
    # first month index
    fi=[]
    for c in M['code']:
        s=me[c] if c in me.columns else None
        fi.append(int(np.argmax(s.notna().values))+1 if s is not None and s.notna().any() else 1)
    fcol=len(cols)+1; wd.cell(1,fcol,'firstidx'); C['firstidx']=L(fcol)
    for i,v in enumerate(fi,2): wd.cell(i,fcol,v)
    # ---------- NAV sheet (hidden)
    wn=wb.create_sheet('NAV_History'); months=list(me.index)
    wn.append(['code']+[m.date() for m in months])
    for c in M['code']:
        s=me[c] if c in me.columns else pd.Series(index=me.index,dtype=float)
        wn.append([int(c)]+[round(float(v),4) if pd.notna(v) else None for v in s.values])
    NN=len(M)+1; LC=L(len(months)+1)
    wc=wb.create_sheet('Cat'); wc.append(['group']+[m.date() for m in months])
    for g in sorted(cme.columns): wc.append([g]+[round(float(v),6) if pd.notna(v) else None for v in cme[g].values])
    NC=len(cme.columns)+1
    # ---------- Peers (top 10 per group by 3Y, else 1Y)
    wpe=wb.create_sheet('Peers'); wpe.append(['group','scheme','return','basis'])
    peer=M[M.is_growth & ~M.stale & ~M.segregated]
    for g,dg in sorted(peer.groupby('group'),key=lambda x:x[0]):
        key='3Y' if dg['3Y'].notna().sum()>=3 else '1Y'
        top=dg.dropna(subset=[key]).sort_values(key,ascending=False).head(10)
        for _,r in top.iterrows(): wpe.append([g,r.scheme[:45],float(r[key]),key])
    NP=wpe.max_row
    # ---------- Lists
    wl=wb.create_sheet('Lists')
    fh=sorted(M.fund_house.unique(),key=str.upper)
    for i,f in enumerate(fh,2): wl.cell(i,1,f)
    sch=M.groupby('sid').agg(fund_house=('fund_house','first'),scheme=('scheme','first')).reset_index()
    sch['disp']=sch['scheme']; dd=sch.duplicated(['fund_house','disp'],keep=False); sch.loc[dd,'disp']+=' ('+sch.loc[dd,'sid']+')'
    sch=sch.sort_values(['fund_house','disp'],key=lambda s:s.str.upper())
    mrow={};mcnt={}
    for i,s_ in enumerate(M['sid'],2): mrow.setdefault(s_,i); mcnt[s_]=mcnt.get(s_,0)+1
    for i,(_,r) in enumerate(sch.iterrows(),2):
        wl.cell(i,3,r.fund_house); wl.cell(i,4,r.disp); wl.cell(i,5,r.sid); wl.cell(i,6,mrow[r.sid]); wl.cell(i,7,mcnt[r.sid])
    NL=len(sch)+1
    # ---------- Calc (hidden helpers)
    k=wb.create_sheet('Calc')
    k['A1'],k['B1']='house start',f"=MATCH(Analyzer!$C$4,Lists!$C$2:$C${NL},0)"
    k['A2'],k['B2']='house count',f"=COUNTIF(Lists!$C$2:$C${NL},Analyzer!$C$4)"
    k['A3'],k['B3']='scheme row',f"=IFERROR(B1+MATCH(Analyzer!$C$5,OFFSET(Lists!$D$2,B1-1,0,B2,1),0)-1,B1)"
    k['A4'],k['B4']='master start',f"=INDEX(Lists!$F$2:$F${NL},B3)"
    k['A5'],k['B5']='plan count',f"=INDEX(Lists!$G$2:$G${NL},B3)"
    k['A6'],k['B6']='row',f"=IFERROR(B4+MATCH(Analyzer!$C$6,OFFSET(Master_Data!${C['plan_disp']}$1,B4-1,0,B5,1),0)-1,B4)"
    k['A7'],k['B7']='code',"=INDEX(Master_Data!$A:$A,B6)"
    k['A8'],k['B8']='nav row',f"=MATCH(B7,NAV_History!$A$1:$A${NN},0)"
    k['A9'],k['B9']='cat row',f"=IFERROR(MATCH(INDEX(Master_Data!${C['group']}:${C['group']},B6),Cat!$A$1:$A${NC},0),0)"
    k['A10'],k['B10']='proxy row',f"=IFERROR(MATCH(INDEX(Master_Data!${C['proxy_code']}:${C['proxy_code']},B6),NAV_History!$A$1:$A${NN},0),0)"
    k['A11'],k['B11']='first idx',f"=MAX(1,INDEX(Master_Data!${C['firstidx']}:${C['firstidx']},B6))"
    k['A12'],k['B12']='peer start',f"=IFERROR(MATCH(INDEX(Master_Data!${C['group']}:${C['group']},B6),Peers!$A$1:$A${NP},0),0)"
    k['A13'],k['B13']='proxy label','=IF(B10=0,"No index proxy","Index: "&SUBSTITUTE(SUBSTITUTE(INDEX(Master_Data!$'+C['proxy_name']+':$'+C['proxy_name']+',B6)," - Direct Plan",""),"- Direct Plan",""))'
    def V(key,row='Calc!$B$6'): return f"INDEX(Master_Data!${C[key]}:${C[key]},{row})"
    # monthly helper rows from 20
    k['A19'],k['B19'],k['C19'],k['D19'],k['E19'],k['F19']='Month','Fund','Category','=B13','Fund drawdown','Category drawdown'
    for i,m in enumerate(months):
        r=20+i; col=i+2
        k[f'A{r}']=m.date(); k[f'A{r}'].number_format='mmm-yy'
        nav=f"INDEX(NAV_History!$A$1:${LC}${NN},$B$8,{col})"; navb=f"INDEX(NAV_History!$A$1:${LC}${NN},$B$8,$B$11+1)"
        cat=f"INDEX(Cat!$A$1:${LC}${NC},$B$9,{col})"; catb=f"INDEX(Cat!$A$1:${LC}${NC},$B$9,$B$11+1)"
        px=f"INDEX(NAV_History!$A$1:${LC}${NN},$B$10,{col})"; pxb=f"INDEX(NAV_History!$A$1:${LC}${NN},$B$10,$B$11+1)"
        k[f'B{r}']=f"=IF({i+1}<$B$11,10000,IFERROR(IF({nav}=0,10000,10000*{nav}/{navb}),10000))"
        k[f'C{r}']=f"=IF(OR($B$9=0,{i+1}<$B$11),10000,IFERROR(10000*{cat}/{catb},10000))"
        k[f'D{r}']=f"=IF(OR($B$10=0,{i+1}<$B$11),10000,IFERROR(IF({px}=0,10000,10000*{px}/{pxb}),10000))"
        k[f'E{r}']=f"=B{r}/MAX($B$20:B{r})-1"; k[f'F{r}']=f"=C{r}/MAX($C$20:C{r})-1"
    LM=20+len(months)-1
    # trailing return helper
    k['H19'],k['I19'],k['J19'],k['K19']='Period','Fund','Category','Index'
    for i,(lab,p) in enumerate([('1M','1M'),('3M','3M'),('6M','6M'),('1Y','1Y'),('3Y*','3Y'),('5Y*','5Y')]):
        r=20+i; k[f'H{r}']=lab
        for c_,key in [('I',p),('J',f'{p}_cat_med'),('K',f'{p}_proxy')]:
            k[f'{c_}{r}']=f'=IF(ISNUMBER({V(key)}),{V(key)},0)'
    # calendar helper
    k['M19'],k['N19'],k['O19']='Year','Fund','Category'
    for i,(lab,p) in enumerate(zip(CYL,CYC)):
        r=20+i; k[f'M{r}']=lab
        k[f'N{r}']=f'=IF(ISNUMBER({V(p)}),{V(p)},0)'; k[f'O{r}']=f'=IF(ISNUMBER({V(p+"_cat_med")}),{V(p+"_cat_med")},0)'
    # peers helper (10 + this fund)
    k['Q19'],k['R19']='Fund','Return'
    for i in range(10):
        r=20+i
        k[f'Q{r}']=f'=IF($B$12=0,"",IF(INDEX(Peers!$A$1:$A${NP},$B$12+{i})=INDEX(Master_Data!${C["group"]}:${C["group"]},$B$6),INDEX(Peers!$B$1:$B${NP},$B$12+{i}),""))'
        k[f'R{r}']=f'=IF(Q{r}="",0,INDEX(Peers!$C$1:$C${NP},$B$12+{i}))'
    k['Q30']='► THIS FUND'
    k['R30']=f'=IFERROR(IF(INDEX(Peers!$D$1:$D${NP},MAX(1,$B$12))="3Y",IF(ISNUMBER({V("3Y")}),{V("3Y")},0),IF(ISNUMBER({V("1Y")}),{V("1Y")},0)),0)'
    k['T19']='Peer basis'; k['T20']=f'=IF($B$12=0,"1Y",INDEX(Peers!$D$1:$D${NP},$B$12))'
    for r in range(20,31):
        for c_ in 'IJKNOR': k[f'{c_}{r}'].number_format='0.0%'
    # ---------- Analyzer
    a=wb.create_sheet('Analyzer',0); a.sheet_view.showGridLines=False; a.sheet_view.zoomScale=90
    a.column_dimensions['A'].width=2
    for c in 'BCDEFGHIJKLM': a.column_dimensions[c].width=12.5
    a.column_dimensions['N'].width=2
    a['B2']='Mutual Fund Analyzer'; a['B2'].font=F(bold=True,size=20,color=NAVY)
    a['K2']=f'NAV data: {T:%d-%b-%Y}'; a['K2'].font=F(size=9,color=MUTED); a['K2'].alignment=Alignment(horizontal='right'); a.merge_cells('K2:M2')
    thin=Side(style='thin',color=LINE)
    inp=PatternFill('solid',fgColor='FFF4D6')
    dflt=(M[M.code==118955] if (M.code==118955).any() else M).iloc[0]; dsch=sch[sch.sid==dflt.sid].iloc[0]
    for r,lab,val in [(4,'Fund house',dflt.fund_house),(5,'Scheme',dsch.disp),(6,'Plan',dflt.plan_disp)]:
        a[f'B{r}']=lab; a[f'B{r}'].font=F(size=10,color=MUTED); a[f'B{r}'].alignment=Alignment(vertical='center')
        a.merge_cells(f'C{r}:M{r}'); a[f'C{r}']=val; a[f'C{r}'].font=F(size=11,bold=True,color=NAVY); a[f'C{r}'].fill=inp
        a[f'C{r}'].alignment=Alignment(vertical='center',indent=1)
        for c in 'CDEFGHIJKLM': a[f'{c}{r}'].border=Border(top=thin,bottom=thin,left=thin if c=='C' else None,right=thin if c=='M' else None)
        a.row_dimensions[r].height=22
    dv1=DataValidation(type='list',formula1=f"=Lists!$A$2:$A${len(fh)+1}"); dv2=DataValidation(type='list',formula1="=OFFSET(Lists!$D$2,Calc!$B$1-1,0,Calc!$B$2,1)")
    dv3=DataValidation(type='list',formula1=f"=OFFSET(Master_Data!${C['plan_disp']}$1,Calc!$B$4-1,0,Calc!$B$5,1)")
    for dv,c in [(dv1,'C4'),(dv2,'C5'),(dv3,'C6')]: a.add_data_validation(dv); dv.add(c)
    # KPI tiles: 2 rows x 6 tiles (2 cols each)
    tiles=[[('NAV (₹)',f'={V("nav_T")}','#,##0.00'),('1Y return',f'={V("1Y")}','0.0%;-0.0%'),('3Y CAGR',f'={V("3Y")}','0.0%;-0.0%'),('5Y CAGR',f'={V("5Y")}','0.0%;-0.0%'),
            ('3Y rank',f'=IF(ISNUMBER({V("3Y_rank")}),{V("3Y_rank")}&" / "&{V("3Y_n")},IF(ISNUMBER({V("1Y_rank")}),{V("1Y_rank")}&" / "&{V("1Y_n")}&" (1Y)","–"))',None),('Sharpe',f'={V("sharpe")}','0.00')],
           [('Category',f'={V("hsub")}',None),('Volatility',f'={V("vol")}','0.0%'),('Max drawdown',f'={V("mdd")}','0.0%;-0.0%'),('Beats category*',f'={V("roll_beat")}','0%'),
            ('Direct vs Regular',f'={V("gap3Y")}','+0.00%;-0.00%'),('Plan',f'={V("plan")}&" · "&{V("option")}',None)]]
    tf=PatternFill('solid',fgColor=GREY)
    for ri,row in enumerate(tiles):
        lr=8+ri*3; vr=lr+1
        for ti,(lab,fm,fmt) in enumerate(row):
            c1=L(2+ti*2); c2=L(3+ti*2)
            a.merge_cells(f'{c1}{lr}:{c2}{lr}'); a.merge_cells(f'{c1}{vr}:{c2}{vr}')
            a[f'{c1}{lr}']=lab; a[f'{c1}{lr}'].font=F(size=9,color=MUTED); a[f'{c1}{lr}'].alignment=Alignment(horizontal='center',vertical='bottom')
            txt_tile = lab in ('Category','Plan')
            a[f'{c1}{vr}']=f'=IF({fm[1:]}="","–",{fm[1:]})' if not fmt else f'=IFERROR(IF(ISNUMBER({fm[1:]}),{fm[1:]},"–"),"–")'
            a[f'{c1}{vr}'].font=F(size=10 if txt_tile else 16,bold=True,color=NAVY); a[f'{c1}{vr}'].alignment=Alignment(horizontal='center',vertical='center',wrap_text=True,shrink_to_fit=txt_tile)
            if fmt: a[f'{c1}{vr}'].number_format=fmt
            for c in (c1,c2):
                for rr in (lr,vr): a[f'{c}{rr}'].fill=tf
            a.row_dimensions[lr].height=18; a.row_dimensions[vr].height=30
        for c in 'BCDEFGHIJKLM': a[f'{c}{lr+2}'].fill=PatternFill(fill_type=None)
    # colour returns tiles
    for cell in ['D9','F9','H9','F12']:
        a.conditional_formatting.add(cell,CellIsRule(operator='lessThan',formula=['0'],font=Font(name='Arial',bold=True,size=16,color=RED)))
    for cell in ['D9','F9','H9']:
        a.conditional_formatting.add(cell,CellIsRule(operator='greaterThan',formula=['0'],font=Font(name='Arial',bold=True,size=16,color=GREEN)))
    # returns table
    hdr=PatternFill('solid',fgColor=NAVY)
    r0=15
    for j,h in enumerate(['Period','Fund','Category','Index','Rank','Quartile']):
        c=a.cell(r0,2+j,h); c.font=F(bold=True,size=9,color='FFFFFF'); c.fill=hdr; c.alignment=Alignment(horizontal='center')
    for i,(lab,p) in enumerate([('1 month','1M'),('3 months','3M'),('6 months','6M'),('1 year','1Y'),('3 years*','3Y'),('5 years*','5Y')]):
        r=r0+1+i; a[f'B{r}']=lab
        a[f'C{r}']=f'=IF(ISNUMBER({V(p)}),{V(p)},"–")'
        a[f'D{r}']=f'=IF(ISNUMBER({V(p+"_cat_med")}),{V(p+"_cat_med")},"–")'
        a[f'E{r}']=f'=IF(ISNUMBER({V(p+"_proxy")}),{V(p+"_proxy")},"–")'
        a[f'F{r}']=f'=IF(ISNUMBER({V(p+"_rank")}),{V(p+"_rank")}&" / "&{V(p+"_n")},"–")'
        a[f'G{r}']=f'=IF(ISNUMBER({V(p+"_rank")}),IF({V(p+"_n")}>=4,"Q"&ROUNDUP(4*{V(p+"_rank")}/{V(p+"_n")},0),"–"),"–")'
        for c in 'BCDEFG':
            a[f'{c}{r}'].font=F(size=10,bold=(c=='C')); a[f'{c}{r}'].border=Border(bottom=thin)
            if c!='B': a[f'{c}{r}'].alignment=Alignment(horizontal='center')
        for c in 'CDE': a[f'{c}{r}'].number_format='0.0%;-0.0%'
    rng=f'C{r0+1}:E{r0+6}'
    a.conditional_formatting.add(rng,CellIsRule(operator='lessThan',formula=['0'],font=Font(name='Arial',color=RED)))
    qr=f'G{r0+1}:G{r0+6}'
    a.conditional_formatting.add(qr,CellIsRule(operator='equal',formula=['"Q1"'],fill=PatternFill('solid',fgColor='D7F0DD'),font=Font(name='Arial',bold=True,color=GREEN)))
    a.conditional_formatting.add(qr,CellIsRule(operator='equal',formula=['"Q4"'],fill=PatternFill('solid',fgColor='FBE0E0'),font=Font(name='Arial',bold=True,color=RED)))
    a[f'B{r0+7}']='* annualised   Index = matching index fund   Beats category = share of rolling 1Y periods above category median'; a[f'B{r0+7}'].font=F(size=8,color=MUTED)
    # charts
    def style_line(ch):
        ch.roundedCorners=False; ch.legend.position='b'; ch.legend.overlay=False
        ch.x_axis.delete=False; ch.y_axis.delete=False; ch.plotVisOnly=False
        ch.y_axis.majorGridlines.spPr=None
    def low(ch):
        ch.x_axis.tickLblPos='low'
    def ttl(ch,t):
        ch.title=t; ch.title.overlay=False
    cols3=[NAVY,AMBER,'9AA5B1']
    # 1 trailing returns bar (right of table)
    b1=BarChart(); b1.type='col'; ttl(b1,'Trailing returns'); b1.height=7.2; b1.width=13.8
    b1.add_data(Reference(k,min_col=9,max_col=11,min_row=19,max_row=25),titles_from_data=True); b1.set_categories(Reference(k,min_col=8,min_row=20,max_row=25))
    b1.y_axis.number_format='0%'; style_line(b1); b1.gapWidth=60
    for s,cl in zip(b1.series,cols3): s.graphicalProperties.solidFill=cl; s.graphicalProperties.line.solidFill=cl
    low(b1); a.add_chart(b1,'H14')
    # 2 growth line full width
    g=LineChart(); ttl(g,'Growth of ₹10,000'); g.height=8.5; g.width=29
    g.add_data(Reference(k,min_col=2,max_col=4,min_row=19,max_row=LM),titles_from_data=True); g.set_categories(Reference(k,min_col=1,min_row=20,max_row=LM))
    g.y_axis.number_format='#,##0'; g.x_axis.number_format='mmm-yy'; style_line(g)
    for s,cl,wdt in zip(g.series,cols3,[28000,22000,16000]):
        s.graphicalProperties.line.solidFill=cl; s.graphicalProperties.line.width=wdt; s.smooth=False
    g.series[2].graphicalProperties.line.dashStyle='dash'
    low(g); a.add_chart(g,'B30')
    # 3 calendar years
    b2=BarChart(); b2.type='col'; ttl(b2,'Calendar-year returns'); b2.height=7.5; b2.width=14.3
    b2.add_data(Reference(k,min_col=14,max_col=15,min_row=19,max_row=24),titles_from_data=True); b2.set_categories(Reference(k,min_col=13,min_row=20,max_row=24))
    b2.y_axis.number_format='0%'; style_line(b2); b2.gapWidth=60
    for s,cl in zip(b2.series,cols3): s.graphicalProperties.solidFill=cl; s.graphicalProperties.line.solidFill=cl
    low(b2); a.add_chart(b2,'B48')
    # 4 drawdown
    dd=LineChart(); ttl(dd,'Drawdown from peak'); dd.height=7.5; dd.width=14.3
    dd.add_data(Reference(k,min_col=5,max_col=6,min_row=19,max_row=LM),titles_from_data=True); dd.set_categories(Reference(k,min_col=1,min_row=20,max_row=LM))
    dd.y_axis.number_format='0%'; dd.x_axis.number_format='mmm-yy'; style_line(dd)
    for s,cl in zip(dd.series,cols3): s.graphicalProperties.line.solidFill=cl; s.smooth=False
    dd.series[0].graphicalProperties.line.width=22000
    low(dd); a.add_chart(dd,'H48')
    # 5 peers horizontal bar
    pb=BarChart(); pb.type='bar'; ttl(pb,'Category leaders vs this fund'); pb.height=10; pb.width=29
    pb.add_data(Reference(k,min_col=18,min_row=19,max_row=30),titles_from_data=True); pb.set_categories(Reference(k,min_col=17,min_row=20,max_row=30))
    pb.y_axis.number_format='0%'; style_line(pb); pb.legend=None; pb.gapWidth=40
    pb.x_axis.scaling.orientation='maxMin'
    pb.series[0].graphicalProperties.solidFill=NAVY
    dp=DataPoint(idx=10); dp.graphicalProperties.solidFill=AMBER; pb.series[0].dPt.append(dp)
    pb.dataLabels=DataLabelList(); pb.dataLabels.showVal=True; pb.dataLabels.showSerName=False; pb.dataLabels.showCatName=False; pb.dataLabels.showLegendKey=False; pb.dataLabels.numFmt='0.0%'; pb.dataLabels.position='outEnd'
    pb.x_axis.tickLblSkip=1
    a.add_chart(pb,'B64')
    a['B85']='=IF(Calc!$T$20="3Y","Leaders ranked by 3-year CAGR (same category and plan type, Growth options)","Leaders ranked by 1-year return (same category and plan type, Growth options)")'
    a['B85'].font=F(size=8,color=MUTED)
    a.freeze_panes='A7'
    for n in ['Cat','Peers','Lists','Calc']: wb[n].sheet_state='hidden'
    # ---- make Master Data readable
    LBL={'code':'AMFI Code','sid':'Scheme ID','fund_house':'Fund House','scheme':'Scheme','plan_disp':'Plan / Option','plan':'Plan','option':'Option','hsub':'Category','group':'Peer Group','nav_T':f'NAV (₹) {T:%d-%b-%Y}','proxy_code':'Index Fund Code','proxy_name':'Index Fund (benchmark)',
     'vol':'Volatility','mdd':'Max Drawdown','sharpe':'Sharpe','roll_beat':'Beats Category (rolling 1Y)','gap3Y':'Direct vs Regular 3Y','3Y_q':'3Y Quartile','firstidx':'(helper)'}
    for p in P: LBL.update({p:f'Return {p}',f'{p}_cat_med':f'{p} Category',f'{p}_proxy':f'{p} Index',f'{p}_rank':f'{p} Rank',f'{p}_n':f'{p} Peers'})
    for p,l in zip(CYC,CYL): LBL.update({p:f'{l} Return',f'{p}_cat_med':f'{l} Category'})
    HF2=PatternFill('solid',fgColor=NAVY)
    allcols=cols+['firstidx']
    for j,key in enumerate(allcols,1):
        c=wd.cell(1,j); c.value=LBL.get(key,key); c.font=F(bold=True,size=9,color='FFFFFF'); c.fill=HF2; c.alignment=Alignment(wrap_text=True,vertical='center')
        fmt=None
        if key in P or key.endswith(('_cat_med','_proxy')) or key in CYC or key in ('vol','mdd','gap3Y'): fmt='0.0%'
        elif key=='roll_beat': fmt='0%'
        elif key=='sharpe': fmt='0.00'
        elif key=='nav_T': fmt='#,##0.00'
        if fmt:
            for rr in range(2,NM+1): wd.cell(rr,j).number_format=fmt
        wd.column_dimensions[L(j)].width={'fund_house':26,'scheme':40,'plan_disp':55,'hsub':26,'group':38,'proxy_name':42}.get(key,10)
    wd.row_dimensions[1].height=36; wd.freeze_panes='F2'; wd.auto_filter.ref=f"A1:{L(len(allcols))}{NM}"
    for key in ('sid','group','proxy_code','firstidx'): wd.column_dimensions[C[key]].hidden=True
    for row in wd.iter_rows(min_row=2,max_row=NM):
        for c in row: c.font=F(size=9)
    wn['A1'].value='AMFI Code'
    for c in wn[1]: c.font=F(bold=True,size=9,color='FFFFFF'); c.fill=HF2
    for cc in range(2,len(months)+2): wn.cell(1,cc).number_format='mmm-yy'; wn.column_dimensions[L(cc)].width=9
    wn.freeze_panes='B2'
    wd.sheet_properties.tabColor=AMBER; wn.sheet_properties.tabColor=AMBER
    a.sheet_properties.tabColor=NAVY

    wb.calculation.fullCalcOnLoad = True
    wb.save(out)
