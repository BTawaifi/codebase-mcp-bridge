"""Compare the exact same selected reads on both builds and direct local reads."""
import argparse,json,tempfile
from pathlib import Path
from tools import Bridge,isolated_env

def rpc(client,args):
    result=client.rpc("tools/call",{"name":"code.read","arguments":args},12)
    return result.get("isError",False),result["content"][0]["text"]
def main():
    p=argparse.ArgumentParser()
    p.add_argument("--before",type=Path,required=True)
    p.add_argument("--after",type=Path,required=True)
    p.add_argument("--state",type=Path,required=True)
    a=p.parse_args()
    tasks={
        "late-correction-heldout":["README.md","deploy/targets.json","region/eu/current.json","runtime/feed-eu.json",
            "policy/default.json","review/event-protocol.md","deploy/canary/active.json","region/eu/override.json",
            "validation/score-prod.json","partner/contract-v1.json"],
        "route-trace-heldout":["README.md","deploy/targets.json","region/eu/current.json","runtime/feed-eu.json",
            "region/eu/override.json","deploy/canary/active.json","validation/score-prod.json","partner/contract-v1.json"],
        "selective-recovery-heldout":["README.md","review/failed-trial.json","runtime/feed-eu.json","region/eu/override.json",
            "deploy/canary/active.json"],
    }
    rows=[]
    for task,files in tasks.items():
        root=(a.state/"bridge"/task/"repo").resolve()
        with tempfile.TemporaryDirectory(prefix="mcp-text-read-") as d:
            env=isolated_env(Path(d))
            before=Bridge(root,env,a.before.resolve())
            after=Bridge(root,env,a.after.resolve())
            try:
                for file in files:
                    args={"files":[{"path":file}],"compact":True}
                    err,old=rpc(before,args)
                    assert not err and (err,old)==rpc(after,args)
                    err,raw=rpc(after,{**args,"textOnly":True})
                    native=(root/file).read_bytes().decode("utf-8")
                    assert not err and raw==json.loads(old)["files"][0]["content"]==native
                    rows.append({"task":task,"file":file,"older_compact_bytes":len(old.encode()),
                        "text_only_bytes":len(raw.encode()),"direct_bytes":len(native.encode()),"exact_content":True})
                missing={"files":[{"path":"missing.txt"}],"textOnly":True}
                assert rpc(after,missing)[0]
                invalid={"files":[{"path":f} for f in files[:2]],"textOnly":True}
                assert rpc(after,invalid)[0]
            finally:
                before.close();after.close()
    totals={mode:sum(row[mode] for row in rows) for mode in
            ("older_compact_bytes","text_only_bytes","direct_bytes")}
    print(json.dumps({"scope":"fixed exact read replay; not agent usage or latency",
                      "reads":len(rows),"totals":totals,"rows":rows},indent=2))
if __name__=="__main__":
    main()
