# Plan format

Plans follow Playwright's own test-plan format (used by its planner, generator and healer agents), so engineers can use Playwright's tools on them too. QA Pilot adds a priority line to each scenario and two closing sections.

```markdown
# <Feature> Test Plan

## Application Overview

<One paragraph: what the feature does, who uses it, and where it starts.>

**Sources:** <the app's files you read while planning, if any, e.g. `app/Policies/DisciplinaryCasePolicy.php`>

**Acceptance criteria:**
- AC1: <criterion, as the tester gave it>
- AC2: <…>

## Test Scenarios

### 1. <Group Name>

**Seed:** `tests/seed.spec.ts`

#### 1.1. <kebab-case-scenario-name>

**Priority:** P0 · **Kind:** happy path · **Covers:** AC1

**File:** `tests/<feature-slug>/<kebab-case-scenario-name>.spec.ts`

**Steps:**
  1. <Concrete user step, e.g. "Click 'New invoice'">
    - expect: <observable outcome>
  2. <Next step>
    - expect: <outcome>
    - expect: <another outcome>

#### 1.2. <next-scenario>
…

## Not covered

- <What isn't tested>: <why, e.g. "needs a second club account" or "out of scope for this ticket">

## Test data

- <Records the run creates, and the naming used, e.g. "an invoice named 'QA 20261202-1430 Invoice'">
- <Records the app can't delete, e.g. "cases can't be deleted, so each run of the saved tests leaves about 10 more">
```

Rules:
- Each scenario starts fresh from the seed (the start page, logged in). Never chain scenarios.
- Scenario names are kebab-case and match their file name.
- Steps are what a user does, not API calls. Each observable outcome is its own `- expect:` line, because each becomes an assertion.
- **Kind** is one of: happy path, validation, boundary, permission, empty state, error state, navigation, persistence, search and filter, upload or download, formatting, time, concurrency, resilience (network trouble).
- **Covers** names the acceptance criteria, or "—" when the scenario is general good practice.
