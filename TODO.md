# To-Do

- **Rate-Limiter:** Nachrichten je Nummer und Zeitraum begrenzen, damit niemand mit vielen Nachrichten massenhaft Tickets anlegt.
- **Identische Nachrichten:** Direkt aufeinanderfolgende gleiche Nachrichten derselben Nummer nur einmal übernehmen, ebenso erneut zugestellte Nachrichten mit gleicher Message-ID.
- **Nicht zustellbare Nachrichten:** `logs/dlq.ndjson` des Service automatisch nach einer Frist leeren.
