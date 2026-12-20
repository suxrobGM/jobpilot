# Browser run controls

These checks are for a Pilot task with `runId`. Use `jobpilot-api checkpoint <runId>` before the
first browser action, before a new page or lookup, and before actions that save, advance, or submit
anything. If it waits, keep the tab open and wait for that same command to finish. Continue only on
`{"state":"running"}`. A timeout is not permission to continue: check again. If the API says the run
ended or expired, stop. Check again immediately before a final submission. A pause can't take back
an action the site already received. If this is a stop request, do not click, save, or submit again.

## Human verification

1. After navigation and after a form step, inspect the visible page or form for a blocking
   "Verify you are human", CAPTCHA dialog, or browser-check interstitial. A footer badge or hidden
   CAPTCHA widget on an otherwise usable form is not a blocker. An ordinary access-denied page
   without a verification control is a site error, not a CAPTCHA.
2. If blocked, keep the same tab and don't touch the challenge, refresh repeatedly, or switch
   profiles. With a visible browser, post one live step so the user can see what to do. Replace
   `<now>` with the current ISO timestamp; don't copy any challenge data into the label.

   ```bash
   jobpilot-api POST /api/pilot/runs/$RUN_ID/steps \
     --data '{"steps":[{"at":"<now>","label":"Browser verification needed: complete it in the open browser window"}]}'
   ```

3. For up to 2 minutes, use short `browser_wait_for` calls and fresh snapshots on that same tab.
   Wait for the intended listings or form controls to become usable, or for the site to acknowledge
   that verification passed. A missing banner, checked box by itself, or a change to an unrelated
   URL is not enough. Heartbeat after the first minute. Run a checkpoint before continuing with any
   click or write. If verification appeared after clicking Submit, look for the result; never click
   Submit again just to check. On positive verification, post a `Browser verification cleared` step
   using the same API and continue without asking for a button click.
4. If it did not clear, use the task's manual fallback. For a visible application return
   `needs_user`, `category:"verification"`, `kind:"approval"`, `options:["Solved","Skip"]`; leave
   that tab open. If Submit was already clicked, include "after clicking Submit" in the question:
   the next run can only check the result, not click Submit again. In headless mode, report that a
   visible session is needed before retrying. For discovery or research, name the blocked site and
   keep any jobs already saved. Don't call it an empty results page.
