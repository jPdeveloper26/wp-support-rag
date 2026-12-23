---
title: Contact form and order emails not arriving
---
If contact form messages or WooCommerce order emails are not arriving, the usual cause is that the site sends email directly from the web server, which many inboxes treat as spam.

## How we fix it

We set up an SMTP plugin so that WordPress sends email through a proper mail service. You need an account with a sending service, or you can use the email account that comes with your domain. We configure the plugin in wp-admin once you send us the SMTP details.

## DNS records

For the best delivery, your domain needs SPF and DKIM records. If we manage your DNS we add them for you. If your DNS is with your domain registrar, we send you the exact records to add.

## Testing

After setup, we send a test email and check the full email log to confirm delivery.
