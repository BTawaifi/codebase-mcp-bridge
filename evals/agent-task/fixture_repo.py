"""Initialize fresh local synthetic repositories."""
import subprocess
def fixture_repo(root, env, files):
    for name, content in files.items():
        p = root / name
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(content.encode())
    for args in (["init","-q"],["-c","core.autocrlf=false","add","."],
                 ["-c","user.name=Eval Fixture","-c","user.email=fixture@example.invalid",
                  "-c","commit.gpgsign=false","commit","-qm","Fixture"]):
        subprocess.run(["git",*args],cwd=root,env=env,check=True,capture_output=True,timeout=10)
    (root/".git/info/exclude").write_text("/.ai-bridge/\n",encoding="utf-8")
