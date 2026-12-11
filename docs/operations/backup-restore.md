# PostgreSQL backup and restoration

This procedure checks logical recovery for InvoNext's local fictional sample workspace. It uses the same PostgreSQL 18.7 image for source and target. PostgreSQL stores business records, immutable inventory movements, reservations, sessions, migrations, audits and integration intents. Redis transports pending work.

| Role                | Compose project        | PostgreSQL volume                    | Database role          |
| ------------------- | ---------------------- | ------------------------------------ | ---------------------- |
| Backup source       | `invonext-p02-sample`  | `invonext-p02-sample_postgres-data`  | `invonext_p02_sample`  |
| Restore destination | `invonext-p02-restore` | `invonext-p02-restore_postgres-data` | `invonext_p02_restore` |

Both databases use the logical name `invonext_p02` and the exclusive local binding `127.0.0.1:55432`. The source and restore target run in separate windows. Use distinct Compose environment files, credentials and volume names. Keep the original workspace and the disposable regression workspace stopped while using these bindings.

## Create the archive

1. Stop the sample API, worker, simulator and other database clients. Leave or bring up only the sample PostgreSQL service using the sample workspace environment.
2. Choose a new absolute `.dump` path in an existing Windows directory restricted to the operator and outside every Git worktree. Allow at least 2 GiB of free space at the destination. Keep it on authorized local storage. The executable limits this exercise to databases and archives no larger than 128 MiB.
3. Inspect the sample identity, then create the archive and companion manifest.

```powershell
$archive = '<absolute-private-path>\sample-2026-12-11.dump'
node infra/backup/workspace-backup.mjs inspect backup
node infra/backup/workspace-backup.mjs backup $archive
```

The tool verifies the local Docker context, healthy PostgreSQL image and role, exact Compose project and writable data volume, and loopback port. It checks the fictional workspace marker, migration history, database integrity and absence of open outbox work. It compares read-only snapshots before and after a consistent custom-format `pg_dump`. The archive and manifest use exclusive creation. Windows files are granted to the current account with inherited access removed, and Unix files use mode 0600. Keep the files in a directory protected against unauthorized changes.

The manifest records version, duration, SHA-256, bytes, migration names, row counts, table fingerprints and reconciliation checks. It contains no raw rows or credentials. Treat the archive itself as sensitive plaintext. It may contain password hashes, session digests, encrypted connector credentials, payloads and private business details. The checksum detects differences from the companion manifest. Use archives from a trusted operator and keep the manifest with the archive.

## Restore and check equality

1. Stop the sample database without deleting its volume. Keep the API, workers and simulator stopped.
2. Create an ignored environment file for the restore exercise with the database user `invonext_p02_restore` and a distinct generated password. Supply a distinct Redis password for Compose interpolation. Clear incompatible process-local Compose variable values. Start only PostgreSQL in the explicit restore project.
3. Inspect the target. Proceed only when the project, volume and role match the table above and `objects` is zero. Leave migration deployment for later release operations. The archive contains its own schema and migration bookkeeping.

```powershell
$restoreEnv = '<absolute-protected-path-to-restore-env>'
docker compose --project-name invonext-p02-restore --env-file $restoreEnv up -d --wait postgres
node infra/backup/workspace-backup.mjs inspect restore
node infra/backup/workspace-backup.mjs restore $archive
node infra/backup/workspace-backup.mjs verify $archive
```

The tool uses `pg_restore --single-transaction` on the empty database and maps ownership to the restore role. It verifies all table counts and ordered row fingerprints against the source, including organizations, memberships, orders, movements, outbox attempt histories and audits. Read-only invariant queries count ledger and reservation mismatches and check receipt, adjustment, fulfillment, inbound PROCESS and ACK relationships. The comparison runs before any post-restore mutations.

An interrupted command requires reconciling its process, lock record, file pair and target state. The tool refuses a nonempty restore target. A dump without its matching manifest is incomplete. Inspect the current state rather than assuming that an interrupted command committed or rolled back. Preserve the sample and restore volumes and inspect the ignored `.npm-cache/workspace-backup.lock` record if it remains. Retire a stale lock only after its exact command and database operation have been reconciled.

## Restore sessions and external work

Prepare an activated restore with its distinct environment and Redis project before bringing up the API. Revoke copied sessions in the restore database after verifying initial equality, then provision or rotate authentication credentials according to the recovery plan. Run this command while the restore database is still quiescent.

```powershell
node infra/backup/workspace-backup.mjs revoke-sessions $archive
```

The database archive excludes the connector encryption key, Redis queues, ingress keys and the simulator receipt store. Retain the exact connector encryption key separately under appropriate access controls. A missing or incorrect key leaves existing connector credentials unusable and should block connector activation. If the original simulator receipt history is needed to validate delivery, recover its state separately within the simulator's identity and secret boundary.

Keep external delivery unreachable during initial restores. The supported sample archive has no open outbox intents. After equality and session checks, a recovery exercise can submit an explicitly fictional signed event to the restored API and use a fresh dedicated Redis namespace, one worker and the fixed loopback simulator. Repeat the same event identity, then verify the resulting order, reservation and acknowledgement identities and counts. Keep real partner endpoints outside the exercise. For restores with historical uncertain outcomes, obtain a partner receipt before authorizing any recovery. A logical archive cannot establish a remote provider's delivery outcome.

For the bounded Windows recovery verification, set `INVONEXT_WORKSPACE=Restore` and `BULLMQ_PREFIX=invonext-p02-restore` in the protected restore environment. Use the restore-role database URL, the distinct restored Redis password, the loopback application origin, and the exact separately retained connector encryption key. Start the restore project's Redis and API, then run the following command from the repository root. Keep other APIs, workers and simulators stopped.

```powershell
node "--env-file=$restoreEnv" --test apps/api/dist/verification/restore-recovery.js
```

The verifier checks the restore identities and revoked sessions, proves that missing and incorrect keys cannot open the restored credential, then launches its own worker and simulator for one new signed fictional order. Success requires one reservation, unchanged physical stock and a single confirmed acknowledgement. Compare the original archive before this verification writes new data.

Stop only the restore project when the exercise ends and retain its volume.

```powershell
docker compose --project-name invonext-p02-restore --env-file $restoreEnv stop --timeout 45
```

## Retention and recovery planning

The recorded backup start and completion bracket the logical recovery point. RPO depends on archive frequency and the last successfully verified artifact, while RTO includes provisioning, restoration, data reconciliation, session handling and connector recovery. This local exercise supplies observed durations for a bounded dataset. Plan separate capacity, encrypted storage, retention and independently validated recovery for a deployed system. Retire only the specific authorized archive and companion files using the storage owner's disposal policy.

Refer to PostgreSQL's version 18 [logical backup](https://www.postgresql.org/docs/18/app-pgdump.html) and [transactional restore](https://www.postgresql.org/docs/18/app-pgrestore.html) tooling references.
