# Mutual Fund Analyzer: data

This repository updates itself every night. It needs no daily attention.

- **Analyzer (always current):** https://dipakmawale.github.io/mf-analyzer-data/
- **Excel workbook (latest):** https://dipakmawale.github.io/mf-analyzer-data/India-MF-Analyzer-Simple.xlsx
- **Shareable HTML file (latest):** https://dipakmawale.github.io/mf-analyzer-data/Mutual-Fund-Analyzer.html

## What runs, and when

`.github/workflows/daily-update.yml` runs at 23:17 and 07:47 India time. Each run:

1. Downloads any missing daily NAV files from AMFI. If AMFI can't be reached, it uses the public archive at github.com/captn3m0/historical-mf-data instead. New files are saved in `history/`.
2. Recalculates returns (1M to 5Y), category medians, ranks and quartiles, index-fund benchmarks, volatility, max drawdown, Sharpe ratio and rolling consistency for every plan (`pipeline/mfpipe.py`).
3. Publishes the analyzer page, `data/latest.json`, `data/manifest.json` and the Excel workbook to the site above.

Any copy of the HTML file, wherever it was shared, reads `data/manifest.json` when it opens. If the site has newer data, the copy downloads it. Its **Download Excel** button fetches the latest workbook from the site.

## If something stops

- **A red X on the Actions tab:** usually AMFI and the archive were both down. The next scheduled run catches up on its own.
- **An email from GitHub saying the scheduled workflow was disabled:** open the **Actions** tab, click **Daily update**, then click **Enable workflow**.
- **To run it immediately:** Actions → Daily update → Run workflow.

Data: AMFI daily NAV reports. The analysis describes past performance and is not investment advice.
