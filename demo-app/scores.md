# Club Fees scores

One line per measured run. Score with `node demo-app/score.mjs <run folder>`, then check the catches and false alarms by hand.

| Date | Plugin | Model | Caught | False alarms | Notes |
|---|---|---|---|---|---|
| 2026-12-02 | 0.4.0 | Sonnet 4.6, high effort | 7 of 11 | 0 | Missed case-sensitive search (B3), decimals dropped (B5, never tried), stale list balance after payment (B8, never checked), and no empty-search message (B9: seen, but written off as "minor UX" because the plan's expectation was copied from the buggy app). Formatting bug reported three times. 21 tests kept, all stable after two locator fixes. Led to 0.5.0: expectations from criteria not current behaviour, never write off a noticed problem, checklist for search case, decimals and effects everywhere, duplicateOf, failing requests named, several roles in one test. |
| 2026-12-02 | 0.5.0 | Sonnet 4.6, high effort | 11 of 11 (12 of 12 with B12) | 0 | Every fix from the first run worked: case and partial search, decimals, the list after a payment, the empty-search message, the failing request named, the viewer's delete tried. Repeats marked duplicateOf. Also found a page-past-the-end bug the demo app had in both versions; it's now fixed in the clean version and kept as B12. Plus four reasonable "also noticed" findings (no success messages, invoice number not searchable, a vague error, no audit details), none counted as false alarms. About 25 minutes. |
