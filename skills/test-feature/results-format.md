# results.json format

A run's results are kept in parts while it goes, and `qa-pilot report` (or `qa-pilot results build`) puts them together as `results.json`:

- `<run folder>/scenarios/<id>.json`: one scenario, written as soon as it finishes, in the shape of one entry of `scenarios` below.
- `<run folder>/notes.json`: everything else you write, as `{ "input": …, "otherFindings": […], "notCovered": […], "createdData": […] }`. Write `input` once the plan is approved, and the rest as you go.
- `run`, `plan` and `summary` are filled in from the run itself, so the counts always agree with the scenarios.

Edit the parts, not `results.json`, which is rebuilt each time. `qa-pilot results status` lists which planned scenarios are saved and which are left.

The whole file looks like this. Paths are relative to the run folder. Use `null` for anything that doesn't apply; don't leave fields out.

```json
{
  "version": 1,
  "run": {
    "id": "20261202-1430-invoice-payments",
    "feature": "Invoice payments",
    "app": "agorro",
    "appName": "Agorro",
    "environment": "staging",
    "baseUrl": "https://staging.example.com",
    "role": "owner",
    "startedAt": "2026-12-02T14:30:00.000Z",
    "finishedAt": "2026-12-02T14:52:10.000Z"
  },
  "input": {
    "description": "The tester's description of the feature, in their words",
    "acceptanceCriteria": ["AC1: …", "AC2: …"],
    "depth": "full"
  },
  "plan": "../../specs/invoice-payments.plan.md",
  "summary": { "passed": 1, "failed": 1, "blocked": 0, "skipped": 0 },
  "scenarios": [
    {
      "id": "1.1",
      "title": "add-invoice-with-valid-details",
      "group": "Creating invoices",
      "priority": "P0",
      "kind": "happy path",
      "covers": ["AC1"],
      "status": "passed",
      "classification": null,
      "severity": null,
      "reproducibility": null,
      "blockedReason": null,
      "steps": [
        {
          "n": 1,
          "action": "Click 'New invoice'",
          "expected": ["The 'New invoice' form opens"],
          "actual": "The form opened with the club field focused",
          "status": "passed",
          "screenshot": "screenshots/1.1-01.png",
          "byTester": false
        }
      ],
      "failure": null,
      "video": "evidence/1.1.webm",
      "test": { "file": "tests/invoice-payments/add-invoice-with-valid-details.spec.ts", "status": "stable" },
      "trace": "evidence/1.1-trace.zip",
      "console": "evidence/1.1-console.txt",
      "network": "evidence/1.1-network.txt"
    },
    {
      "id": "2.3",
      "title": "overpayment-is-rejected",
      "group": "Recording payments",
      "priority": "P0",
      "kind": "boundary",
      "covers": ["AC2"],
      "status": "failed",
      "classification": "app-bug",
      "severity": "major",
      "reproducibility": "3 of 3",
      "blockedReason": null,
      "steps": [],
      "failure": {
        "summary": "A payment larger than the amount owed is accepted",
        "expected": "An error says the payment can't be more than GHS 500.00 owed",
        "actual": "The payment is saved and the balance shows GHS -200.00",
        "stepsToReproduce": ["Open an invoice with GHS 500.00 owed", "Record a payment of GHS 700.00", "Save"],
        "suspectedCause": "A guess, clearly marked: POST /payments returns 200 without checking the amount owed",
        "alsoAffects": "Probably every form that records money against an invoice, such as refunds, since they share the payment rules",
        "evidence": {
          "screenshots": ["screenshots/2.3-03.png"],
          "console": [],
          "network": [{ "method": "POST", "url": "/payments", "status": 200, "durationMs": 180, "excerpt": "{\"balance\":-200}" }]
        }
      },
      "video": "evidence/2.3.webm",
      "test": { "file": "tests/invoice-payments/overpayment-is-rejected.spec.ts", "status": "known-bug" },
      "trace": "evidence/2.3-trace.zip",
      "console": "evidence/2.3-console.txt",
      "network": "evidence/2.3-network.txt"
    }
  ],
  "otherFindings": [
    { "kind": "console-error", "page": "/invoices", "detail": "TypeError: Cannot read properties of undefined (reading 'total')" }
  ],
  "notCovered": [{ "item": "Paying online", "reason": "Needs the payment provider's test cards" }],
  "createdData": [{ "what": "Invoice", "identifier": "QA 20261202-1430 Invoice", "cleanedUp": true }]
}
```

Values:
- `status`: `passed`, `failed`, `blocked` or `skipped` (left out by the chosen depth).
- `classification`: `app-bug`, `test-problem`, `environment` or `spec-unclear` when failed; otherwise `null`.
- `severity` (failures only): `blocker` (stops the feature or loses data), `major` (wrong result, no workaround), `minor` (wrong but there's a workaround), `cosmetic`.
- `otherFindings[].kind`: `console-error`, `failed-request`, `slow-request`, `blocked-navigation` (from `evidence/blocked.jsonl`), `performance` (a slow page, from `qa-pilot speed`), `accessibility` or `other`.
- `test`: the generated test and how its check went: `stable` (passed every attempt), `flaky`, `failing` (couldn't be made to pass without weakening it) or `known-bug` (an app bug's test, marked `test.fail`); `null` when the scenario got no test.
- `duplicateOf`: for a failure whose cause an earlier scenario already reported, that scenario's id (for example `"1.1"`); its `failure.summary` says where else it shows. Leave it out or `null` otherwise.
- `blockedReason`: why a blocked scenario couldn't finish; `null` otherwise.
- `failure.alsoAffects`: when the cause sits in something shared (a component, widget, layout or rule), where else it probably shows, as a short guess; `null` or left out otherwise.
- `failure.relatedTickets`: existing tickets that may describe the same bug (from `qa-pilot similar-bugs` or a tracker connector), as `{ "title", "url", "state" }`; leave it out when there are none.
- `steps[].status`: `passed`, `failed`, `skipped` or `not-reached` (an earlier step failed, so this one never ran; its `screenshot` is `null`).
- `failure.evidence.network` and `.console`: copy the entries `qa-pilot evidence finish` printed (`failedRequests`, `consoleErrors`) for the requests and errors that show this failure.
- `summary` counts must match the scenarios' statuses.
- `suspectedCause` always starts by saying it is a guess.
- Check the file with `qa-pilot report --check --run <run folder>`; `qa-pilot report` refuses results that don't match this format.
- Never include passwords, tokens, cookies or personal data; replace them with `[redacted]`.
