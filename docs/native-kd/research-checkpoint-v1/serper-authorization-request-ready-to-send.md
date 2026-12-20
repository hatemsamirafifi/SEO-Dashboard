# Serper Written Authorization Request — Ready to Send Manually (**NOT SENT**)

**Delivery status:** `READY_TO_SEND_NOT_SENT` (`0` emails/tickets sent; no outbound email MCP channel is connected in this environment).  
**Official contact channel:** Send manually from the Serper account owner's registered email address to Serper's official support / account channel (check your Serper dashboard at `https://serper.dev` for the current support/billing contact, typically `support@serper.dev` — verify inside the dashboard before sending).  
**Reference draft:** `reports/native-kd/owner-approval-checkpoint/provider-authorization-request-final.md` (local gitignored archive).  
**Current integration state:** `blocked_unresolved_contractual_rights`, `crossTenantGlobalSharingAllowed: false`, `maxStorageScope: "tenant_scoped"`, `0` live requests executed.

---

## Copy-paste message for the account owner

**Subject:** Written authorization request — derived analytic metrics, repeated temporal observation (T0/T+30d/T+90d), retention, reuse, and customer-facing display (`market-level-kd-validation-v1`)

Hello Serper Team,

OpenSEO is preparing a bounded market-level keyword-difficulty validation study (`market-level-kd-validation-v1`) covering 360 keywords in Egypt and Saudi Arabia (Arabic and English). We plan to use Serper organic SERP responses as one input to compute counts, orderings, and structural properties — without archiving raw response payloads or reselling raw results.

**Planned request volume (Option C — planning ceiling approved, 0 requests sent yet):**
- **T0 (baseline):** 360 base + 18 retry (5%) = **378** requests
- **T+30d (wave 2, holdout):** 240 base + 12 retry (5%) = **252** requests
- **T+90d (wave 3, holdout):** 240 base + 12 retry (5%) = **252** requests
- **Total requested:** **882** requests (840 base + 42 retry; comparative ceiling 1,134 if later expanded)

Before sending any requests or treating credits/free-tier access as permission, please provide **written confirmation** (yes / no / conditions) on each of the 10 points below:

1. **Commercial derived metrics:** May we compute and commercially use derived analytic metrics (e.g., a market-level organic competition/keyword-difficulty score) from Serper organic SERP ordering and structure, without retaining raw payloads?
2. **Customer-facing outputs:** May those derived metrics be displayed to our customers in dashboards/reports, or must they remain internal-only? What labels or disclaimers are required?
3. **Statistical calibration:** May Serper responses be used to fit a statistical calibration mapping our composite competition score onto an ordinal human-judgment scale?
4. **Repeated temporal observations:** May we query the same 240 keywords repeatedly at T0, T+30d, and T+90d and retain the derived composition snapshots to measure 90-day change? Are there per-query/per-day limits or sequence-storage restrictions?
5. **Cache retention:** What maximum retention duration is permitted for cached responses or derived structural fields?
6. **Within-tenant reuse:** May a single response (or derived fields) be reused within the same customer tenant/organization without re-querying?
7. **Cross-tenant reuse:** We currently assume **prohibited** and have disabled global/shared caching (`crossTenantGlobalSharingAllowed: false`). Please confirm whether cross-tenant sharing is prohibited or requires a separate agreement.
8. **Deletion obligations:** What must be deleted (raw, derived, or both) on customer request, contract termination, or schedule, within what timeframe, and must deletion be evidenced?
9. **Attribution requirements:** What attribution string, link, or logo is required (distinguishing customer-facing vs internal views)?
10. **Applicable account plan:** Which account tier covers **882** front-loaded requests over ~90 days plus rights #1–#9? Does our current plan cover this, or is an upgrade/written amendment required?

Thank you. We will keep our integration hard-blocked (`0` requests sent) until your written confirmation is filed.

Best regards,  
`[Account Owner Name]`  
`[Account Owner Email / Serper Account ID]`

---

## Separate public HTML compliance checklist (still open — independent of Serper)

Technical reachability ≠ legal permission ≠ robots permission ≠ terms permission ≠ commercial-reuse permission. Before running `extract-page-evidence` (T0 only: `3,600` target URLs + `720` est / `1,080` max `robots.txt` = `4,320` est / `4,680` ceiling GETs; `0` in T+30d/T+90d; raw HTML not archived):
- [ ] Per-origin `robots.txt` enforcement confirmed
- [ ] Applicable site terms reviewed where present (conflicts respected)
- [ ] Written commercial-reuse clearance for derived structural counts recorded
- [ ] Named accountable owner assigned
- [ ] Rate limits, bounded concurrency, and single identified user-agent configured
