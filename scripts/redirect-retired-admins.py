#!/usr/bin/env python3
"""Run on vps-Ensotek; redirect retired site panels to ERP, preserving APIs.

Dry run by default. --apply validates nginx before reload and rolls back on error.
The stopped PM2 definitions are backed up separately before their removal.
"""
import argparse
from pathlib import Path
import re
import shutil
import subprocess

TARGETS = [
    ("ensotek.com.tr", 3024, "ensotek_com_tr", 1),
    ("kuhlturm.com", 3023, "kuhlturm", 2),
    ("karbonkompozit.com.tr", 3004, "kompozit", 4),
    ("panel.ensotek.de", 3022, "ensotek_de", 2),
]
LOCATION = re.compile(r"(?m)^([ \t]*)location ([^\n{]+)\{([^{}]*)\}")


def candidate(source, port, site_key, expected):
    count = 0

    def replace(match):
        nonlocal count
        indent, selector, body = match.groups()
        if not re.search(rf"proxy_pass\s+http://127\.0\.0\.1:{port}\s*;", body):
            return match.group(0)
        count += 1
        action = "return 410;" if "_next" in selector else (
            f"return 302 https://erp.ensotek.de/web/{site_key};"
        )
        return (
            f"{indent}location {selector}{{\n"
            f"{indent}    # Site panel retired: management is served by ERP.\n"
            f"{indent}    {action}\n{indent}}}"
        )

    result = LOCATION.sub(replace, source)
    if count != expected:
        raise RuntimeError(f"{site_key}: expected {expected} upstream locations, got {count}")
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    changes = []
    for name, port, site_key, expected in TARGETS:
        path = (Path("/etc/nginx/sites-enabled") / name).resolve()
        source = path.read_text()
        if "Site panel retired: management is served by ERP." in source:
            if f"127.0.0.1:{port}" in source:
                raise RuntimeError(f"Partial retirement in {name}")
            print("ALREADY_CONFIGURED", name)
            continue
        updated = candidate(source, port, site_key, expected)
        changes.append((path, source, updated))
        print("PLANNED", name, "ERP_SITE", site_key, "LOCATIONS", expected)
    if not args.apply or not changes:
        return
    backup = Path("/var/backups/ensotek-resources-20261115-admin-stop/nginx")
    backup.mkdir(mode=0o700, parents=True, exist_ok=True)
    for path, _, _ in changes:
        dest = backup / path.name
        if dest.exists():
            raise RuntimeError(f"Refusing to overwrite backup: {dest}")
        shutil.copy2(path, dest)
        dest.chmod(0o600)
    try:
        for path, _, updated in changes:
            path.write_text(updated)
        subprocess.run(["nginx", "-t"], check=True)
        subprocess.run(["systemctl", "reload", "nginx"], check=True)
    except BaseException:
        for path, source, _ in changes:
            path.write_text(source)
        subprocess.run(["nginx", "-t"], check=False)
        subprocess.run(["systemctl", "reload", "nginx"], check=False)
        raise
    print("APPLIED", len(changes), "configs; original files saved under", backup)


if __name__ == "__main__":
    main()
