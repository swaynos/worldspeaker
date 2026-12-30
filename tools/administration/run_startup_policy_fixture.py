#!/usr/bin/env python3
"""Read installed native binaries; qualify only generated private startup files."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys


def main():
    os.umask(0o077)
    root = Path(__file__).resolve().parent
    if not root.name.startswith("startup-policy-qualification-"):
        raise ValueError("Private startup fixture required")
    production = Path.home() / "minecraft/server"
    runtime = Path.home() / ".local/share/worldspeaker/production/runtime"
    native = production / "mods/worldspeaker-0.1.0-dev.1.jar"
    expected = "49d7c423f39ab86bec8bc1e291104a53d608ad7e68c4d9274945d750da19ba88"
    assert hashlib.sha256(native.read_bytes()).hexdigest() == expected
    classes = root / "classes"
    classes.mkdir(mode=0o700)
    # Candidate reader facts come from the unchanged authoritative manifest,
    # exactly as generateDeploymentMetadata does, not from relaxed pin checks.
    manifest_bytes = (root / "deployment.json").read_bytes()
    manifest = json.loads(manifest_bytes)
    facts = {"DEPLOYMENT_ID": manifest["deploymentId"],
             "MANIFEST_SHA256": hashlib.sha256(manifest_bytes).hexdigest()}
    generated = root / "DeploymentFacts.java"
    generated.write_text("package org.worldspeaker.generated;\npublic final class DeploymentFacts {\n" +
                         "\n".join("public static final String " + name + " = " + json.dumps(value) + ";"
                                   for name, value in facts.items()) + "\n}\n")
    classpath = ":".join(map(str, [classes, native, production / "versions/26.3/server-26.3.jar",
                                   *sorted((production / "libraries").rglob("*.jar"))]))
    result = subprocess.run([str(runtime / "java/bin/javac"), "-proc:none", "-cp", classpath,
                             "-d", str(classes), str(generated), str(root / "StartupConfig.java"),
                             str(root / "StartupPolicyProbe.java")],
                            capture_output=True, text=True, timeout=30)
    (root / "compilation.log").write_text(result.stdout + result.stderr)
    if result.returncode:
        raise RuntimeError("Native startup probe compilation failed; private diagnostics retained")
    (root / "probe.json").write_text(json.dumps({"java": str(runtime / "java/bin/java"), "classpath": classpath}))
    result = subprocess.run([str(runtime / "node/bin/node"), str(root / "main.mjs"), str(root)],
                            env={**os.environ, "PATH": str(runtime / "node/bin") + ":/usr/bin:/bin"},
                            capture_output=True, text=True, timeout=150)
    (root / "qualification-stdout.log").write_text(result.stdout)
    (root / "qualification-stderr.log").write_text(result.stderr)
    if result.returncode:
        raise RuntimeError("Native startup qualification failed; private diagnostics retained")
    report = json.loads((root / "evidence.json").read_text())
    report["installedNativeJarSupportReadOnlySHA256"] = expected
    report["candidateNativeStartupSourceSHA256"] = hashlib.sha256((root / "StartupConfig.java").read_bytes()).hexdigest()
    report["candidateManifestSHA256"] = facts["MANIFEST_SHA256"]
    report["installedNativeReaderQualified"] = False
    (root / "evidence.json").write_text(json.dumps(report, indent=2) + "\n")
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
