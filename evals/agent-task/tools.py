import json, os, queue, shutil, subprocess, threading, time
from pathlib import Path

MCP_ALLOW = {"code.search", "code.read", "code.patch", "code.write",
             "code.rollback", "git.diff", "git.status"}
def spec(name, desc, props, required):
    return {"type":"function", "function":{"name":name, "description":desc,
        "parameters":{"type":"object","properties":props,"required":required,
                      "additionalProperties":False}}}
S = {"type":"string"}
SHELL = [
    spec("rg", "Run ripgrep literal search across the fixture.", {"query":S}, ["query"]),
    spec("rg_files", "List fixture files using ripgrep.", {}, []),
    spec("read_file", "Read an existing fixture text file.", {"path":S}, ["path"]),
    spec("write_file", "Replace an existing fixture text file.", {"path":S,"content":S}, ["path","content"]),
    spec("git_diff", "Show the current git diff.", {}, []),
    spec("git_status", "Show working tree status.", {}, []),
]
def safe_file(root, name, manifest):
    if not isinstance(name,str) or name not in manifest:
        raise ValueError("Only existing fixture paths are allowed")
    f = root / name
    if f.resolve() != f or f.is_symlink() or not f.is_file():
        raise ValueError("Not a regular fixture file")
    return f

def isolated_env(home):
    keep = ("PATH", "PATHEXT", "SystemRoot", "WINDIR", "ComSpec", "TEMP", "TMP")
    env = {k:os.environ[k] for k in keep if k in os.environ}
    env.update(HOME=str(home), USERPROFILE=str(home), XDG_CONFIG_HOME=str(home),
        APPDATA=str(home), LOCALAPPDATA=str(home), GIT_CONFIG_NOSYSTEM="1",
        GIT_CONFIG_GLOBAL=os.devnull)
    return env

class Shell:
    defs = SHELL
    def __init__(self, root, manifest, env):
        self.root, self.manifest, self.env = root, manifest, env
    def call(self, name, a, seconds):
        def run(argv, codes=(0,)):
            p = subprocess.run(argv, cwd=self.root, env=self.env, capture_output=True,
                               text=True, encoding="utf-8", errors="replace", timeout=seconds)
            if p.returncode not in codes:
                return "tool_error:" + p.stderr[:400]
            return p.stdout[:16000]
        if name == "rg":
            q = a["query"]
            if not q or len(q) > 180 or "\n" in q: raise ValueError("Invalid literal")
            return run(["rg","-n","-F","--",q,*sorted(self.manifest)],(0,1))
        if name == "rg_files":
            return run(["rg","--files"])
        if name == "git_diff": return run(["git","diff","--no-ext-diff","--no-textconv","--"])
        if name == "git_status": return run(["git","status","--porcelain"])
        if name in ("read_file","write_file"):
            f = safe_file(self.root,a["path"],self.manifest)
            if name == "read_file": return f.read_text(encoding="utf-8")[:16000]
            s = a["content"]
            if not isinstance(s,str) or len(s.encode("utf-8"))>16000: raise ValueError("Invalid size")
            f.write_bytes(s.encode("utf-8"))
            return "written"
        raise ValueError("Unknown tool")

class Bridge:
    def __init__(self, root, env, server):
        self.answer = queue.Queue()
        self.serial = 0
        self.pro = subprocess.Popen(["node",str(server)], cwd=root, text=True, encoding="utf-8",
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            env={**env,"BRIDGE_REPO_ROOT":str(root),"BRIDGE_ENABLE_COMMAND_RUN":"false"})
        def receive():
            try:
                for s in self.pro.stdout:
                    self.answer.put(json.loads(s))
            finally:
                self.answer.put(None)
        threading.Thread(target=receive, daemon=True).start()
        try:
            res = self.rpc("initialize", {"protocolVersion":"2024-11-05","capabilities":{},
                       "clientInfo":{"name":"agent-task-bench","version":"1.0"}}, 12)
            if "protocolVersion" not in res: raise RuntimeError("Bridge handshake failed")
            self.send({"method":"notifications/initialized"})
            tools = self.rpc("tools/list",{},12)["tools"]
            self.names = {x["name"].replace(".","_"):x["name"] for x in tools if x["name"] in MCP_ALLOW}
            if not {"code_read","code_search","code_patch"} <= self.names.keys():
                raise RuntimeError("Bridge does not expose the required task tools")
            self.defs = [{"type":"function","function":{"name":x["name"].replace(".","_"),
                "description":(x.get("description") or x["name"]), "parameters":x["inputSchema"]}}
                for x in tools if x["name"] in MCP_ALLOW]
        except BaseException:
            self.close()
            raise
    def send(self, data):
        self.pro.stdin.write(json.dumps({"jsonrpc":"2.0",**data})+"\n")
        self.pro.stdin.flush()
    def rpc(self, method, params, seconds):
        self.serial += 1
        self.send({"id":self.serial,"method":method,"params":params})
        until = time.monotonic()+seconds
        while True:
            item = self.answer.get(timeout=max(0,until-time.monotonic()))
            if item is None: raise RuntimeError("Bridge disconnected")
            if item.get("id") != self.serial: continue
            if "error" in item: raise RuntimeError(str(item["error"])[:300])
            return item["result"]
    def call(self, name, a, seconds):
        if name not in self.names or "workspaceId" in a: raise ValueError("Tool or workspace override not exposed")
        result = self.rpc("tools/call", {"name":self.names[name],"arguments":a}, seconds)
        text = "\n".join(x.get("text","") for x in result.get("content",[]) if x.get("type")=="text")
        return ("tool_error: " if result.get("isError") else "")+text[:16000]
    def close(self):
        if self.pro.poll() is None:
            self.pro.terminate()
            try: self.pro.wait(timeout=3)
            except subprocess.TimeoutExpired:
                self.pro.kill()
                self.pro.wait(timeout=3)
        self.pro.stdin.close()
        self.pro.stdout.close()
