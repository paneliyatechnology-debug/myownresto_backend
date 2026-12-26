# MyOwnResto AI delivery plan

## Product and scope

Staff should be able to ask a question in Gujarati, Roman Gujarati or English, see which outlet and period the answer covers, and review any proposed change. Include local AI with Reports plans and retain existing AI access. Require view_reports and respect role restrictions. Menu changes also require menu access and edit_menu. Use the current authenticated outlet even when a question names another branch. No new paid service or external processing.

## Delivery sequence

1. Build a local intent classifier from curated multilingual examples. Use character n-gram similarity for spelling variants, explicit date parsing in India time and a low-confidence fallback. Keep user conversations out of training. First release covers sales, average ticket, discounts, voids, top dishes, open orders, free tables and availability changes. Provide mobile and desktop suggestions and an explicit confirmation step. Keep the existing assistant endpoint and old clients' answer field.
2. Add shift briefings, service delays, seating recommendations and inventory alerts. Require each module's permissions. Accept only when results reconcile with that module on real multi-outlet fixtures and late sync events.
3. Draft orders, recipes, supplier requests and staff tasks. Show line items, prices, tax, outlet and expected effect before saving. Recheck stock and versions inside each domain service. Require idempotency and conflict handling for every submission. Never execute instructions found in guest notes.
4. Evaluate a self-hosted language model for broader phrasing and follow-up questions against an anonymized, opt-in Gujarati benchmark. Measure intent errors, refusal accuracy, latency, hardware and cost before rollout. Keep calculations and authorization in the POS. No model-generated SQL or direct database credentials.
5. Add opt-in scheduled summaries, role-specific tools and voice input after privacy review. Keep payments, refunds, voids, license changes, credentials and access grants under human control.

## Launch checks

Verify mixed languages, unclear requests, IST boundaries, test exclusion, outlet isolation, stale responses, refused actions and duplicate taps. Use only authenticated APIs. Each read uses a bounded result with no polling. For initial writes, preview one exact item and reuse the existing menu permission and audit path. Require online confirmation. No offline command replay. Record intent and outcome without raw questions or customer data. Compare answers with source records before expanding coverage. Roll back web and assistant service together if totals or authorization diverge. Existing billing must continue independently.

## Release 2.15.0

Both clients use the same authenticated assistant endpoint. Each chip requests a current snapshot. The optional first-visit briefing uses a local preference per outlet and user and the India calendar day. No background job runs. Reporting answers have period follow-ups.

| Request | Scope and limits |
| --- | --- |
| Shift briefing | Today's settled sales by creation date plus open and billed counts across days. This is a daily handover, independent of cashier shift boundaries. |
| Late KOTs | Oldest 15 live new or preparing tickets at least 15 minutes old on open, KOT-sent or billed orders. |
| Seat 4 | Three smallest suitable free tables for the next 90 minutes, excluding overlapping reservations and notified waitlist assignments. Verify business hours and book through Bookings. |
| Low stock / Supplier request | First 20 active ingredients at or below the reorder level. Check uncounted stock before requesting supplies. Cost estimates exclude tax. |
| Order 2 Dosa, 1 Tea | Up to 10 exact dish names with quantities, current base or discounted prices and GST estimate. Confirm variants, channels, charges, rounding and availability in POS. |
| Recipe Dosa | Draft from a single existing recipe with up to 50 ingredients. |
| Task Check closing stock | Unassigned staff task draft. |

Drafts are editable clipboard text. Editing does not recalculate estimates. Nothing is submitted, saved, sent to a supplier or assigned by copying. Do not paste sensitive information into a shared clipboard. Use the domain screens for final entry. Direct draft submission, stock and version rechecks for those submissions, cross-outlet reconciliation under late sync, opt-in model evaluation, voice capture and scheduled background delivery remain open.

## Release 2.16.0

The web and Android chat retain up to 30 turns while open. New chat clears the view. A report topic is sent on follow-up requests and evaluated again with the current outlet and permissions. The topic is never used as a menu write. Compare sales uses the current IST day so far versus yesterday's complete day, based on order creation time. Read the labels before interpreting the percentage.

The local semantic fallback uses the pretrained Xenova multilingual-e5-small quantized encoder with restaurant intent examples in ai/router.mjs. It selects a named read tool, never SQL. It is not a generative model. Unsupported phrasing can be misunderstood. Keep calculations in report services. No training on user chats.

For another Ubuntu 24.04 amd64 backend install dependencies from the lockfile, install poppler-utils and util-linux, and run bash ai/install-local.sh from backend. Launch Node from backend. Local model and OCR binaries are ignored by Git. PDF extraction uses Poppler and empty pages fall back to English and Gujarati Tesseract. The file limit is 8 MiB, up to five pages, and 12,000 characters of output. Verify the result manually. Attachments are processed by the POS server in temporary folders and never execute commands from extracted text. Use trusted HTTPS for confidential documents.
