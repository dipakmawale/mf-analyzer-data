# Mutual Fund Analyzer: data

This repository updates itself every night. It needs no daily attention.

- **Analyzer (always current):** https://dipakmawale.github.io/mf-analyzer-data/
- **Excel workbook (latest):** https://dipakmawale.github.io/mf-analyzer-data/India-MF-Analyzer-Simple.xlsx
- **Shareable HTML file (latest):** https://dipakmawale.github.io/mf-analyzer-data/Mutual-Fund-Analyzer.html

## What runs, and when

`.github/workflows/daily-update.yml` runs every night. cron-job.org starts it at 00:15 and 06:00 India time, and GitHub's own schedule acts as a backup. Each run:

1. Downloads any missing daily NAV files from AMFI. If AMFI can't be reached, it uses the public archive at github.com/captn3m0/historical-mf-data instead. New files are saved in `history/`.
2. Recalculates returns (1M to 5Y), category medians, ranks and quartiles, index-fund benchmarks, volatility, max drawdown, Sharpe ratio and rolling consistency for every plan (`pipeline/mfpipe.py`).
3. Publishes the analyzer page, `data/latest.json`, `data/manifest.json` and the Excel workbook to the site above.

Any copy of the HTML file, wherever it was shared, reads `data/manifest.json` when it opens. If the site has newer data, the copy downloads it. Its **Download Excel** button fetches the latest workbook from the site.

## Explore funds

Ranks funds within a category by any period's return (1M to 5Y), steadiness, volatility, worst fall or Sharpe ratio, for the chosen plan and option, and lists funds launched in the last 7, 30 or 90 days and new fund offers open today. A question box turns plain questions ("top 10 flexi cap by 5 years", "new funds this month") into these filters inside the page. Open offers come from AMFI's scheme list, which the nightly run downloads; the few schemes with a recent or open offer are saved in `history/nfo_schemes.json` as a fallback. Code: `pipeline/explore.js`.

## Portfolio Check

The page has three views, switched at the top: **Fund Analyzer**, **Explore funds** and **Portfolio Check**. Portfolio Check reads a CAMS or KFintech CAS PDF (Summary or Detailed, with or without a password, including Microsoft "Print to PDF" copies). It shows value, invested and gain, a short summary, and a Returns table from 1 month to 5 years for today's mix, the same mix of category averages, the Nifty 50 and each fund, all as CAGR. Clicking a fund opens a comparison with the top 5 funds of its category (ranked by 1 year by default, or any other period), with the fund's rank in every period. It can download the same view as a one-sheet Excel file.

The statement is read only inside the browser. Nothing is uploaded, saved or sent anywhere. Statements that contain only pictures of the pages are read with text recognition, whose files the page fetches from `ocr/` on this site. The ISIN columns in the data match holdings to funds. Code: `pipeline/check.js`; the Excel layout uses the small template in `pipeline/excel_explore.py`.

An earlier My Portfolio tab, removed on 16 Dec 2026, is kept on the branch `archive/my-portfolio-v1`.

## If something stops

- **A red X on the Actions tab:** usually AMFI and the archive were both down. The next scheduled run catches up on its own.
- **An email from GitHub saying the scheduled workflow was disabled:** open the **Actions** tab, click **Daily update**, then click **Enable workflow**.
- **To run it immediately:** Actions → Daily update → Run workflow.

Data: AMFI daily NAV reports. The analysis describes past performance and is not investment advice.
