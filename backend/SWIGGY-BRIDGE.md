# Swiggy partner bridge

This adapter expects a partner gateway that translates the approved Swiggy API into the contract below. Obtain the actual Swiggy partner contract and implement the gateway for that partner. The bridge does not connect directly to Swiggy.

## Setup

Set PAYMENT_CREDENTIALS_ENCRYPTION_KEY to the existing 64 hex character encryption key and SWIGGY_BRIDGE_STATUS_URL to the trusted HTTPS gateway endpoint. Run the database migration with the project's migration command after backing up the database. Restart the backend.

In Channels & Growth, select the outlet as owner, enter the partner restaurant ID and a shared signing secret of at least 32 characters, then enable and save. Configure the same secret in the gateway. Keep secrets out of source control.

## Gateway contract

POST /api/v1/swiggy/webhook with JSON containing restaurantId, orderId and items. Each item contains the local POS itemId and integer quantity. The gateway must map partner menu IDs to POS item IDs and confirm the restaurant mapping. The header x-bridge-signature is the lowercase hex HMAC SHA256 of the exact raw JSON bytes using the outlet secret. Retry failed requests with the same order ID. Duplicate IDs are deduplicated.

Example body
```json
{"restaurantId":"restaurant123","orderId":"order123","items":[{"itemId":"00000000-0000-4000-8000-000000000001","quantity":2}]}
```

The POS operator accepts the order in Channels & Growth. Acceptance creates a delivery order and KOT. Kitchen ticket changes advance the bridge to preparing and ready. Staff can mark pickup and delivery in Channels & Growth. Rejection is available before acceptance.

The server POSTs status events to SWIGGY_BRIDGE_STATUS_URL with eventId, restaurantId, orderId and status. It signs the exact body with the same x-bridge-signature scheme. The gateway must verify signatures, deduplicate eventId and translate statuses to the partner API. Return HTTP 2xx after durable acceptance. Failed deliveries are retried every minute in order.

Partner menu publishing, settlement reconciliation, cancellation after acceptance and provider specific authentication require the approved partner API contract and gateway implementation. Incoming orders remain payment pending until reconciled.
