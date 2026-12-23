# GitHub usage and publication policy

This repository is for software development, technical documentation, review, and bounded project-related testing. The project maintains its public website separately at https://lqc.network/; GitHub Pages must remain disabled for commercial transaction interfaces and live services. Do not restore legacy Pages deployment workflows or use GitHub Actions to host public testnet validators, production services, or persistent infrastructure.

## Publication and evidence
- Publish only project-related technical material, with accurate distinctions between design, implementation, isolated tests, independently verified results, and production activation.
- Do not use GitHub for token sales, solicitation, guaranteed returns, unverifiable listings or partnerships, incentivized stars/follows, automated promotional outreach, or unrelated bulk activity. Link to the official website for public project information.
- Preserve approved development stages, security gates, source baselines, test reports, CI logs, and audit handoffs. A passed test is not production approval. Do not alter historical evidence to change the apparent result.
- Obtain documented permissions for personal information and third-party content. Remove obsolete profiles from current publication when authorized; do not rewrite Git history without a separately reviewed need and coordinated plan.
- Verify copyright, licenses, contributor rights and attribution per component before publication or redistribution; this policy grants no new license.

## Actions and infrastructure
- Run only bounded, repository-related development, compilation, reproducible testing and authorized deployment validation. No cryptomining, permanent node operation, unrelated computation, abuse, or attempts to bypass resource limits.
- Prefer local development; use targeted CI path filters, bounded timeouts and concurrency cancellation where appropriate. Inspect failures and fix the cause before rerunning; avoid redundant fan-out and bulk retries. Preserve required regression and security checks.
- Review actual runner minutes, artifact sizes, retention and workflow frequency periodically. Keep required evidence separately before any approved retention changes. Do not disable required CI or shorten evidence retention without review.
- Never commit private keys, credentials, recovery phrases or sensitive configuration. Use approved secret storage and review changes before pushing. If exposure is confirmed, rotate/revoke first, then coordinate a scoped cleanup.
- Use authorized access and respect GitHub rate limits, security controls and applicable laws.

## References
- [GitHub Terms of Service](https://docs.github.com/en/site-policy/github-terms/github-terms-of-service)
- [GitHub Acceptable Use Policies](https://docs.github.com/en/site-policy/acceptable-use-policies/github-acceptable-use-policies)
- [GitHub additional product terms (Actions and Pages)](https://docs.github.com/en/site-policy/github-terms/github-terms-for-additional-products-and-features)
- [GitHub Pages limits](https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits)
- [Removing sensitive data](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/removing-sensitive-data-from-a-repository)

This policy is a project operating rule, not a GitHub certification or a claim that all historical content has been audited.
