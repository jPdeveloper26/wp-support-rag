---
title: WooCommerce checkout and payment errors
---
Checkout problems are treated as urgent because they stop sales.

## Common causes

- A payment gateway plugin that was updated or whose API keys changed.
- An expired SSL certificate, which makes browsers block the payment form.
- A caching plugin caching the cart or checkout pages.
- A conflict between the checkout and a recently updated plugin.

## What to send us

Tell us the exact error message customers see, which payment method fails, and roughly when it started. A screenshot helps.

## What we do

We place a test order, check the payment gateway logs in WooCommerce, exclude cart and checkout from caching, and roll back any recent update that caused a conflict. Refunds and disputes are handled in your payment provider's dashboard, which we don't access.
