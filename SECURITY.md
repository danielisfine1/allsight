# Security

AllSight holds other people's data: their sites' visitor and crawler events, and the provider credentials (Cloudflare, Google Analytics, FTP) they connect. A security report gets a person's attention, not a queue.

## Reporting a vulnerability

Please don't open a public issue. Email **security@allsight.io** with:

- what you found, and where (file, endpoint, or page);
- how to reproduce it, as small as you can make it;
- what someone could do with it.

You'll get an answer within 3 working days, and we'll keep you posted until it's fixed. We'll credit you in the release notes unless you'd rather we didn't.

## In scope

- The hosted service at allsight.io.
- This repository: the web app, the server (api, worker, collector), the tracking tag (`tag/`), the Next.js collector (`packages/allsight-next/`) and the Brilliant Directories collector (`collectors/bd/`).

Please don't test against sites that aren't yours, run load tests against allsight.io, or read data that belongs to someone else. If you reach another tenant's data by accident, stop and tell us.

## How AllSight protects data

The README's Tenancy and Credentials sections describe it: row-level security on every tenant table, credentials encrypted with a key that lives outside the database, outbound calls to hosts a user typed refused for private and loopback addresses, and the collector never storing an IP, a user agent or the page views of people who didn't come from an AI assistant.
