# `search.discover`

Payload `{searchId, query, board?, resumeId?, minScore, newJobsTarget, maxPages}`. A search is its
own feed: its jobs go to `searchId`.

1. **Search.** Check `GET /api/job-boards` for the selected board and its `searchUrl`. If the board
   isn't linked or the URL is missing, finish as `failed` with the board name and what needs to be
   configured. Do not guess a URL. For YES Hub, the remote listings are at
   `https://yeshub.ng/category/remote/`.

   Delegate one `job-searcher` run: `{runId:$RUN_ID, feedId:searchId, query, board, resumeId,
   minScore, newJobsTarget, maxPages}`. Have it follow
   `$JOBPILOT_SKILLS_ROOT/_shared/browser-run-controls.md` for checkpoints and human verification.
   Include these instructions with the handoff:
   - If the configured page lists jobs with no search box, browse and paginate the list. Match the
     query against each distinct posting's title and visible excerpt. Use the role and criteria, not
     exact query wording or a single keyword. For a board with a search box, use syntax it supports.
   - Count clearly unrelated, visibly expired and duplicate rows in `skipped` by reason. Check and
     save plausible rows per your normal procedure; a thin but plausible row can be saved unscored.
   - If the browser profile is in use, report that; don't switch profiles or close another session.
     Return the JSON counts; the caller alone records the search run.
2. **Record** the worker's counts once, after it returns. If it reports an error before reading any
   pages, skip this write: a blocked search isn't a zero-result scan. A `404` means the search was
   deleted meanwhile: say so in the summary.

   ```bash
   jobpilot-api POST /api/feeds/$SEARCH_ID/runs \
     --data '{"jobsScanned":<jobsScanned>,"newJobs":<newJobs>,"reachedEnd":<reachedEnd>}'
   ```

3. **Finish** the pilot run. An `error` with no new jobs is `failed`; otherwise `done`, naming any
   `error` in the summary. Name the board and use the actual pages, scanned and saved counts. When
   no jobs were saved, say why using the worker's skip counts or error, and whether you hit the page
   limit. Don't say "no jobs matched" if the browser couldn't search or the rows were duplicates.

Summary: "Scanned 45 listings on yeshub.ng in 5 pages (page limit); saved 0: 42 unrelated, 3 already
in the pipeline." / "Couldn't search yeshub.ng: the browser is in use by another JobPilot session."
