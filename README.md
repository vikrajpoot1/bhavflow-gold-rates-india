# India Gold & Silver Rates — Daily Dataset (Bhavflow)

Free daily dataset of **indicative** gold (24K, 22K, 18K) and silver (999) rates in India, in INR.
Published by [Bhavflow](https://bhavflow.com/) — updated daily from the live site.

- Gold: ₹ per 10 grams (24K, 22K, 18K)
- Silver: ₹ per kg (999 fine)
- Dates follow India Standard Time (IST)
- Published every day around 07:00 IST (01:30 UTC)
- Rates exclude 3% GST and jeweller making charges

## Files

| File | What it holds |
|---|---|
| `bhavflow-daily-rates.csv` | One row per calendar day since 25 Oct 2025 (2025-12-09 is missing) |
| `bhavflow-monthly-average-rates.csv` | Monthly averages with days counted |

Same data as JSON: https://bhavflow.com/open-data/bhavflow-daily-rates.json
Open data page: https://bhavflow.com/data/

### Columns (daily)

| Column | Meaning |
|---|---|
| `date` | ISO date (YYYY-MM-DD, IST) |
| `gold24_inr_per_10g` | 24K gold, ₹ per 10 g |
| `gold22_inr_per_10g` | 22K gold, ₹ per 10 g |
| `gold18_inr_per_10g` | 18K gold, ₹ per 10 g |
| `silver999_inr_per_kg` | Silver 999, ₹ per kg |
| `basis` | `recorded` = captured by Bhavflow that day; `backfilled` = reconstructed later from historical spot + INR data |

## Method (short)

International spot price (gold-api.com) × USD/INR (frankfurter.app), converted to India pricing with the current import duty (15% since 13 May 2026) and a small market premium. Full method: https://bhavflow.com/methodology/

Duty history: the import duty on gold has been 15% since 13 May 2026. Days before that date were priced with the earlier duty, so the series jumps at 13 May 2026 (24K went from ₹1,54,158 to ₹1,66,883 per 10 g that day). Compare across that date with care.

These are **indicative estimates**, not official or jeweller rates. Local city and jeweller prices differ.

## License

[CC BY 4.0](LICENSE). Free to use, share and adapt, including commercially, with credit.

## Cite this dataset

> Bhavflow (2026). *India Gold & Silver Rates — Daily Dataset*. https://bhavflow.com/data/

Or a simple link: `Source: <a href="https://bhavflow.com/">Bhavflow</a>`

See also `CITATION.cff`.
