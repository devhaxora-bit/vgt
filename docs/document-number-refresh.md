# Document number refresh

Bill references use one shared sequence per financial year across party bills,
broker bills and branches. Changing branch does not restart that sequence. The
prefix remains `VZM/<financial year>/` as in the existing billing system.

The displayed number is a preview. Automatic saves allocate the final number in
a database transaction; an old preview cannot force a duplicate reference.
Manual references remain supported, with existing uniqueness checks.

## Refresh behavior

- Changing party, broker, branch or financial year clears the old suggestion and
  manual override. Late responses from the previous source cannot restore it.
- A successful bill/challan save notifies other forms in this tab and other tabs.
- Returning to a tab refreshes its preview, in addition to the 30-second fallback.
- Browser requests and preview responses disable caching.
- Manual input is preserved during background refreshes. Clearing it returns the
  field to automatic numbering and fetches a fresh suggestion.
- Failed preview refreshes clear the old suggestion. Saving can still assign a
  fresh automatic number in the database.
- Switching the party in Create Bill aborts its previous ledger request and clears
  the old CN selection, so a slower response cannot replace the new party's data.

## Database dependency

Apply `20261230000100_allocate_document_numbers.sql` before deploying code using
`auto_number`. It installs the shared counters, preview functions, allocation
triggers, and branch-aware challan number allocation. Initial bill counters include
both billing tables, all branches, and cancelled references. Existing bill numbers
are not changed. Higher manually entered references advance the counter; lower
references cannot move it backwards.

Production was missing this migration. It was applied and recorded in production
migration history during the numbering fix. The API cache was refreshed.

The front-end refresh changes still require the application's normal deployment.

## Verification

```sh
node --import tsx --test scripts/tests/document-number-preview.test.ts
python3 scripts/test-document-numbering.py --port 55439
```

The database runner creates/removes its own temporary database on a local
PostgreSQL server. Checks cover switching branches after five bills, shared party
and broker numbering, financial-year changes, manual reference handling,
cancellation, rollback, duplicate protection, overlapping challan ranges and ten
concurrent saves across branches and both billing tables. Front-end logic checks
cover stale responses, manual input, reopening, failed refreshes and notification
behavior when browser storage is blocked.
