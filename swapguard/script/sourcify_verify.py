"""Verify a deployed contract on Sourcify (API v2), which HashScan and many explorers read.
Forge 1.3's Sourcify client fails against the current server, so this posts the metadata directly.

    python3 script/sourcify_verify.py <ContractName> <address> <chainId>
    e.g. python3 script/sourcify_verify.py HederaSwapGuard 0x83...29A1 296
"""
import glob, json, os, subprocess, sys, time

REMAP = {
    "@openzeppelin/contracts/": "lib/v4-core/lib/openzeppelin-contracts/contracts/",
    "v4-core/": "lib/v4-core/",
    "forge-std/": "lib/forge-std/src/",
    "solmate/": "lib/v4-core/lib/solmate/",
}
API = "https://sourcify.dev/server/v2"


def curl(*args):
    return json.loads(subprocess.run(["curl", "-s", *args], capture_output=True, text=True, check=True).stdout)


def main(name, address, chain):
    art = glob.glob(f"out/**/{name}.json", recursive=True)[0]
    meta = json.loads(json.load(open(art))["rawMetadata"])
    sources = {}
    for path in meta["sources"]:
        p = path
        if not os.path.exists(p):
            for k, v in REMAP.items():
                if p.startswith(k):
                    p = v + p[len(k):]
        sources[path] = open(p).read()
    body = "/tmp/sourcify-%s.json" % address
    json.dump({"sources": sources, "metadata": meta}, open(body, "w"))
    job = curl("-X", "POST", f"{API}/verify/metadata/{chain}/{address}", "-H", "Content-Type: application/json",
               "--data", f"@{body}")
    if "verificationId" not in job:
        sys.exit(f"{name}: {job}")
    for _ in range(30):
        time.sleep(3)
        r = curl(f"{API}/verify/{job['verificationId']}")
        if r.get("isJobCompleted"):
            print(name, address, (r.get("contract") or {}).get("match") or r.get("error"))
            return
    print(name, address, "still pending:", job["verificationId"])


if __name__ == "__main__":
    main(*sys.argv[1:4])
