# 118-I-01.3-A-4.2.1 — isolated Creator quote guard candidate

Baseline 411a755b43d0f6780f178e406c844b6d033e899f. Existing adapter, Vault and CI remain unchanged in this candidate.
The two source adapters must authenticate the actual observation and independently bind feed, asset, units and configuration.
A configurationHash getter is NOT proof of proxy implementation integrity: a malicious or upgraded implementation can lie. No arbitrary proxy is approved. Independent source ownership, authenticated observation provenance, token decimals, and implementation monitoring must be reviewed before integration. The guard cannot detect two colluding sources or a source that fabricates a fresh timestamp. Mock tests do not certify any provider.
The lower USD quote is used for sponsor eligibility; it must not be reused for conservative sponsor-cost estimation.
No live provider selection, deployment, activation, or funding. Candidate test execution NOT_RUN. The guard deliberately retains required block time checks.
