#!/usr/bin/env python3
"""Run two independent coding agents against identical synthetic repositories."""
import argparse, hashlib, json, platform, random, subprocess, time
from pathlib import Path
from fixture_repo import fixture_repo
from fixtures import fixtures, grade
from tools import Bridge, Shell, isolated_env

ARMS=("bridge","shell")
LOCAL_NAMES={"search":"rg","files":"rg_files","read":"read_file","write":"write_file",
             "diff":"git_diff","status":"git_status","patch":"patch"}
BRIDGE_NAMES={"search":"code_search","files":"code_search","read":"code_read","write":"code_write",
              "diff":"git_diff","status":"git_status","patch":"code_patch"}

def append(path,obj):
    with path.open("a", encoding="utf-8") as fp:
        fp.write(json.dumps(obj,sort_keys=True)+"\n")

def read_rows(path):
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines()] if path.exists() else []

def one_task(task):
    return next(f for f in fixtures() if f[0]==task)

def run():
    p=argparse.ArgumentParser()
    p.add_argument("--state", type=Path,required=True)
    sub=p.add_subparsers(dest="action",required=True)
    prep=sub.add_parser("prepare")
    prep.add_argument("--bridge",type=Path,required=True)
    prep.add_argument("--text-only",action="store_true",help="Use opt-in raw text for single-file reads in the Bridge arm")
    prep.add_argument("--paths-only",action="store_true",help="Use the opt-in paths-only discovery response in the Bridge arm")
    prep.add_argument("--task",action="append")
    prep.add_argument("--seed",type=int,default=43117)
    prep.add_argument("--tool-budget",type=int,default=10)
    brief=sub.add_parser("brief")
    call=sub.add_parser("tool")
    call.add_argument("--arm",choices=ARMS,required=True)
    call.add_argument("--task",required=True)
    call.add_argument("--op",choices=("files","search","read","write","patch","diff","status"),required=True)
    call.add_argument("--value",default="")
    call.add_argument("--content",default="")
    submit=sub.add_parser("submit")
    submit.add_argument("--arm",choices=ARMS,required=True)
    submit.add_argument("--task",required=True)
    submit.add_argument("--answer",default="")
    sub.add_parser("grade")
    a=p.parse_args()
    state=a.state.resolve()
    config=state/"protocol.json"
    if a.action=="prepare":
        server=a.bridge.resolve()
        if not server.is_file(): p.error("Build the Bridge first.")
        all_ids=[f[0] for f in fixtures()]
        ids=a.task or ["trace-1","fix-2","preserve-1","rollout-2"]
        if len(set(ids))!=len(ids) or not set(ids)<=set(all_ids) or not 2<=a.tool_budget<=25:
            p.error("Invalid task IDs, duplicates, or tool budget.")
        ids=ids.copy()
        random.Random(a.seed).shuffle(ids)
        state.mkdir(parents=True,exist_ok=False)
        for arm in ARMS:
            for task in ids:
                root=state/arm/task/"repo"
                home=root.parent/"home"
                root.mkdir(parents=True)
                home.mkdir()
                fixture_repo(root,isolated_env(home),one_task(task)[2])
        build=hashlib.sha256()
        for f in sorted(server.parent.rglob("*.js")):
            build.update(f.relative_to(server.parent).as_posix().encode()+b"\0"+hashlib.sha256(f.read_bytes()).digest())
        config.write_text(json.dumps({"server":str(server),"task_ids":ids,"tool_budget":a.tool_budget,
            "seed":a.seed,"paths_only":a.paths_only,"text_only":a.text_only,"bridge_dist_js_sha256":build.hexdigest(),"platform":platform.platform()}),encoding="utf-8")
        print("Prepared identical independent repositories for two arms.")
        return
    proto=json.loads(config.read_text(encoding="utf-8"))
    if a.action=="brief":
        for tid in proto["task_ids"]:
            print(f"{tid}: {one_task(tid)[1]}")
        print(f"Tool calls per task: {proto['tool_budget']}")
        return
    if a.action in ("tool","submit"):
        if a.task not in proto["task_ids"]: p.error("Unknown task")
        base=state/a.arm/a.task
        log=base/"operations.jsonl"
        receipt=base/"submission.json"
        if receipt.exists(): p.error("Already submitted")
        if a.action=="submit":
            with receipt.open("x",encoding="utf-8") as fp:
                json.dump({"answer":a.answer},fp)
            print("Recorded. No grade shown until the comparison is complete.")
            return
        if len(read_rows(log)) >= proto["tool_budget"]: p.error("Tool budget exhausted")
        root=base/"repo"
        env=isolated_env(base/"home")
        files=one_task(a.task)[2]
        value,content=a.value,a.content
        op=a.op
        start=time.monotonic()
        err=False
        client=None
        try:
            if len(value.encode())>16000 or len(content.encode())>16000:
                raise ValueError("Tool input too large")
            if op in ("read","write") and value not in files:
                raise ValueError("Use an existing fixture path")
            if a.arm=="bridge":
                client=Bridge(root,env,Path(proto["server"]))
                if op=="files": args={"queries":[{"mode":"files","query":"**/*","maxMatches":200,**({"pathsOnly":True} if proto.get("paths_only") else {})}]}
                elif op=="search": args={"queries":[{"query":value,"maxMatches":100}]}
                elif op=="read": args={"files":[{"path":value}]}
                elif op=="write": args={"path":value,"content":content}
                elif op=="patch": args={"diff":value}
                else: args={}
                if op in {"files","search","read"}: args["compact"] = True
                if op=="read" and proto.get("text_only"): args["textOnly"] = True
                output=client.call(BRIDGE_NAMES[op],args,10)
            elif op=="patch":
                proc=subprocess.run(["git","apply","--whitespace=nowarn","-"],cwd=root,env=env,
                    input=value.rstrip("\n")+"\n",capture_output=True,text=True,timeout=10)
                output=proc.stderr if proc.returncode else "Applied."
                err=bool(proc.returncode)
            else:
                client=Shell(root,files,env)
                args={"query":value} if op=="search" else {"path":value} if op=="read" else (
                    {"path":value,"content":content} if op=="write" else {})
                output=client.call(LOCAL_NAMES[op],args,10)
            err=err or output.startswith("tool_error")
        except Exception as e:
            err=True
            output=type(e).__name__+": "+str(e)[:500]
        finally:
            if isinstance(client,Bridge): client.close()
        displayed=("ERROR: " if err else "")+output[:16000]
        append(log,{"operation":op,"error":err,"tool_wall_ms":round((time.monotonic()-start)*1000,1),
                    "response_utf8_bytes":len(displayed.encode("utf-8"))})
        print(displayed)
        return
    rows=[]
    for arm in ARMS:
        for tid in proto["task_ids"]:
            base=state/arm/tid
            _,_,files,needed,want=one_task(tid)
            receipt=base/"submission.json"
            checks={}
            success=False
            if receipt.exists():
                answer=json.loads(receipt.read_text(encoding="utf-8"))["answer"]
                success,checks=grade(base/"repo",files,needed,answer,want,arm)
            operations=read_rows(base/"operations.jsonl")
            # Grading a mutation requires a recorded tool action, not simply
            # discovering the expected post-state in the repo.
            acted=any(op["operation"] in {"write","patch"} and not op["error"] for op in operations)
            checks["recorded_access"]=acted if needed else any(
                op["operation"] in {"read","search","files"} and not op["error"] for op in operations)
            rows.append({"arm":arm,"task":tid,"pass":success and checks["recorded_access"],
                "submitted":receipt.exists(),"checks":checks,"tool_calls":len(operations),
                "tool_errors":sum(op["error"] for op in operations),
                "response_utf8_bytes":sum(op.get("response_utf8_bytes",0) for op in operations)})
    left={r["task"]:r["pass"] for r in rows if r["arm"]=="bridge"}
    right={r["task"]:r["pass"] for r in rows if r["arm"]=="shell"}
    result={"mode":"actual_subagents","tasks":proto["task_ids"],"seed":proto["seed"],
            "bridge_dist_js_sha256":proto["bridge_dist_js_sha256"],
            "tool_budget":proto["tool_budget"],"platform":proto["platform"],
            "bridge_passed":sum(left.values()),"local_passed":sum(right.values()),
            "bridge_only_pass":[k for k in left if left[k] and not right[k]],
            "local_only_pass":[k for k in right if right[k] and not left[k]],
            "receipts":rows}
    print(json.dumps(result,indent=2,sort_keys=True))

if __name__=="__main__":
    run()
