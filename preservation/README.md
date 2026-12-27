# Minu Studio preservation snapshot · 27 December 2026

This branch is for recovery only. Do not merge or deploy it. It contains a linear replay of 15 V5 revisions on the GitHub main baseline, followed by a separate preservation commit. The earlier integration merge is represented by its resulting tree. Each commit message records its original SHA. Local host paths, sync defaults and fixture names are anonymized. The original history remains in an offline Git bundle. Generated public/video-studio assets stay at the main baseline here. The matching generated build is in the offline bundle. Rebuild from source before testing in isolation.

## Independent uncommitted work

Keep these patches separate. They overlap and are based on different checkouts. Apply only in a disposable worktree based on the corresponding commit, after git apply --check.

| Patch | Original base |
|---|---|
| minu-multi-theme-workspace.patch | 95946cd55195 |
| minu-studio-unified.patch | 006e6d608928 |
| ai-gateway-stash-8441e98.patch | 345a296f77aedfe688452c9564dec0c7abce3732 |

The Acer source is a transferred snapshot. Generated differences and missing transfer files are not intentional deletion requests. Local evidence, caches, private config and credentials are excluded. This branch contains no live database dump.
