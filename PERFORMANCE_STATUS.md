# Backend performance status

## Baseline and API contracts

The Backend checkout started clean on `main` at `8485f85`, matching its local `origin/main` ref. This checkpoint covers backend code and local test infrastructure.

- `GET /api/v1/catalog/products` returns `items`, `total`, `page` and the optional search `suggestion`. Existing visibility, offer, category, price, availability and sort rules determine both the page and its total.
- `GET /api/v1/catalog/products/:id` returns the existing product projection, variant and pack stock, price and generation state. Guest browsing, hidden-price behavior and product-not-found responses are enforced as before.
- `GET /api/v1/admin/products` requires a staff session. It returns `items` and `total`, with the existing restricted cashier projection and stock calculations. SKU and barcode endpoints use their existing exact-match behavior.
- Shopping requests, POS sales, payments and refunds use their existing authorization, live database validation, stock movement rules and transactions. Socket.IO event names and payloads are part of the compatibility baseline.

## Baseline findings

- Public catalogue pages materialize all sellable batches for every matching product before calculating the page and total.
- Public catalogue listing and detail read the store settings separately for browsing policy and unit pricing.
- Staff availability runs two copies of the product-to-stock join before enriching the selected page.

## Progress

- Catalogue now probes for a single sellable batch when stock filtering or sorting is needed. It loads detailed variant and pack stock for the returned page.
- The first public stock-priority page stops checking eligible products when the page fills. Ranked search scores candidates first and checks stock in bounded groups of matches.
- Public and staff availability calculate page IDs and totals using bounded batch groups. The existing staff projection and page-level stock enrichment are applied to the selected IDs.
- Catalogue and video routes reuse the request's settings for both visibility and unit pricing. SIA also passes the unit policy it has already read.
- Concurrent category reads share one in-flight query. Category writes detach the prior read after commit. Settled results are discarded.
- GridFS streams the existing image bytes after one application metadata lookup for each candidate path.
- The first stress fixture confirmed full stock joins of 19,200 examined batch documents per public page and 38,400 per staff availability request, before page stock enrichment.
- The five warm HTTP endpoints returned the same canonical JSON on the 1,200-product baseline and updated backend. The first catalogue page improved from 398.96 ms to 52.98 ms P50. The detailed latency, load and database measurements are in [PERFORMANCE_REPORT.md](PERFORMANCE_REPORT.md).
- The 21 unit tests and final 20 integration/monitor tests passed. The integration run includes the new category coalescing, visibility and pack stock regression.
- A fresh React/Vite production build passed in an isolated output directory. Chrome rendered the storefront fixture, opened the product-detail API and found the product in signed-in POS search.
- The tablet typeface, multi-unit accordion and Add Product close-button browser assertions failed at the same points on baseline and updated backends with the same React build.
- The optional stock-index migration passed dry-run and repeat-apply checks against an isolated replica set. Its index definition is outside startup.

## Next step

Review the diff and reproduce the stock index plan on staging before deciding whether to install that index. Update the existing browser selectors in a separately scoped frontend task. When the Next.js migration is ready, profile its actual route and product-fetch waterfalls on the same API.
