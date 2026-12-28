# Mutual Fund Analyzer: data

This repository updates itself every night. It needs no daily attention.

- **Analyzer (always current):** https://dipakmawale.github.io/mf-analyzer-data/
- **Excel workbook (latest):** https://dipakmawale.github.io/mf-analyzer-data/India-MF-Analyzer-Simple.xlsx
- **Shareable HTML file (latest):** https://dipakmawale.github.io/mf-analyzer-data/Mutual-Fund-Analyzer.html

## What runs, and when

`.github/workflows/daily-update.yml` runs every night. cron-job.org starts it at 00:15 and 06:00 India time, and GitHub's own schedule acts as a backup. Each run:

1. Downloads any missing daily NAV files from AMFI. If AMFI can't be reached, it uses the public archive at github.com/captn3m0/historical-mf-data instead. New files are saved in `history/`.
2. Recalculates returns (1M to 5Y), category medians, ranks and quartiles, index-fund benchmarks, volatility, max drawdown, Sharpe ratio and rolling consistency for every plan (`pipeline/mfpipe.py`).
3. Reads fund size and fund managers (below) and adds them to the data.
4. Publishes the analyzer page, `data/latest.json`, `data/manifest.json` and the Excel workbook to the site above.

Any copy of the HTML file, wherever it was shared, reads `data/manifest.json` when it opens. If the site has newer data, the copy downloads it. Its **Download Excel** button fetches the latest workbook from the site.

## Fund size and fund managers

- **Fund Size (Corpus):** AMFI's quarterly average assets (AAUM) of every plan, added up for each scheme. The last 21 quarters are kept in `history/aaum/` (one small file per quarter); a new quarter is fetched once AMFI publishes it, about 10 days after the quarter ends. Code: `pipeline/fundsize.py`. The "returns vs new money" split is an estimate: each quarter's growth in assets minus what the fund's own NAV change explains.
- **Fund managers:** read once a week from the Scheme Summary Document each fund house files with AMFI (`portal.amfiindia.com/spages/SSD_<id>.xml`): names, primary or co-manager, and the date each started. Only the parsed result is stored, in `history/managers/current.json`; `history/managers/changes.json` records any change in a scheme's managers from Dec 2026 onwards. The document ids come from AMFI's scheme lists, with the public list at github.com/captn3m0/india-mutual-funds-info as a fallback. Code: `pipeline/managers.py`. Some filings lag behind the fund house's monthly factsheet, so a very recent change can show a few weeks late.
- "Tenure" and the "new manager" marks use the longest-serving manager of the fund's main assets, so a new lead joining a long-serving co-manager is not shown as a new team.

## Risk measures, history and rating

- **Month-end prices for 10 years** are kept in `history/` (the exact last trading day of each month; when a month ends on a holiday that few funds priced, the trading day before is kept too).
- **Risk measures** (Fund Analyzer, Portfolio Check) use monthly returns over the 3 years to the last month-end: standard deviation, Sharpe and Sortino (against SBI's 46–179 day deposit rate, about 5.5%; Sortino uses the months below it), and beta, R-squared and alpha against the index. Category figures are the average of the category and plan. Code: `pipeline/riskhist.py`.
- **Index:** for equity categories, the category's total-return index, as Value Research does (Nifty 500 TRI for flexi cap and ELSS, Nifty Midcap 150 for mid caps, ...: the NSE twins of the BSE indices it uses), downloaded nightly from niftyindices.com into `history/indices/` (`pipeline/indices.py`). Where that isn't available: an index fund or ETF tracking the fund's own benchmark, else the category's index fund.
- **History:** calendar-year returns for the last 9 years and this year so far, with the fund's rank and quartile in its category and plan, the category's middle fund, the index, and the corpus (October–December average).
- **Rating:** our own, from AMFI data, by the method Value Research publishes: for 3 and 5 years, a return score (average monthly return above the deposit rate, against the category average) minus a risk score (average monthly shortfall below it, against the category average); 5 years weigh 60%, 3 years 40%; ranked within the category and plan (top 10% five stars, next 22.5% four, middle 35% three, next 22.5% two, bottom 10% one). Equity (not sector or theme) and hybrid categories with at least 10 funds. Checked against 52 of Value Research's published yearly ratings for six funds: 43 the same, all within one star. Month-end prices go back 15 years so early years have 5-year scores.

## New funds (master Excel)

The master Excel's **New_Funds** sheet lists new fund offers open on the day and funds launched in the last 90 days (one row per scheme, with its plans counted). Open offers come from AMFI's scheme list, which the nightly run downloads; the few schemes with a recent or open offer are saved in `history/nfo_schemes.json` as a fallback. An Explore funds tab that showed these lists and ranked funds within a category was removed in v4.7 (27 Dec 2026); its last version is commit `8215cc4` (v4.6).

## Portfolio Check

The page has two views, switched at the top: **Fund Analyzer** and **Portfolio Check**. Portfolio Check reads a CAMS or KFintech CAS PDF (Summary or Detailed, with or without a password, including Microsoft "Print to PDF" copies). It shows value, invested and gain, a short summary, and a Returns table from 1 month to 5 years for today's mix, the same mix of category averages, the Nifty 50 and each fund, all as CAGR. Clicking a fund opens a comparison with the top 5 funds of its category (ranked by 1 year by default, or any other period), with the fund's rank in every period. It can download the same view, and a report for every fund, as a PDF.

The statement is read only inside the browser and nothing is uploaded. Since v4.8 the holdings read from the last statement are kept in that browser (IndexedDB), so the page opens with them next time, valued at the latest NAVs; **Remove statement** deletes them. The PDF and its password are never kept. Statements that contain only pictures of the pages are read with text recognition, whose files the page fetches from `ocr/` on this site. The ISIN columns in the data match holdings to funds. Code: `pipeline/check.js`; the PDF reports: `pipeline/report.js`.

An earlier My Portfolio tab, removed on 16 Dec 2026, is kept on the branch `archive/my-portfolio-v1`.

## If something stops

- **A red X on the Actions tab:** usually AMFI and the archive were both down. The next scheduled run catches up on its own.
- **An email from GitHub saying the scheduled workflow was disabled:** open the **Actions** tab, click **Daily update**, then click **Enable workflow**.
- **To run it immediately:** Actions → Daily update → Run workflow.

Data: AMFI daily NAV reports. The analysis describes past performance and is not investment advice.


## Earlier lead managers (v4.3)

AMFI's scheme summary documents name only today's managers. Earlier lead managers come from a one-off read of the
fund houses' own monthly factsheets (one per fund house per year-end, 2016-2025), kept as text on the `factsheet-data`
branch (never merged). `pipeline/pastmgr.py` finds manager names on each scheme's page; `probe/mgr/tools/build_past.py`
turns them into a lead-manager chain per scheme, saved in `history/managers/past.json`. The nightly run joins that chain
to today's lead from AMFI, so later changes extend it. A year-end with no factsheet shows a dash rather than a guess.
