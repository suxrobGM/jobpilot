# External tailor flow

The user's own resume backend tailors and renders. JobPilot's cloud API never contacts it — every
external call below runs here, on the user's machine, against `externalBackendUrl`. Reached from
`tailor-resume` step 0 when `config.resumeTailoring.mode` is `external`; the job brief, base pick
and base load (steps 1-3 there) are already done.

Truthfulness is unchanged: reorder and reword what the resume already shows, never invent a fact,
never restate the posting. The rewrite below is the same judgment the internal flow applies, in
markdown form.

File prefix: every temp file below is named `$JOBPILOT_TEMP/$JOB_KEY-...`. `$JOB_KEY` exists only in
job-apply contexts — in a `resume.tailor` task or interactive session, substitute a run-unique
prefix of your own (the task or request id, else a fresh uuid) so two overlapping external runs
never overwrite each other's credential, curlrc or markdown files.

## 1. Resolve config and token — fresh, every application

Read `GET /api/pilot` again and set `EXTERNAL` to `config.resumeTailoring.externalBackendUrl`
with any trailing slash stripped — every curl below targets it. Missing or unparsable: this is
user-owned configuration the user must fix, so it is the deduped `needs_user` question below
(worded to name the missing backend URL), never a bare `failed`.

Token — `umask` first, so neither the decrypted response nor the curl config ever exists at an
ambient umask:

```bash
umask 077
jobpilot-api GET /api/credentials/service/external-resume-backend --out "$JOBPILOT_TEMP/$JOB_KEY-cred.json"
```

The response carries the decrypted key. It never appears in a command line, in output, or in a
log — extract it from the response file straight into a curl config, which curl reads for you
(the token stays out of argv because `curl -K` expands the header itself):

```bash
CURLRC="$JOBPILOT_TEMP/$JOB_KEY-external.curlrc"
node -e '
  const fs = require("fs");
  const [respFile, outFile] = process.argv.slice(1);
  const parsed = JSON.parse(fs.readFileSync(respFile, "utf8"));
  const key = parsed ? parsed.apiKey : null;
  if (!key) process.exit(3);
  fs.writeFileSync(outFile, `header = "Authorization: Bearer ${key}"\n`, { mode: 0o600 });
' "$JOBPILOT_TEMP/$JOB_KEY-cred.json" "$CURLRC"
chmod 600 "$CURLRC"
```

Rewrite the file per run — `$JOBPILOT_TEMP` is swept, and a stale token file is a secret left
lying around.

No key stored (`null`): one `needs_user` question per missing piece, category `question`,
`question` "External resume tailoring needs your backend token — paste the API token for your
resume backend at $JOBPILOT_WEB/settings/pilot." Before asking, scan open questions
(`GET /api/pilot/questions --query status=open`) for one naming the same piece; while it sits
open, return `failed` with the same named cause instead of asking again. A 401 or 403 from the
backend means the token is wrong — same question, reworded to say the saved token was rejected.

How the question is asked depends on where you run. Inside a job-apply worker, the worker
envelope carries `needs_user` — park the job per `job.apply.md`. Everywhere else (a `resume.tailor`
task, an interactive `tailor-resume` session) there is no worker envelope: write the question
yourself — `POST /api/pilot/questions` with `kind` `"question"`, `subjectType` `"job"` and
`subjectId` `"<feedId>:<jobKey>"` when a job context exists (omit both otherwise), `prompt` naming
the missing piece, `options` `[]` — then end the run `failed` with the same named cause; the
user's answer arrives on the question row and the next run picks it up. In an interactive session
you may instead simply ask the user directly and continue in the same conversation.

## 2. Resolve the mapping

The base resume row (`GET /api/resumes/$BASE_ID`) carries `externalResumeId`. Null: the resume
is unmapped. Ask once (same dedupe scan as above): `needs_user`, `question` "Which resume in your
external backend mirrors '<label>'? Paste its id or URL (open the backend; the id is in the
resume's URL or export metadata)." When the user answers, verify before recording:

```bash
curl -sS -K "$CURLRC" "$EXTERNAL/api/resume/<id>"
```

- `body.is_variant` must be `false` — a variant id can never be a mapping target (the backend
  refuses variant-of-variant).
- `body.show_variant_tag` present (non-null) proves ownership — it is emitted owner-only.
- Both hold: `jobpilot-api PUT /api/resumes/$BASE_ID --data '{"externalResumeId":"<id>"}'`
  (write the body file first, per the jobpilot-api rules).
- Either fails: the answer does not name a base you own — do not record anything. Tell the user
  the id did not verify (deleted, foreign, or itself a variant) and ask the mapping question again
  with that cause named.

A 404 or 403 fetching the mapped base — or a 400/403/404 creating the variant — can mean a stale
mapping (the external row was deleted or belongs to someone else), but it can also mean a dead
token: the read routes treat an unresolvable bearer as anonymous, and an anonymous read of a
private base is the same 404 a deleted row gives. Never clear a mapping on a read alone — probe
the strict-auth identity route first:

```bash
curl -sS -K "$CURLRC" -o /dev/null -w '%{http_code}' "$EXTERNAL/api/auth/me"
```

Writes like variant creation are strict-auth too, but reads are not, so this probe is the only
cheap token check. 401 or 403 there: the token is dead — the token-rejected question, never the
remap question, and leave the mapping untouched. 200 there and the base still 404s: first
re-resolve the credential (step 1 — the token may have been rotated server-side), rebuild the
curlrc, retry once. Only when the retried call still 404s behind a live token is the mapping
stale: clear it (`PUT /api/resumes/$BASE_ID` with `externalResumeId` null — write
`{"externalResumeId":null}`), never recreate the external base yourself, and ask the remap
question naming the cause.

## 3. Fetch the base markdown

```bash
curl -sS -K "$CURLRC" "$EXTERNAL/api/resume/<mapped-id>/export/markdown" -o "$JOBPILOT_TEMP/$JOB_KEY-base.md"
```

Every external call carries the bearer — the base is usually `private`, and an anonymous read
404s, which would misread as a stale mapping.

## 4. Rewrite the markdown

Edit a copy as `$JOBPILOT_TEMP/$JOB_KEY-tailored.md` for this one job, exactly as steps 1-3 of
`tailor-resume` scoped the work:

- Reorder sections/entries so the relevant work leads; move skills the job names forward.
- Reword at most a bullet or two so the relevant fact leads the sentence. Every noun, number and
  tech name stays.
- Leave the `Email` and `Visibility` header bullets untouched — the backend requires them at
  parse even though a variant target ignores them.
- Strip the front-matter block entirely: a `resume_id` naming the base makes the variant import
  a 400, and metadata keys belong to the variant-creation call, not the markdown.
- Keep the format exact — fixed H2 sections only, `- skill - N%` bullets, the date grammar.
  Unknown sections and malformed dates are a 400, not a rendition.

## 5. Create the external variant

```bash
curl -sS -K "$CURLRC" -X POST -H 'content-type: application/json' \
  --data @"$JOBPILOT_TEMP/$JOB_KEY-variant.json" \
  "$EXTERNAL/api/resume/<mapped-id>/variants"
```

Body: `{ "company_name", "role_title", "variant_label": "<Company> - <Job title>",
"job_description": "<brief summary>", "target_date": "<YYYY-MM or omit>", "visibility": "private" }`.
The visibility pin is load-bearing: unset, the variant inherits the base's visibility, and a
public or unlisted base would make the tailored content and the job metadata anonymously
fetchable. The 201 response carries the new id at `body.id` — capture it as `EXTERNAL_VARIANT_ID`.
Keep `variant_label` short — the backend 400s oversized metadata, and that validation failure is
not a stale mapping: shorten the label and retry rather than clearing anything. Only a 400 naming
the target as a variant means the mapped id is itself a variant: treat as a stale mapping (step 2).

## 6. Import the tailored markdown into the variant

```bash
curl -sS -K "$CURLRC" -X POST -H 'content-type: text/markdown' \
  --data-binary @"$JOBPILOT_TEMP/$JOB_KEY-tailored.md" \
  "$EXTERNAL/api/resume/$EXTERNAL_VARIANT_ID/import/markdown"
```

## 7. Export the PDF

```bash
STATUS=$(curl -sS -K "$CURLRC" -w '%{http_code}' -o "$JOBPILOT_TEMP/$JOB_KEY-resume.pdf" \
  "$EXTERNAL/api/resume/$EXTERNAL_VARIANT_ID/export/pdf")
```

A 422 naming print overflow means the content exceeds one page — the renderer paginates to a
single sheet, so retry with print caps in descending order of generosity:
`?print_projects=4&print_experiences=2` first, then `?print_projects=2&print_experiences=1`.
Caps truncate only the print rendering, never the stored content or the mirror. Still
overflowing at the tightest caps is `failed` naming the print overflow — the tailoring itself
has to get shorter, no retry of the same bytes helps. Any other non-200 is a backend failure —
`failed` with the response status, retriable. On 200 the first bytes must be `%PDF-`; anything
else is a backend failure, same routing. This file is what the form gets in the fill step.

## 8. Mirror into JobPilot

```bash
curl -sS -K "$CURLRC" "$EXTERNAL/api/resume/$EXTERNAL_VARIANT_ID/export/markdown" \
  -o "$JOBPILOT_TEMP/$JOB_KEY-exported.md"
jobpilot-api POST /api/resumes/parse-external-markdown --data-binary @"$JOBPILOT_TEMP/$JOB_KEY-exported.md" --content-type text/markdown --out "$JOBPILOT_TEMP/$JOB_KEY-mirrored.json"
```

The mirrored content is what the backend renders — never your pre-import markdown, so the
dashboard shows what was actually sent. Create the local mirror row (build the body with the
parsed JSON as `content`):

```json
{ "label": "<Company> - <Job title>", "jobUrl": "<url>", "content": <parsed>, "source": "external" }
```

```bash
jobpilot-api POST /api/resumes/$BASE_ID/variants --data @"$JOBPILOT_TEMP/$JOB_KEY-mirror.json"
```

Then upload the PDF bytes verbatim:

```bash
jobpilot-api PUT /api/resumes/variants/<variant-id>/pdf --data-binary @"$JOBPILOT_TEMP/$JOB_KEY-resume.pdf" --content-type application/pdf
```

## 9. Finish

Print the line apply flows read, then stop:

```text
Created external variant <variant-id> from base <baseId> (external <EXTERNAL_VARIANT_ID>).
RESUME_USED base=<baseId> variant=<variant-id>
```

## Failure routing

- Config missing, token missing/rejected, unmapped or stale mapping: the deduped `needs_user`
  questions above. Never improvise around them, never fall back to internal tailoring — a
  silently internal-tailored resume is the failure this mode exists to prevent.
- Everything else (backend unreachable mid-run, 5xx, malformed responses, a 422 from the mirror
  parse): `failed` with the cause named, retriable. The backend being down is not a question for
  the user unless it persists.
