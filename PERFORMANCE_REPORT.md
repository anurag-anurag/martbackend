# Surya General Store backend performance report

## Scope and baseline

The Backend checkout was clean on `main` at `8485f85` before work began. The archived commit provided the baseline. All implementation and documentation changes are under `Backend/`. `Frontend/`, `Frontend-Next/`, root `Shared/`, environment files, deployment configuration and Git history were untouched. The active Next.js migration was excluded from inspection.

Measurements use a loopback MongoDB 7.0.24 replica set, Node.js 22 and the same deterministic fixture of 1,200 products, 9,600 inventory batches and eight categories. There are 12 measured warm HTTP calls per endpoint after warmup. Server timing spans request arrival through response completion. The HTTP figures also include loopback transport and receipt of the response body. The results describe this fixture and machine.

## Files modified

- HTTP and catalogue entry points include `src/app.js`, `src/controllers/products.js`, `src/middlewares/experience.js` and `src/routes/product-video.js`.
- Data services include `src/services/catalogue-view.js`, `src/services/categories.js`, `src/services/experience.js`, `src/services/media-storage.js`, `src/services/products.js`, `src/services/sia-assistant.js` and `src/services/sia-video.js`.
- Local verification includes `tests/integration.test.js`, `scripts/benchmark-catalogue.js` and `scripts/review-stock-index.js`.
- Documentation includes `PERFORMANCE_STATUS.md` and `PERFORMANCE_REPORT.md`.

## Measured warm API latency

- `GET /api/v1/catalog/products?limit=24`. HTTP P50 **398.96 → 52.98 ms** (86.7% lower). P95 **565.98 → 147.42 ms**. Server P50/P95 396.38/563.23 → 51.63/145.54 ms. JSON **36,942 bytes** before and after.
- `GET /api/v1/catalog/products?limit=24&availability=in`. HTTP P50 **367 → 172.34 ms** (53.0% lower). P95 **500.33 → 218.21 ms**. Server P50/P95 366.04/499.1 → 171.26/216.81 ms. JSON **36,942 bytes** before and after.
- `GET /api/v1/catalog/products?limit=24&q=Jasmine%20Herbal&sort=name`. HTTP P50 **557.75 → 179.76 ms** (67.8% lower). P95 **712.67 → 337.02 ms**. Server P50/P95 555.58/710.59 → 177.1/334.47 ms. JSON **37,620 bytes** before and after.
- `GET /api/v1/catalog/products/:id`. HTTP P50 **20.35 → 8.59 ms** (57.8% lower). P95 **25.35 → 10.85 ms**. Server P50/P95 18.24/23.17 → 7.87/10.05 ms. JSON **1,532 bytes** before and after.
- `GET /api/v1/admin/products?limit=24&availability=in`. HTTP P50 **349.12 → 100.41 ms** (71.2% lower). P95 **446.65 → 153.9 ms**. Server P50/P95 348.05/444.85 → 99.23/152.22 ms. JSON **29,513 bytes** before and after.

The five responses returned identical canonical JSON digests across the baseline and updated code, including page order, prices, variant data, totals and response field types. Public and staff payload sizes were preserved. Offline gzip reduced the 36,942-byte catalogue example to about 2.2 KB. Compression was evaluated offline. The release adds no origin compression middleware.

## Database work

- The first stock-priority page sorts and counts matching products, then probes stock until the requested page fills. MongoDB probed 36 products to collect 24 in-stock items. It examined **9,600 → 312** inventory batch documents including the returned page's full batch lookup. The fixture used the existing `product_1_variant_1_expiresAt_1_createdAt_1` index.
- Ranked search keeps English/Hindi, SKU, barcode, keyword and fuzzy scoring. The product scan still examines 1,200 rows because exact totals and fuzzy matching require evaluation. The inventory work fell from **9,792 → 704** documents, including late enrichment of the 24 displayed products.
- Availability-filtered catalogue and staff lists group sellable batches in bounded sets of 256 product IDs. This replaces per-product eligibility joins in those routes. Staff availability examined **19,200 → 9,600** eligibility batch documents, plus the existing page stock enrichment. The public in-stock plan examined 21,744 batch documents in the sampled explains because one group chose a broader plan. It completed the benchmark faster while issuing more small MongoDB commands. Verify planner behavior and Atlas round-trip cost on representative staging data before tuning batch size.
- Public listing and detail now make one store-settings read per request instead of two. The same policy is passed to product videos and SIA catalogue calls. Ordinary staff listing runs its independent page and count reads concurrently. Session, role and write validation stay in their existing paths.
- The 70,824-byte GridFS WebP fixture returned the same digest. Application metadata lookups fell from **2 → 1** per successful direct media response, while the storage driver continued to stream chunks. The main benchmark's image P50/P95 was 7.7/11.94 → 5.88/6.92 ms. Cache headers and legacy image fallback behavior were preserved. Existing responsive variants and protected originals were reused.

## Controlled catalogue load

- **10 concurrent clients, 30 requests.** 10.1 → 48 requests/s. P50/P95/P99 854.23/1,314.28/1,335.2 → 186.75/229.52/236.27 ms. Errors 0 → 0. Node CPU 688 → 516 ms. End RSS 210.2 → 217.4 MiB.
- **25 concurrent clients, 75 requests.** 8 → 26.2 requests/s. P50/P95/P99 2,970.33/3,382.57/3,437.94 → 869.47/1,442.96/1,480.05 ms. Errors 0 → 0. Node CPU 2,516 → 1,484 ms. End RSS 202 → 242.7 MiB.
- **50 concurrent clients, 150 requests.** 6.4 → 46.7 requests/s. P50/P95/P99 6,847.35/9,492.03/9,705.78 → 801.9/1,663.08/1,684.54 ms. Errors 0 → 0. Node CPU 4,687 → 2,156 ms. End RSS 210 → 257 MiB.

The benchmark sends three reads per concurrent client. These are short local bursts, with the load driver and HTTP server sharing a Node process. CPU and RSS apply to that process and exclude MongoDB. They are unsuitable as production capacity limits. Node CPU fell on the larger bursts. RSS grew more in the updated 25- and 50-client runs. Peak CPU/RSS and production network timings were not measured.

## Caching, freshness and unchanged infrastructure

- Identical overlapping category reads share one pending query inside the server process. The result is discarded when the query settles. A successful category edit or archive detaches any older in-flight read before the write response returns. A regression test sent eight overlapping reads and observed one category query.
- Product responses, price, stock and private sessions still read the current database. Checkout and refunds continue to validate and write in their existing transactions. There is no settled catalogue cache, so a catalogue cache hit ratio is not applicable.
- Stock-first pages with sparse inventory can need a second query to fill the page with unavailable products. Catalogue reads that overlap stock updates may observe inventory changing during pagination. Billing continues to use the current transactional stock and price checks.
- Database connections already use a shared Mongoose pool. The release adds no pool tuning, persistent cache service, paid dependency, external request on ordinary catalogue loads, startup jobs or scheduled keep-alive traffic. Existing GridFS streaming, provider quotas, background jobs and Socket.IO contracts remain in use.
- The existing React client uses the same API contracts. Next.js was outside the work scope. Once the migration is ready, profile public route waterfalls, hydration and optional media/chat chunks before tuning. Live Render cold starts, Atlas latency, Lighthouse, low-end devices and Cloudflare edge timings were not benchmarked.

## Index inventory and optional migration

Existing indexes cover product SKU, barcode, array scan codes, variant SKU, active products by category, sale invoice number and idempotency key, shopping-request code, sparse customer identifiers and inventory by product, variant and expiry. Variant barcodes are included in the existing scan-code array. Product search continues to use the existing ranker and product projection with no new paid search tier.

A **non-unique partial index** on `inventorybatches` uses `{ product: 1, expiresAt: 1 }` for documents with `quantity > 0`. The page-two fixture used it for stock probing and examined **2,600 → 1,000** documents in that stage. Full page hydration continued to use the original index. The response digest matched. This candidate is outside model initialization and was applied only to an isolated fixture. A live index adds storage and write overhead.

The review script lists existing indexes, runs a sample explain and defaults to dry-run. It requires an explicitly named database. Run the dry-run first on a safe target using an authorized URI supplied through the environment.

```powershell
node Backend/scripts/review-stock-index.js --database=STAGING_DATABASE --dry-run
node Backend/scripts/review-stock-index.js --database=STAGING_DATABASE --apply
```

Set `SURYA_INDEX_URI` in the invoking environment. Apply only after reviewing the reported definition and plans on the intended database. The script skips an equivalent index, rejects a conflicting name and reports the plan before and after apply. If rolling back a newly installed candidate, verify its exact definition and that it was introduced by this migration, then drop only `perf_sellable_product_expiry` on the reviewed database. Application code works with the existing indexes.

## Regression evidence

- **21 unit tests passed.** Pricing, variant and pack calculations, SKU, image processing and SIA provider tests ran.
- **20 local integration and monitor tests passed.** Coverage includes catalogue projections and ranking, visibility and category refresh, variant/pack stock, admin and cashier permissions, concurrent checkout, stock deductions, refund idempotency, billing, GridFS and WhatsApp invoice behavior.
- ESLint passed on the changed backend JavaScript. The index script was tested on an isolated replica set. Dry-run made no index writes, the first explicit apply created the candidate, and the second apply found the equivalent index.
- The existing React/Vite production build succeeded in a temporary backend-side directory. It produced 57 JavaScript chunks totaling 2,900,957 uncompressed bytes across the storefront, staff and developer bundles. This is the full build footprint.
- A fresh Chrome smoke test passed for the storefront, product details and signed-in POS product search.
- The first combined developer run passed seven cases and skipped one explicitly opt-in MongoDB tools case. The Add Product browser case timed out.
- An early browser harness used a hidden output directory. An isolated Express check reproduced the resulting 404 and confirmed that the same file is served from a regular directory. The browser build and smoke verification used the corrected directory.
- Three existing browser cases still fail at the same assertions on the archived baseline and the updated backend with the identical React build. The tablet case expects Georgia while the heading uses Source Sans 3. The multi-unit case expects a separate `Selling Units & Quantity Pricing` accordion. The developer lookup case expects a `Close` button in the Add Product dialog. These flows have API or targeted smoke coverage. Full browser coverage for those three cases remains open.

## Reproduction

From the workspace root, run on local test infrastructure. The benchmark starts its own replica set and uses the bundled local binary, or the existing binary specified by `SURYA_PERF_MONGOD`. The baseline option archives the specified Backend commit into a temporary directory.

```powershell
node Backend/scripts/benchmark-catalogue.js --baseline=8485f85 --products=1200 --load
node Backend/scripts/benchmark-catalogue.js --products=1200 --load --candidate-index
npm.cmd test -w backend
node .qa/canva-surya/test-replica.mjs Backend/tests/integration.test.js Backend/tests/server-monitor.test.js
```

## Release and rollback

No release, Git write or production migration was performed. Once reviewed and approved for deployment, commit only the reviewed backend paths and push the existing backend branch. Run the equivalent of the following with the authorized Render CLI.

```powershell
git -C Backend diff --check
git -C Backend status -sb
git -C Backend add -- src/app.js src/controllers/products.js src/middlewares/experience.js src/routes/product-video.js src/services/catalogue-view.js src/services/categories.js src/services/experience.js src/services/media-storage.js src/services/products.js src/services/sia-assistant.js src/services/sia-video.js tests/integration.test.js scripts/benchmark-catalogue.js scripts/review-stock-index.js PERFORMANCE_STATUS.md PERFORMANCE_REPORT.md
git -C Backend diff --cached --check
git -C Backend commit -m "Optimize catalogue and media reads [skip render]"
git -C Backend push origin main
$release = git -C Backend rev-parse HEAD
render deploys create srv-dc8mu6vf3r2c73fd7dog --commit $release --confirm --wait
```

Verify Render and Pages readiness, catalogue and detail, then verify staff scan and billing against approved fixtures. Roll back by redeploying the previously verified Render commit recorded before the release. This code release needs no index install and no data migration.
