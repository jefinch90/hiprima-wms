# Campaign Live v2 selector — regression tests
Pure, read-only selector in `app/sales-analytics/dashboard/adsLiveV2Selector.ts`.
Input is existing authenticated `LiveReport` v1, no new RPC.
Call `selectCampaignLiveV2(report, selectedHour, Date.now())`. Pass null to select latest.
The selector has no side effects. Its returned values populate `CampaignLiveV2` and
do not change any ad or budget. Keep H+1 V1 behavior until its UI supports
the reduction proposal and verified normal H-1 budget fields.

Run from the web directory after installing existing dependencies:
```sh
TESTOUT=$(mktemp -d)
./node_modules/.bin/tsc --target ES2022 --module commonjs --moduleResolution node --strict --skipLibCheck --outDir "$TESTOUT" app/sales-analytics/dashboard/adsLiveV2Selector.ts
ADS_V2_TEST_BUILD="$TESTOUT" node tests/adsLiveV2Selector.test.cjs
```

Test data is entirely synthetic. The tests cover exact ratios, null/zero, valid
intervals, source revisions, protection against unknown controls and missing stock/margin,
pacing, step limits, projections, comparison, marker timing, wallet, partial risk,
historical selection and H+1. No credentials or actual seller data are included.
