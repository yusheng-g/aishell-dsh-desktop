# aishell payload input (build-time contract)

Pinned tgz set from the plugins repo (`aishell-dsh-plugins`, branch state at copy time).
tgz production stays owned by the plugins repo — the dist repo pins copies, never regenerates.

Scope note: the plugins repo renamed its packages from `@huaweicloud/*` to
`@huaweidevtools/*` when making them publishable (2026-10-10, colleague's change;
the dist side adapted in the same day's integration).

| Package | Version | File |
|---|---|---|
| @huaweidevtools/aishell-dsh-base | 0.0.1-beta.1 | huaweidevtools-aishell-dsh-base-0.0.1-beta.1.tgz |
| @huaweidevtools/aishell-dsh-brand | 0.0.1-beta.1 | huaweidevtools-aishell-dsh-brand-0.0.1-beta.1.tgz |
| @huaweidevtools/aishell-dsh-client-credentials | 0.0.1-beta.1 | huaweidevtools-aishell-dsh-client-credentials-0.0.1-beta.1.tgz |
| @huaweidevtools/aishell-dsh-credentials-store | 0.0.1-beta.1 | huaweidevtools-aishell-dsh-credentials-store-0.0.1-beta.1.tgz |
| @huaweidevtools/aishell-dsh-llm | 0.0.1-beta.1 | huaweidevtools-aishell-dsh-llm-0.0.1-beta.1.tgz |
| @huaweidevtools/aishell-dsh-ops-deploy | 0.0.1-beta.1 | huaweidevtools-aishell-dsh-ops-deploy-0.0.1-beta.1.tgz |

Refresh procedure: copy `aishell-dsh-plugins/packed/aishell/<scope>-*.tgz` over this
directory and update the table above.
