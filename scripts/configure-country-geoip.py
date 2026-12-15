#!/usr/bin/env python3
"""Run on vps-Ensotek. Configure country-only GeoIP without deleting city data.

Dry run by default; --apply changes only the selected backend's server-owned env.
Restart and health acceptance are separate, sequential operational steps.
"""
import argparse
import os
from pathlib import Path
import re
import shutil
import subprocess

SITES = ("ensotek_de", "ensotek_com_tr", "kuhlturm", "kompozit", "ERP")
BACKUP = Path("/var/backups/ensotek-resources-20261115-admin-stop")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("site", choices=SITES)
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    cwd = Path("/var/www/Ensotek") / args.site / "backend"
    library = Path(subprocess.check_output(
        ["node", "-p", "require.resolve('geoip-lite')"], cwd=cwd, text=True
    ).strip())
    if "process.env.GEODATADIR" not in library.read_text():
        raise RuntimeError("Installed GeoIP does not support GEODATADIR")
    source_data = library.parent.parent / "data"
    country_data = Path("/var/lib/ensotek/geoip-country") / args.site
    for name in ("geoip-country.dat", "geoip-country6.dat"):
        if not (source_data / name).is_file():
            raise RuntimeError(f"Missing country dataset: {name}")
    print("COUNTRY_DATA", args.site, country_data)
    if not args.apply:
        return
    country_data.mkdir(parents=True, exist_ok=True)
    for name in ("geoip-country.dat", "geoip-country6.dat"):
        link = country_data / name
        target = source_data / name
        if link.exists() or link.is_symlink():
            if not link.is_symlink() or link.resolve() != target.resolve():
                raise RuntimeError(f"Unexpected existing dataset: {link}")
        else:
            link.symlink_to(target)
    if any(p.name.startswith("geoip-city") for p in country_data.iterdir()):
        raise RuntimeError("Country-only directory contains city data")
    # Exercise the installed library, including its IPv6 country fallback.
    code = """
const geo = require('geoip-lite');
for (const ip of ['8.8.8.8', '2001:4860:4860::8888']) {
  const value = geo.lookup(ip);
  if (!value || value.country !== 'US' || value.city) throw Error('country-only lookup failed');
}
console.log(JSON.stringify({countryOnly: true, ipv4: true, ipv6: true, rssMb: process.memoryUsage().rss/1048576}));
"""
    result = subprocess.check_output(
        ["bun", "-e", code], cwd=cwd, text=True,
        env={**os.environ, "GEODATADIR": str(country_data)},
    )
    print("LOOKUP_ACCEPTANCE", result.strip())
    env_file = cwd / ".env"
    original = env_file.read_text()
    setting = f"GEODATADIR={country_data}"
    if re.search(r"(?m)^GEODATADIR=", original):
        updated = re.sub(r"(?m)^GEODATADIR=.*$", setting, original)
    else:
        updated = original.rstrip("\n") + "\n\n# Country-only GeoIP: city lookup retired to reduce resident memory.\n" + setting + "\n"
    if original == updated:
        print("ENV_ALREADY_CONFIGURED", args.site)
        return
    BACKUP.mkdir(mode=0o700, parents=True, exist_ok=True)
    backup = BACKUP / f"{args.site}.backend.env.before-country"
    if backup.exists():
        raise RuntimeError("Backup exists; inspect before changing env again")
    shutil.copy2(env_file, backup)
    backup.chmod(0o600)
    env_file.write_text(updated)
    print("ENV_CONFIGURED", args.site, "restart still required")


if __name__ == "__main__":
    main()
