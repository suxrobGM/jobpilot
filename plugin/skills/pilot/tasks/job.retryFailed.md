# `job.retryFailed`

Payload `{feedId, failedCount}`. Page through `GET /api/feeds/$FEED_ID/jobs --query
status=failed`. Retry only a transient failure before submission (timeout, 5xx, lost session).
Never retry an unconfirmed submission or an eligibility failure. For each retry, `POST
/api/feeds/$FEED_ID/jobs/<key>/retry` with
`{"retryNotes":"<its retryNotes>"}`. Don't apply; `job.apply` runs pick them up.

Summary: "Queued 3 of 5 failed jobs for retry - 2 were eligibility failures."
