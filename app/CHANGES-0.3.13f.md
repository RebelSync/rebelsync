# RebelSync 0.3.13f (built 2026-11-10, not deployed)

Housekeeping bound, so a leftover-file backlog cannot exceed the run budget. No saved-format change.

Daily housekeeping (`rsHousekeep_`) deleted leftover temp Drive files one by one with no cap. A backlog of 396 files took 287 s (about 0.7 s each) and blew the 270 s slice; the 15:33 CST poll died with "Exceeded maximum execution time".

This build deletes in Drive batch requests of 50, at most 200 files per run, oldest first, and stops if housekeeping has already run for about 20 s. A 404 is treated as already deleted; any other failure is left for the next run and never fails housekeeping. The log still reports `files`, `temp` and `backups`, plus `more` for how many eligible files were left.

Tests in `test/housekeep-0.3.13f.test.js`: a 400-file backlog is removed in a handful of batch calls across two runs; the time guard stops after a batch; in-use files, non-matching names and `deleted-*` restore copies are kept; backups older than 30 days are still removed.
