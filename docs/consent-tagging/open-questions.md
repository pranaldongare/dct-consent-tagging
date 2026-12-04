# Open questions

Questions about the data contract that the app's authors could not settle themselves. Neither
the contract nor the golden cases are changed here (AGENTS.md rule 9); each entry says how the
app reads the contract until the contract's owners answer.

## Q-01 — Several sheets for one collection (batch sheets, R-52)

**Asked:** 2026-12-04. **Status:** open. The app follows the reading below; no contract change.

The contract says "One file per collection" (§2). It also says "A later export containing the
same `asset_id` replaces all of that asset's earlier rows" (§2, corrections). The app already
writes more than one file per collection for corrections.

Since R-52, the agent can also save a **batch sheet**: the assets that are done so far, while
others are still being tagged. A batch sheet:

- has the same `collection_ref` as every other sheet of the collection and a new `export_id`;
- holds every row of each asset in it, so a later sheet replaces that asset whole;
- passes `tools/validate_export.py` on its own.

**Reading:** "One file per collection" describes the full sheet a collection ends with, not a
limit on how many files can be sent. An importer that applies the sheets in `exported_at` order
gets the same result as from one full sheet, because each asset's rows in a later sheet replace
its earlier ones.

**Asked of the contract's owners:** Is this reading right? If an importer instead needs one
complete file per collection, the agent can always save the full sheet at the end (Save sheet
stays disabled until every asset is done), and batch sheets could be marked as interim.
