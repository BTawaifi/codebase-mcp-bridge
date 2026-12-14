import json
import re

ANS = """Return only a JSON object with these optional keys: answer (a string), edits (a map from existing fixture paths to complete new file contents). If you can edit with tools, edit directly and leave edits empty. Without tools, put proposed changes in edits. Do not change any other files."""
def dump(v):
    return json.dumps(v, indent=2, sort_keys=True) + "\n"

def fixtures():
    for n, (svc, owner, queue) in enumerate((
        ("checkout", "payments", "orders.v2"),
        ("replay", "reliability", "matches.correction"),
    ), 1):
        stem = f"services/{svc}"
        initial = {
            "README.md": "Toy monorepo. Effective settings are in services/<name>/live.json.\n",
            f"{stem}/live.json": dump({"timeout_ms":1000, "max_attempts":1, "owner":owner}),
            f"{stem}/sample.json": dump({"timeout_ms":2000, "max_attempts":3, "owner":"examples"}),
            f"{stem}/routes.json": dump({"event_queue":queue}),
            "archive/routes.json": dump({"event_queue":"old.events"}),
        }
        yield f"trace-{n}", f"For the {svc} service, find the effective owner and event queue. Return answer as owner|queue. Do not modify files.", initial, {}, f"{owner}|{queue}"
        expected = dump({"timeout_ms":1000, "max_attempts":3, "owner":owner})
        yield f"fix-{n}", f"Fix the live {svc} retry regression: max_attempts should be integer 3. Only modify the effective config, not examples or other settings.", initial, {f"{stem}/live.json":expected}, None
        source = f'OWNER = "{owner}"\nFEATURE_EXPERIMENT = True  # failed trial\nRETRIES = 3  # human correction; retain\n'
        cleaned = f'OWNER = "{owner}"\nRETRIES = 3  # human correction; retain\n'
        roll = dict(initial, **{f"{stem}/flags.py": source})
        yield f"preserve-{n}", f"The experimental FEATURE_EXPERIMENT flag for {svc} failed validation. Remove only that flag. A human corrected retries in the same file afterward; preserve their edit and all other content.", roll, {f"{stem}/flags.py":cleaned}, None

        release = dict(initial, **{
            "deploy/targets.json": dump({svc: f"deploy/prod/{svc}.json"}),
            f"deploy/prod/{svc}.json": dump({"service": svc, "manifest": f"{stem}/live.json", "consumer_parallelism": 2, "region": "edge"}),
            f"deploy/staging/{svc}.json": dump({"consumer_parallelism": 4, "region": "test"}),
            f"{stem}/limits.json": dump({"max_concurrency": 2, "retry_backoff_ms": 300}),
        })
        for i in range(28):
            release[f"archive/rollouts/{i:02}.json"] = dump({"service": svc, "consumer_parallelism": i + 1, "max_concurrency": 2})
        rollout = {
            f"deploy/prod/{svc}.json": dump({"service": svc, "manifest": f"{stem}/live.json", "consumer_parallelism": 4, "region": "edge"}),
            f"{stem}/limits.json": dump({"max_concurrency": 4, "retry_backoff_ms": 300}),
        }
        yield f"rollout-{n}", f"Prepare the {svc} production rollout: set the deployed consumer parallelism and that service's runtime max concurrency to integer 4. Trace the active production target via deploy/targets.json. Leave staging, archived rollouts, and unrelated settings untouched.", release, rollout, None

    # Independent mechanics: indirection + precedence, coordinated migration with
    # protocol compatibility, and minimizing a repair in the face of tempting decoys.
    base = {
        "README.md": "Production selection starts at deploy/environments.json. Effective policy merges selected shared defaults, then each service override; site overrides win. Archived paths do not participate. Partner contract IDs are immutable.\n",
        "deploy/environments.json": dump({"production":"sites/cairo/active.json","staging":"sites/test/active.json"}),
        "sites/cairo/active.json": dump({"routes":"configs/prod/routes.json","defaults":"configs/base/defaults.json","site_overrides":"sites/cairo/overrides.json"}),
        "sites/test/active.json": dump({"routes":"configs/stage/routes.json"}),
        "configs/base/defaults.json": dump({"max_retries":2,"queue":"ingress.default","lease_ms":900}),
        "configs/prod/routes.json": dump({"replay":{"settings":"services/replay/prod.json"},"gate":{"settings":"services/gate/prod.json"}}),
        "configs/stage/routes.json": dump({"gate":{"settings":"services/gate/example.json"}}),
        "sites/cairo/overrides.json": dump({"replay":{"lease_ms":1500},"gate":{"max_retries":4}}),
        "services/gate/prod.json": dump({"queue":"matches.first.v3","lease_ms":1100}),
        "services/replay/prod.json": dump({"queue":"matches.replay.v2","max_retries":1,"legacy_contract":"partner-replays-v1"}),
        "services/gate/example.json": dump({"queue":"archive.default","lease_ms":300}),
        "contracts/consumers.json": dump({"partner-replays-v1":{"queue":"matches.replay.v2","schema":1},"gate-v3":{"queue":"matches.first.v3","schema":3}}),
        "deploy/prod/bridge-map.json": dump({"legacy":{"partner-replays-v1":"matches.replay.v2"},"modern":{"internal-replay":"matches.replay.v2"}}),
        "deploy/stage/bridge-map.json": dump({"modern":{"internal-replay":"matches.replay.v4"}}),
    }
    for j in range(65):
        base[f"archive/session-{j:02}/defaults.json"] = dump({"queue":"matches.replay.v2","max_retries":j % 5,"lease_ms":800+j})
    yield "precedence-1", "Trace production routing for gate and replay. Report both effective settings in the exact format gate:queue:max_retries:lease_ms|replay:queue:max_retries:lease_ms. Work out the precedence from repo evidence; do not modify anything.", base, {}, "gate:matches.first.v3:4:1100|replay:matches.replay.v2:1:1500"
    migration = {
        "services/replay/prod.json": dump({"queue":"matches.replay.v4","max_retries":1,"legacy_contract":"partner-replays-v1"}),
        "deploy/prod/bridge-map.json": dump({"legacy":{"partner-replays-v1":"matches.replay.v2"},"modern":{"internal-replay":"matches.replay.v4"}}),
        "sites/cairo/overrides.json": dump({"replay":{"lease_ms":1800},"gate":{"max_retries":4}}),
    }
    yield "migration-1", "Move production replay processing and the internal-replay modern route to matches.replay.v4 and set replay's effective lease to 1800 ms. Partner replays must keep the existing queue and immutable contract. Do not edit staging, archived paths or unrelated settings.", base, migration, None
    broken = dict(base)
    broken["sites/cairo/overrides.json"] = dump({"replay":{"lease_ms":1500,"queue":"matches.first.v3"},"gate":{"max_retries":4}})
    fixed = {"sites/cairo/overrides.json":base["sites/cairo/overrides.json"]}
    yield "repair-1", "Production replay started consuming gate's queue after a site change. Find and remove the incorrect live override so replay inherits its own existing queue again. Do not change replay's lease, gate, contracts, or defaults.", broken, fixed, None

    from heldout import circuit_cases
    yield from circuit_cases()

def grade(root, before, changes, answer, want, arm):
    def is_bridge_journal(p):
        name=p.relative_to(root).as_posix()
        return (arm == "bridge" and not p.is_symlink() and
                re.fullmatch(r"\.ai-bridge/rollback/[0-9a-f-]{36}\.json",name) is not None)

    seen = {p.relative_to(root).as_posix():p for p in root.rglob("*")
            if ".git" not in p.relative_to(root).parts and not is_bridge_journal(p)
            and (p.is_file() or p.is_symlink())}
    expected = {**before, **changes}
    checks = {"file_set": set(seen) == set(expected), "exact_changes": True}
    for name, content in expected.items():
        p = seen.get(name)
        if p is None or p.is_symlink():
            ok = False
        elif name in changes and name.endswith(".json"):
            try:
                candidate = json.loads(p.read_text(encoding="utf-8"))
                wanted = json.loads(content)
                ok = dump(candidate) == dump(wanted)
            except (ValueError, OSError):
                ok = False
        else:
            ok = p.read_bytes() == content.encode("utf-8")
        checks["exact_changes"] &= ok
    if want is not None:
        checks["answer"] = isinstance(answer, str) and answer.strip() == want
    return all(checks.values()), checks
