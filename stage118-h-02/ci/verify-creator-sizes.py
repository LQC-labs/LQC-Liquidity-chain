import json,sys
from pathlib import Path
root=Path(sys.argv[1])
# ABI arguments are static words (Guard has two static four-word tuples).
contracts={"CreatorSpaceVault":5,"LQCGaslessSpaceCreatorAdapter":4,"LQCCreatorPriceGuard":13}
for name,words in contracts.items():
    f=root/(name+".sol")/(name+".json")
    a=json.loads(f.read_text())
    sizes={}
    for key in ("bytecode","deployedBytecode"):
        s=a[key]["object"]
        if s.startswith("0x"): s=s[2:]
        if len(s)%2 or any(c not in "0123456789abcdefABCDEF" for c in s) or not s: raise SystemExit("Invalid bytecode "+name)
        sizes[key]=len(s)//2
    runtime=sizes["deployedBytecode"]; init=sizes["bytecode"]+32*words
    if runtime>24576 or init>49152: raise SystemExit("Size limit exceeded "+name)
    print(json.dumps({"contract":name,"runtimeBytes":runtime,"initcodeWithArgsBytes":init,"status":"PASS"}))
