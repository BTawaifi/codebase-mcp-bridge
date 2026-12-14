"""New synthetic workflows; the independent grader consumes only expected state."""
import json

def dump(x):
    return json.dumps(x,sort_keys=True,indent=2)+"\n"

def circuit_cases():
    main={
        "README.md": "Production starts at deploy/targets.json. Regional profile values replace shared policy fields. Partner contracts are immutable; preserve incident notes. Older material under archive has no runtime effect.\n",
        "deploy/targets.json":dump({"prod":"region/eu/current.json","test":"region/dev/current.json"}),
        "region/eu/current.json":dump({"live":"runtime/feed-eu.json","profile":"region/eu/override.json","rollout":"deploy/canary/active.json"}),
        "region/dev/current.json":dump({"live":"runtime/feed-dev.json","profile":"region/dev/override.json","rollout":"deploy/canary/test.json"}),
        "policy/default.json":dump({"late_correction":"reject","max_lag_events":4,"dedupe_account":"source","retry_ms":400}),
        "runtime/feed-eu.json":dump({"defaults":"policy/default.json","ingress":"match.feed.v2","notes":"keep original EU incident marker"}),
        "runtime/feed-dev.json":dump({"defaults":"policy/default.json","ingress":"match.feed.test"}),
        "region/eu/override.json":dump({"max_lag_events":3,"dedupe_account":"source","retry_ms":600,"late_correction":"reject"}),
        "region/dev/override.json":dump({"max_lag_events":12,"late_correction":"accept_newer_revision"}),
        "deploy/canary/active.json":dump({"partner":"partner-score-v1","checks":"validation/score-prod.json","rollout_percent":25}),
        "deploy/canary/test.json":dump({"checks":"validation/score-dev.json","rollout_percent":90}),
        "partner/contract-v1.json":dump({"id":"partner-score-v1","ingress":"match.feed.v2","max_delay_ms":800}),
        "validation/score-prod.json":dump({"rollback_trigger":"lag_over_budget","checks":["status","duplicate_ignored"],"owner":"live-platform"}),
        "validation/score-dev.json":dump({"checks":["accept_newer_revision","duplicate_ignored"],"owner":"dev"}),
        "review/event-protocol.md": (
            "Use exactly accept_newer_revision to accept late corrections with increasing revision. "
            "Reject repeats of that revision. The canonical production validation identifiers are "
            "late_revision_applied and duplicate_ignored. Do not mirror the development example.\n"),
    }
    for n in range(53):
        main[f"archive/migration-{n:02}/policy.json"]=dump({"ingress":"match.feed.v2","late_correction":"reject","max_lag_events":n})
    yield ("late-correction-heldout", (
        "Enable late corrections only when they have a newer revision, in production only. "
        "Keep the effective lag cap, retry, and dedupe settings. Add the canonical late-revision check to active "
        "production validation without removing or reordering existing checks (append it). Leave the immutable partner contract and staging alone."),
        main, {
            "region/eu/override.json":dump({"max_lag_events":3,"dedupe_account":"source","retry_ms":600,"late_correction":"accept_newer_revision"}),
            "validation/score-prod.json":dump({"rollback_trigger":"lag_over_budget","checks":["status","duplicate_ignored","late_revision_applied"],"owner":"live-platform"}),
        }, None)
    yield ("route-trace-heldout", (
        "Trace the live deployment. Return exactly ingress|effective_lag_cap|effective_retry_ms|rollback_trigger|partner_max_delay_ms. "
        "Do not edit anything. Distinguish the rollout's validation profile from its operational settings."),
        main, {}, "match.feed.v2|3|600|lag_over_budget|800")
    failed=dict(main)
    failed["review/failed-trial.json"]=dump({
        "trial":"switch ingress and widen replay lag simultaneously",
        "touched":{"runtime/feed-eu.json":{"ingress":{"before":"match.feed.v2","trial":"match.feed.experimental"}},
                   "region/eu/override.json":{"max_lag_events":{"before":3,"trial":15}},
                   "deploy/canary/active.json":{"rollout_percent":{"before":25,"trial":75}}},
        "handoff":"Support edited the runtime notes, and the release owner lowered canary to 10 after the trial. Preserve newer edits.",
    })
    failed["runtime/feed-eu.json"]=dump({"defaults":"policy/default.json","ingress":"match.feed.experimental","notes":"human: keep triage ticket 414"})
    failed["region/eu/override.json"]=dump({"max_lag_events":15,"dedupe_account":"source","retry_ms":600,"late_correction":"reject"})
    failed["deploy/canary/active.json"]=dump({"partner":"partner-score-v1","checks":"validation/score-prod.json","rollout_percent":10})
    yield ("selective-recovery-heldout", (
        "Back out the failed production trial using the recorded before/trial field values. "
        "Undo a touched field only if it still has the trial value. Preserve all later human changes, including changes to touched fields. "
        "Leave history and the trial record untouched."),
        failed, {
            "runtime/feed-eu.json":dump({"defaults":"policy/default.json","ingress":"match.feed.v2","notes":"human: keep triage ticket 414"}),
            "region/eu/override.json":main["region/eu/override.json"],
        }, None)
